import { PassThrough } from 'node:stream';
import type { Readable, Writable } from 'node:stream';
import { parseJSONRPCMessage } from '@modelcontextprotocol/server';
import type { JSONRPCMessage } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { INPUT_LIMITS } from './server.js';

/**
 * Stdio framing for `baton-mcp`.
 *
 * The MCP SDK's stdio transport reads newline-delimited JSON-RPC into a 10 MB buffer and
 * closes the connection when a line is bigger. Baton's tool schemas accept inline content up
 * to 25 MB, so a legal 11 MB `baton_publish` used to kill the server outright: no reply, no
 * message on stderr, exit 0. Malformed lines were dropped without an answer, and a closed
 * input left in-flight tool calls (a hub long-poll) running for up to 30 s.
 *
 * This module puts a line framer in front of the SDK transport:
 * - one line may be up to {@link STDIO_MAX_LINE_BYTES}: six bytes per character for the
 *   largest content the schemas accept (worst-case JSON escaping) plus room for the rest of
 *   the envelope, so every request the tool schemas allow fits;
 * - a bigger line is dropped up to its newline, answered once with JSON-RPC error -32000
 *   (`Payload Too Large: ...`, id null, like the HTTP gateway's 413), and the session goes on;
 * - a line that is not valid JSON gets -32700 Parse error; valid JSON that is not a valid
 *   JSON-RPC 2.0 message gets -32600 Invalid Request, with the id the message carried when
 *   it had one. A malformed notification-shaped message (a method, no id) is still dropped:
 *   JSON-RPC never answers a notification;
 * - empty lines are ignored, and a line's CR before LF is dropped, as the SDK did.
 */

/**
 * Largest single JSON-RPC line accepted over stdio, in bytes. Six bytes per character is the
 * worst case for a 25 MB string of control characters after `JSON.stringify` (`\u0000`),
 * and 256 KiB covers every other field of a request at its published limit, escaped the same
 * way. About 150 MiB.
 */
export const STDIO_MAX_LINE_BYTES = 6 * INPUT_LIMITS.content + 256 * 1024;

/** JSON-RPC error code for a line over {@link STDIO_MAX_LINE_BYTES} (the code the HTTP gateway's 413 body uses). */
/** Time a stdio server gives pending output to flush after its transport closes, before exiting (see `mcp.ts`). */
export const STDIO_EXIT_GRACE_MS = 100;

/** JSON-RPC error code for a line over {@link STDIO_MAX_LINE_BYTES} (the code the HTTP gateway's 413 body uses). */
export const STDIO_TOO_LARGE_CODE = -32000;
/** JSON-RPC error code for a line that is not JSON. */
export const STDIO_PARSE_ERROR_CODE = -32700;
/** JSON-RPC error code for JSON that is not a valid JSON-RPC 2.0 message. */
export const STDIO_INVALID_REQUEST_CODE = -32600;

export interface StdioErrorReply {
  id: string | number | null;
  code: number;
  message: string;
}

/** The error text for a line over the stdio size limit. */
export function stdioTooLargeMessage(maxBytes: number): string {
  return (
    `Payload Too Large: a JSON-RPC message sent over stdio must be at most ${maxBytes} bytes on one line; this one was dropped and the server is still running. ` +
    'For a big file, publish a local file with baton_publish {path} instead of inline content.'
  );
}

/** The outcome of checking one complete stdio line. */
export type StdioLineCheck =
  | { kind: 'message'; message: JSONRPCMessage }
  | { kind: 'error'; error: StdioErrorReply }
  /** A malformed message that looked like a notification (a method, no id): no reply. */
  | { kind: 'ignore' };

/** The id an invalid message carried, when it is the string or number JSON-RPC allows. */
export function stdioErrorId(value: unknown): string | number | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const id = (value as { id?: unknown }).id;
  return typeof id === 'string' || typeof id === 'number' ? id : null;
}

/**
 * Check one complete line (without its newline) against JSON-RPC 2.0 and the MCP message
 * schema the SDK transport uses. Valid messages are passed on to the SDK unchanged; anything
 * else becomes an error reply (or nothing, for a notification-shaped message).
 */
export function checkStdioLine(line: string): StdioLineCheck {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { kind: 'error', error: { id: null, code: STDIO_PARSE_ERROR_CODE, message: 'Parse error: Invalid JSON' } };
  }
  if (Array.isArray(value)) {
    return {
      kind: 'error',
      error: {
        id: null,
        code: STDIO_INVALID_REQUEST_CODE,
        message: 'Invalid Request: JSON-RPC batches are not supported over stdio; send one message per line.',
      },
    };
  }
  try {
    return { kind: 'message', message: parseJSONRPCMessage(value) };
  } catch {
    const object = value !== null && typeof value === 'object' ? (value as { method?: unknown; id?: unknown }) : undefined;
    // A notification (method, no id) is never answered; notifications/cancelled with bad
    // params used to be dropped and still are.
    if (object !== undefined && typeof object.method === 'string' && !('id' in object)) return { kind: 'ignore' };
    return {
      kind: 'error',
      error: {
        id: stdioErrorId(value),
        code: STDIO_INVALID_REQUEST_CODE,
        message: 'Invalid Request: not a valid JSON-RPC 2.0 message',
      },
    };
  }
}

