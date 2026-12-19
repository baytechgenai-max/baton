# 013 — HTTPS on the LAN: a self-signed certificate the client pins (`baton up --tls`)

- **Status:** Accepted on branch `r4/baton` (2026-12-19, Claude, builder T4; pending owner review). The lead merges.
- **Record:** ADR 013
- **Builds on:** [011](./2026-12-17-011-baton-up-and-resumable-handoffs.md) (`baton up`)
- **Log:** [`../logs/2026-12-19-r4-rename-tls.md`](../logs/2026-12-19-r4-rename-tls.md)

## Context

`baton up` puts a hub and the MCP gateway on the LAN over plain HTTP. Every request carries the space's bearer token, so anyone who can watch the network (a shared office or café Wi-Fi, a compromised router) can take the token and with it write access to the space. A certificate from a public CA needs a DNS name and an internet-facing ACME challenge; a LAN address has neither. A private CA has to be installed on every client, which is the setup step `baton up` exists to avoid.

## Decision

1. **`baton up --tls`** makes an ECDSA P-256 certificate on first start (subjectAltName: the public host, every LAN address, loopback, `localhost`, the host name; 825 days) and keeps it in `<data>/tls/` (`key.pem` 0600). The hub and the MCP gateway serve HTTPS with it. Node has no X.509 writer, so `code/src/tls.ts` encodes the certificate's DER by hand (about 80 lines) and signs it with `crypto.sign`; no dependency is added. Node's `X509Certificate` and `openssl verify` accept the result.
2. **The pin travels in the printed line:** `baton join https://<lan>:8787/#t=<token> --user bob --pin sha256:<fingerprint>`. The fingerprint is SHA-256 over the DER certificate, written `AB:CD:...` like browsers and `openssl x509 -fingerprint -sha256` show it; `--pin` also takes it without colons, lowercase, or with spaces.
3. **The client pins, before HTTP:** `pinnedFetch` gives Node's `https.Agent` an asynchronous `createConnection` that completes the TLS handshake, compares the peer certificate's fingerprint, and only then hands the socket to HTTP. On a mismatch no request bytes are written, so the token is never sent (a test counts zero requests on an impostor server). The CA chain and the host name are not checked: the pin is the whole trust decision, so a DHCP address change does not break a joined machine.
4. **The pin is saved with the hub** in `~/.baton/config.json` (`pin`), used by every CLI command and by the local `baton-mcp`, and applies only to that saved hub (`--hub` elsewhere does not carry it). `BATON_PIN` and a global `--pin` set it explicitly. A pinned config pointed at an `http://` address is refused (`pin_needs_https`), so a downgraded link cannot leak the token.
5. **Clear errors:** a wrong certificate gives `pin_mismatch` naming both fingerprints and saying the token was not sent; an `https://` hub without a pin gives `untrusted_certificate` and points at `--pin`; `baton join` saves nothing in either case.
6. **Opt-in, not the default.** See below.

## Why not the default

- The zero-install path (Claude Code `--transport http`, Codex `url =`) cannot pin a certificate and would refuse a self-signed one. Making `--tls` the default would remove that path from what `baton up` prints, and it is the path decision 011 was built around. With `--tls`, the second machine installs `baton` and runs one line; without it, it needs nothing.
- Browsers show a full-page warning for a self-signed certificate. That is right for an informed user who compares the fingerprint, and a bad first impression for one who was told "open this link".
- Plain HTTP on a trusted LAN (a home network, two laptops on one desk) is what most `baton up` runs are; the risk is stated in the printed text, which now points at `--tls`.

So `--tls` stays opt-in until either (a) agent hosts can pin or import a certificate, or (b) the owner prefers secure-by-default over zero-install. Switching the default is one flag in `cli.ts` plus the README section.

## Consequences

- Easier: an encrypted, authenticated LAN connection with one extra flag and no CA, DNS name or proxy.
- Harder: the hub's private key lives in its data directory: back it up with the data, or delete `<data>/tls/` to start over (every machine then has to join again). Renewal a week before expiry changes the fingerprint; `baton up` says so.
- The gateway also serves HTTPS under `--tls`, so the MCP endpoint is not a plaintext side door; it is usable only by a client that trusts or pins the certificate.

## Risks and mitigations

- **First contact:** the pin is only as good as the channel the line was sent over (chat, a screen, a note). The same is true of the token itself; both travel together.
- **Hand-written DER:** checked by Node's `X509Certificate` (signature, SAN, CA flag, validity) and `openssl verify` in development; tests parse and verify every certificate they make.
- **Browsers:** the certificate is valid X.509 with serverAuth and SANs, so a browser that is told to proceed works; not tried in Safari or Firefox.

## Tests (each fails on the code before this record)

`code/test/tls.test.ts` (10): the certificate parses and verifies, names its hosts and matches the printed fingerprint; it is kept across restarts and renewed near expiry; `baton up --tls` serves HTTPS only (plain HTTP on the port gets nothing) and a pinned client connects, streams events and loads the page; no pin, a wrong pin and a pin with `http://` are refused with the right code and message; an impostor server sees zero requests; the token lock still applies (401 without or with a bad token, 403 for space creation without the admin token, 401 on the gateway); the MCP gateway works over HTTPS for a pinned client and reaches the hub pinned; the CLI's `join` with the right, wrong, missing and malformed pin (nothing saved on failure); the line `baton up --tls` prints, run as printed; a restart keeps the fingerprint and an earlier join keeps working. `code/test/lan.test.ts` gains a case over the LAN address: links are `https://`, plain HTTP on the LAN port gets nothing, the printed line joins and publishes from a second home.

## Open questions for the owner

- Default on or off (see above).
- Should the hub serve its certificate for download (so a remote agent host could be told to trust it, e.g. `NODE_EXTRA_CA_CERTS`)? Not done; untested whether agent hosts accept a self-signed leaf that way.
