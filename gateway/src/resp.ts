import { connect, type Socket } from "node:net";

export type RespValue = string | number | null | RespValue[] | RespError;

export class RespError extends Error {}

export function encodeCommand(args: Array<string | number>): Buffer {
  const parts: Buffer[] = [Buffer.from(`*${args.length}\r\n`)];
  for (const a of args) {
    const b = Buffer.from(String(a), "utf8");
    parts.push(Buffer.from(`$${b.length}\r\n`), b, Buffer.from("\r\n"));
  }
  return Buffer.concat(parts);
}

/** Parses one RESP2 reply starting at offset. Returns null when the buffer does not hold a complete reply yet. */
export function parseReply(buf: Buffer, offset = 0): { value: RespValue; next: number } | null {
  if (offset >= buf.length) return null;
  const lineEnd = buf.indexOf("\r\n", offset);
  if (lineEnd < 0) return null;
  const type = String.fromCharCode(buf[offset]!);
  const line = buf.toString("utf8", offset + 1, lineEnd);
  const after = lineEnd + 2;
  switch (type) {
    case "+":
      return { value: line, next: after };
    case "-":
      return { value: new RespError(line), next: after };
    case ":":
      return { value: Number(line), next: after };
    case "$": {
      const len = Number(line);
      if (len < 0) return { value: null, next: after };
      if (buf.length < after + len + 2) return null;
      return { value: buf.toString("utf8", after, after + len), next: after + len + 2 };
    }
    case "*": {
      const count = Number(line);
      if (count < 0) return { value: null, next: after };
      const items: RespValue[] = [];
      let pos = after;
      for (let i = 0; i < count; i++) {
        const item = parseReply(buf, pos);
        if (!item) return null;
        items.push(item.value);
        pos = item.next;
      }
      return { value: items, next: pos };
    }
    default:
      throw new RespError(`Unexpected RESP type byte: ${type}`);
  }
}

interface Pending {
  resolve: (v: RespValue) => void;
  reject: (e: Error) => void;
  settled: boolean;
}

/**
 * A small pipelining Redis client: commands are written immediately and replies matched in FIFO order. It reconnects
 * lazily and every command has a deadline, so a slow or absent Redis degrades callers instead of hanging them.
 */
export class RedisClient {
  readonly #host: string;
  readonly #port: number;
  readonly #password: string | undefined;
  readonly #timeoutMs: number;
  #socket: Socket | null = null;
  #ready: Promise<void> | null = null;
  #pending: Pending[] = [];
  #buffer: Buffer = Buffer.alloc(0);

  constructor(url: string, timeoutMs = 300) {
    const u = new URL(url);
    this.#host = u.hostname || "localhost";
    this.#port = Number(u.port || 6379);
    this.#password = u.password ? decodeURIComponent(u.password) : undefined;
    this.#timeoutMs = timeoutMs;
  }

  #connect(): Promise<void> {
    if (this.#ready) return this.#ready;
    this.#ready = new Promise<void>((resolve, reject) => {
      const socket = connect({ host: this.#host, port: this.#port });
      socket.setNoDelay(true);
      const fail = (err: Error) => {
        this.#teardown(err);
        reject(err);
      };
      socket.once("error", fail);
      socket.once("connect", () => {
        socket.off("error", fail);
        socket.on("error", (err) => this.#teardown(err));
        socket.on("close", () => this.#teardown(new Error("Redis connection closed")));
        socket.on("data", (chunk) => this.#onData(chunk));
        this.#socket = socket;
        resolve();
      });
    });
    return this.#ready;
  }

  #teardown(err: Error): void {
    this.#socket?.destroy();
    this.#socket = null;
    this.#ready = null;
    this.#buffer = Buffer.alloc(0);
    const pending = this.#pending;
    this.#pending = [];
    for (const p of pending) if (!p.settled) { p.settled = true; p.reject(err); }
  }

  #onData(chunk: Buffer): void {
    this.#buffer = this.#buffer.length ? Buffer.concat([this.#buffer, chunk]) : chunk;
    let offset = 0;
    for (;;) {
      const reply = parseReply(this.#buffer, offset);
      if (!reply) break;
      offset = reply.next;
      const p = this.#pending.shift();
      if (p && !p.settled) {
        p.settled = true;
        if (reply.value instanceof RespError) p.reject(reply.value);
        else p.resolve(reply.value);
      }
    }
    this.#buffer = this.#buffer.subarray(offset);
  }

  async command(args: Array<string | number>): Promise<RespValue> {
    if (!this.#socket) {
      await this.#connect();
      if (this.#password) {
        await this.#send(["AUTH", this.#password]);
      }
    }
    return this.#send(args);
  }

  #send(args: Array<string | number>): Promise<RespValue> {
    return new Promise<RespValue>((resolve, reject) => {
      const socket = this.#socket;
      if (!socket) return reject(new Error("Redis not connected"));
      const p: Pending = { resolve, reject, settled: false };
      this.#pending.push(p);
      const timer = setTimeout(() => {
        if (!p.settled) {
          p.settled = true;
          reject(new Error(`Redis command timed out after ${this.#timeoutMs} ms`));
        }
      }, this.#timeoutMs);
      timer.unref();
      socket.write(encodeCommand(args));
    });
  }

  close(): void {
    this.#teardown(new Error("Redis client closed"));
  }
}