/**
 * Newline-delimited framing with a per-line size cap. Bytes are split on LF (0x0A, which
 * never occurs inside a UTF-8 multi-byte sequence, so a character split across chunks is
 * reassembled before decoding). A line over `maxLineBytes` is dropped up to its newline and
 * reported to `onTooLarge` once; framing resumes with the next line.
 */
export class StdioLineFramer {
  private parts: Buffer[] = [];
  private pending = 0;
  private dropping = false;

  constructor(
    readonly maxLineBytes: number,
    private readonly onLine: (line: string) => void,
    private readonly onTooLarge: (maxLineBytes: number) => void,
  ) {}

  push(chunk: Buffer): void {
    let start = 0;
    while (start < chunk.length) {
      const nl = chunk.indexOf(0x0a, start);
      const end = nl < 0 ? chunk.length : nl;
      if (end > start) this.take(chunk.subarray(start, end));
      if (nl < 0) return;
      this.finishLine();
      start = nl + 1;
    }
  }

  /** Drop any partial line (the stream ended or the connection closed). */
  reset(): void {
    this.parts = [];
    this.pending = 0;
    this.dropping = false;
  }

  private take(bytes: Buffer): void {
    if (this.dropping) return;
    if (this.pending + bytes.length > this.maxLineBytes) {
      this.dropping = true;
      this.parts = [];
      this.pending = 0;
      this.onTooLarge(this.maxLineBytes);
      return;
    }
    this.parts.push(bytes);
    this.pending += bytes.length;
  }

  private finishLine(): void {
    if (this.dropping) {
      this.dropping = false;
      return;
    }
    const line = Buffer.concat(this.parts, this.pending).toString('utf8').replace(/\r$/, '');
    this.parts = [];
    this.pending = 0;
    this.onLine(line);
  }
}

export interface StdioTransportOptions {
  /** Input stream. Default `process.stdin`. */
  stdin?: Readable;
  /** Output stream. Default `process.stdout`. */
  stdout?: Writable;
  /** Largest accepted line in bytes. Default {@link STDIO_MAX_LINE_BYTES}. */
  maxLineBytes?: number;
}

export interface FramedStdioTransport {
  /** The SDK transport to hand to `McpServer.connect()`. */
  transport: StdioServerTransport;
  /** Start reading the input stream. Call once, after the server is connected. */
  start(): void;
  /** Stop reading and detach from the input stream. Idempotent. */
  close(): void;
}

/**
 * A stdio transport for `baton-mcp` that frames and checks lines itself and feeds only
 * complete, valid lines to the SDK's {@link StdioServerTransport} (which writes replies and
 * handles stdout errors and backpressure). `transport.onclose` is hooked so the real input
 * stream is let go once the transport closes; the caller decides what happens next (see
 * `mcp.ts`: the server exits promptly when its host goes away).
 */
export function createStdioTransport(opts: StdioTransportOptions = {}): FramedStdioTransport {
  const stdin = opts.stdin ?? process.stdin;
  const stdout = opts.stdout ?? process.stdout;
  const maxLineBytes = Math.max(1, Math.floor(opts.maxLineBytes ?? STDIO_MAX_LINE_BYTES));
  const input = new PassThrough();
  const transport = new StdioServerTransport(input, stdout, { maxBufferSize: maxLineBytes * 2 + 4096 });

  const reply = (error: StdioErrorReply): void => {
    if (stdout.destroyed || stdout.writableEnded) return;
    try {
      stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: error.id, error: { code: error.code, message: error.message } })}\n`);
    } catch {
      // A broken stdout is reported by the transport's own error handler.
    }
  };

  const framer = new StdioLineFramer(
    maxLineBytes,
    (line) => {
      if (line.trim() === '') return;
      const checked = checkStdioLine(line);
      if (checked.kind === 'message') input.write(`${line}\n`);
      else if (checked.kind === 'error') reply(checked.error);
    },
    () => reply({ id: null, code: STDIO_TOO_LARGE_CODE, message: stdioTooLargeMessage(maxLineBytes) }),
  );

  let started = false;
  let detached = false;
  const detach = (): void => {
    if (detached) return;
    detached = true;
    stdin.off('data', onData);
    stdin.off('end', onEnd);
    stdin.off('close', onEnd);
    stdin.off('error', onError);
    stdin.pause();
  };
  function endInput(): void {
    framer.reset();
    detach();
    if (!input.writableEnded) input.end();
  }
  const onData = (chunk: Buffer | string): void => {
    framer.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  };
  const onEnd = (): void => endInput();
  const onError = (): void => endInput();
  transport.onclose = () => detach();

  return {
    transport,
    start(): void {
      if (started) return;
      started = true;
      if (stdin.readableEnded || stdin.destroyed) {
        endInput();
        return;
      }
      stdin.on('data', onData);
      stdin.on('end', onEnd);
      stdin.on('close', onEnd);
      stdin.on('error', onError);
      stdin.resume();
    },
    close(): void {
      endInput();
    },
  };
}
