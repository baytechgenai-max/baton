import { X509Certificate, createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import https from 'node:https';
import { isIP } from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import tls from 'node:tls';

/**
 * HTTPS on the LAN without a certificate authority (`baton up --tls`).
 *
 * The hub makes its own self-signed certificate once and keeps it next to its data, so
 * its SHA-256 fingerprint stays the same across restarts. The line `baton up` prints for
 * another machine carries that fingerprint, and that machine's client accepts exactly
 * that certificate and nothing else ("pinning"): no CA, no hostname check, no trust
 * store. A different certificate is refused before any request (and its token) is sent.
 *
 * Node has no API that writes an X.509 certificate, so the few DER structures one needs
 * are encoded below (RFC 5280). Only Node built-ins are used.
 */

export interface HubCert {
  /** PEM certificate. */
  cert: string;
  /** PEM private key (PKCS#8). */
  key: string;
  /** SHA-256 fingerprint of the DER certificate, `AB:CD:...` (what browsers and openssl show). */
  fingerprint: string;
  /** Expiry. */
  notAfter: Date;
}

/** Days a new certificate is valid: 825, the longest Apple platforms accept for a server certificate. */
export const CERT_DAYS = 825;

// --- DER, just enough for one certificate ------------------------------------------------

function derLength(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}

const seq = (...parts: Buffer[]): Buffer => tlv(0x30, ...parts);
const set = (...parts: Buffer[]): Buffer => tlv(0x31, ...parts);
const octets = (...parts: Buffer[]): Buffer => tlv(0x04, ...parts);
const explicit = (n: number, ...parts: Buffer[]): Buffer => tlv(0xa0 + n, ...parts);

function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [40 * a + b];
  for (const part of rest) {
    const chunk = [part & 0x7f];
    for (let v = Math.floor(part / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift(0x80 | (v & 0x7f));
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

/** A non-negative INTEGER from big-endian bytes. */
function unsigned(bytes: Buffer): Buffer {
  let i = 0;
  while (i < bytes.length - 1 && bytes[i] === 0) i++;
  const body = bytes.subarray(i);
  return tlv(0x02, body[0] & 0x80 ? Buffer.concat([Buffer.from([0]), body]) : body);
}

function time(d: Date): Buffer {
  const iso = d.toISOString().replace(/[-:T]/g, '').slice(0, 14); // YYYYMMDDHHMMSS
  // UTCTime through 2049, GeneralizedTime after (RFC 5280 4.1.2.5).
  return d.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(iso.slice(2) + 'Z')) : tlv(0x18, Buffer.from(iso + 'Z'));
}

/** The 4 or 16 bytes of an IP address. */
export function ipBytes(ip: string): Buffer {
  if (isIP(ip) === 4) return Buffer.from(ip.split('.').map(Number));
  if (isIP(ip) !== 6) throw new Error(`Not an IP address: ${ip}`);
  let text = ip.replace(/%.*$/, '');
  // An embedded IPv4 tail (::ffff:1.2.3.4) becomes two hex groups.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) {
    const [a, b, c, d] = v4[1].split('.').map(Number);
    text = text.slice(0, -v4[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.split('::');
  const left = head ? head.split(':') : [];
  const right = tail === undefined ? [] : tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  const out = Buffer.alloc(16);
  groups.forEach((g, i) => out.writeUInt16BE(parseInt(g, 16), i * 2));
  return out;
}

/** Hosts for the subjectAltName: IP addresses and DNS names, deduplicated, empty ones dropped. */
function altNames(hosts: string[]): Buffer {
  const seen = new Set<string>();
  const names: Buffer[] = [];
  for (const raw of hosts) {
    const host = raw.trim().replace(/^\[|\]$/g, '');
    if (!host || seen.has(host.toLowerCase())) continue;
    seen.add(host.toLowerCase());
    if (isIP(host)) names.push(tlv(0x87, ipBytes(host)));
    else if (/^[a-z0-9.-]+$/i.test(host)) names.push(tlv(0x82, Buffer.from(host.toLowerCase())));
  }
  return seq(...names);
}

/**
 * A new self-signed ECDSA P-256 certificate for the given hosts (IP addresses or DNS
 * names). Browsers want the address in the subjectAltName, so every LAN address goes in.
 * The pinning client does not look at names at all.
 */
export function selfSignedCert(hosts: string[], opts: { now?: Date; days?: number; commonName?: string } = {}): HubCert {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const now = opts.now ?? new Date();
  const notBefore = new Date(now.getTime() - 60 * 60 * 1000); // an hour of clock skew
  const notAfter = new Date(now.getTime() + (opts.days ?? CERT_DAYS) * 24 * 60 * 60 * 1000);
  const ecdsaSha256 = seq(oid('1.2.840.10045.4.3.2'));
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x01; // positive and non-zero
  const name = seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(opts.commonName ?? 'Baton hub (self-signed)')))));
  const extensions = seq(
    // basicConstraints: not a CA (critical)
    seq(oid('2.5.29.19'), tlv(0x01, Buffer.from([0xff])), octets(seq())),
    // keyUsage: digitalSignature (critical)
    seq(oid('2.5.29.15'), tlv(0x01, Buffer.from([0xff])), octets(tlv(0x03, Buffer.from([0x07, 0x80])))),
    // extKeyUsage: serverAuth
    seq(oid('2.5.29.37'), octets(seq(oid('1.3.6.1.5.5.7.3.1')))),
    // subjectAltName
    seq(oid('2.5.29.17'), octets(altNames(hosts))),
  );
  const tbs = seq(
    explicit(0, unsigned(Buffer.from([2]))), // v3
    unsigned(serial),
    ecdsaSha256,
    name,
    seq(time(notBefore), time(notAfter)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    explicit(3, extensions),
  );
  const signature = sign('sha256', tbs, privateKey); // DER ECDSA-Sig-Value
  const der = seq(tbs, ecdsaSha256, tlv(0x03, Buffer.from([0]), signature));
  const b64 = der.toString('base64').replace(/(.{64})/g, '$1\n').trim();
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    fingerprint: formatFingerprint(createHash('sha256').update(der).digest('hex')),
    notAfter,
  };
}

/**
 * The hub's certificate from `dir` (cert.pem, key.pem), made on first use. Kept until it
 * is within a week of expiring, so the fingerprint other machines pinned keeps working.
 * `renewed` says a new one was made over an old one: every pin has to be given out again.
 */
export async function loadOrCreateCert(dir: string, hosts: string[], now = new Date()): Promise<HubCert & { created: boolean; renewed: boolean }> {
  const certFile = path.join(dir, 'cert.pem');
  const keyFile = path.join(dir, 'key.pem');
  let renewed = false;
  if (existsSync(certFile) && existsSync(keyFile)) {
    try {
      const [cert, key] = await Promise.all([readFile(certFile, 'utf8'), readFile(keyFile, 'utf8')]);
      const x509 = new X509Certificate(cert);
      const notAfter = new Date(x509.validTo);
      if (notAfter.getTime() - now.getTime() > 7 * 24 * 60 * 60 * 1000 && x509.checkPrivateKey(createPrivateKey(key))) {
        return { cert, key, fingerprint: x509.fingerprint256, notAfter, created: false, renewed: false };
      }
    } catch {
      // Unreadable or mismatched: make a new one below.
    }
    renewed = true;
  }
  const made = selfSignedCert(hosts, { now });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(keyFile, made.key, { mode: 0o600 });
  await chmod(keyFile, 0o600).catch(() => {});
  await writeFile(certFile, made.cert, { mode: 0o644 });
  return { ...made, created: true, renewed };
}

// --- Pins ---------------------------------------------------------------------------------

/** `AB:CD:...` from hex. */
export function formatFingerprint(hex: string): string {
  return hex.toUpperCase().match(/../g)!.join(':');
}

/**
 * A pin as typed: `sha256:AB:CD:...`, `AB:CD:...`, `abcd...` or with spaces (as some
 * browsers show it). Returns 64 lowercase hex digits, or null when it is not a SHA-256
 * fingerprint.
 */
export function parsePin(value: string): string | null {
  const hex = value.trim().replace(/^sha-?256[:/=]?/i, '').replace(/[\s:]/g, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

/** The pin as printed in links: `sha256:AB:CD:...`. */
export function pinLabel(pin: string): string {
  return `sha256:${formatFingerprint(parsePin(pin) ?? pin)}`;
}

/** The hub presented a different certificate from the pinned one. Nothing was sent. */
export class PinMismatchError extends Error {
  readonly code = 'ERR_BATON_PIN_MISMATCH';
  constructor(
    readonly expected: string,
    readonly actual: string,
  ) {
    super(`certificate fingerprint ${actual ? formatFingerprint(actual) : '(none)'} is not the pinned ${formatFingerprint(expected)}`);
    this.name = 'PinMismatchError';
  }
}

const pinnedFetches = new Map<string, typeof fetch>();

/**
 * A `fetch` that talks only to a server presenting the certificate with this SHA-256
 * fingerprint. The TLS handshake finishes and the fingerprint is compared before the
 * socket is handed to HTTP, so on a mismatch no request bytes (and no token) leave this
 * machine. Plain http:// URLs are refused. Supports what Baton's clients use: method,
 * headers, a string/bytes body, an abort signal and a streamed response body.
 */
export function pinnedFetch(pin: string): typeof fetch {
  const want = parsePin(pin);
  if (!want) throw new Error(`Not a SHA-256 certificate fingerprint: ${pin}`);
  const cached = pinnedFetches.get(want);
  if (cached) return cached;

  const agent = new https.Agent({ keepAlive: true, maxSockets: 32 });
  // Node's agent accepts an asynchronous createConnection (it waits for the callback),
  // which is what lets the check happen before the request is written.
  (agent as unknown as { createConnection: unknown }).createConnection = (
    options: tls.ConnectionOptions & { host?: string },
    done: (err: Error | null, socket?: tls.TLSSocket) => void,
  ): undefined => {
    const host = options.host ?? 'localhost';
    const socket = tls.connect({
      ...options,
      // Trust is the pin, not a CA: the chain and the name are not what is checked.
      rejectUnauthorized: false,
      servername: isIP(host) ? undefined : host,
      ALPNProtocols: ['http/1.1'],
    });
    let settled = false;
    const finish = (err: Error | null): void => {
      if (settled) return;
      settled = true;
      if (err) {
        socket.destroy();
        done(err);
      } else done(null, socket);
    };
    socket.once('secureConnect', () => {
      const got = socket.getPeerCertificate()?.fingerprint256;
      const actual = got ? (parsePin(got) ?? '') : '';
      finish(actual === want ? null : new PinMismatchError(want, actual));
    });
    socket.once('error', (err) => finish(err));
    return undefined;
  };

  const pinned = (async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.protocol !== 'https:') throw new Error(`refusing ${url.protocol}// with a pinned certificate: use the https:// link`);
    const method = (init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const headers: Record<string, string> = {};
    new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined)).forEach((v, k) => (headers[k] = v));
    let body: Buffer | undefined;
    if (init.body !== undefined && init.body !== null) {
      if (typeof init.body === 'string') body = Buffer.from(init.body);
      else if (init.body instanceof Uint8Array) body = Buffer.from(init.body);
      else if (init.body instanceof ArrayBuffer) body = Buffer.from(new Uint8Array(init.body));
      else body = Buffer.from(await new Response(init.body).arrayBuffer());
      headers['content-length'] = String(body.length);
    }
    return new Promise<Response>((resolve, reject) => {
      const req = https.request(url, { method, headers, agent, signal: init.signal ?? undefined }, (res) => {
        const out = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) for (const item of v) out.append(k, item);
          else if (v !== undefined) out.set(k, v);
        }
        const status = res.statusCode ?? 502;
        const empty = method === 'HEAD' || status === 204 || status === 205 || status === 304;
        if (empty) res.resume();
        resolve(
          new Response(empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), {
            status,
            statusText: res.statusMessage,
            headers: out,
          }),
        );
      });
      req.once('error', reject);
      req.end(body);
    });
  }) as typeof fetch;
  pinnedFetches.set(want, pinned);
  return pinned;
}

/** The certificate errors Node reports for a server it does not trust (a self-signed hub). */
export function isUntrustedCertError(err: unknown): boolean {
  for (let e: unknown = err, i = 0; e && i < 5; e = (e as { cause?: unknown }).cause, i++) {
    const code = (e as { code?: string }).code;
    if (
      code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
      code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
      code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
      code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' ||
      code === 'ERR_TLS_CERT_ALTNAME_INVALID' ||
      code === 'CERT_HAS_EXPIRED'
    ) {
      return true;
    }
  }
  return false;
}

/** The pin error inside a fetch error, if that is what it was. */
export function pinMismatch(err: unknown): PinMismatchError | undefined {
  for (let e: unknown = err, i = 0; e && i < 5; e = (e as { cause?: unknown }).cause, i++) {
    if (e instanceof PinMismatchError) return e;
  }
  return undefined;
}
