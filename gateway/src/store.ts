import { RedisClient } from "./resp.ts";

/** Shared state for rate limits and response caching. Redis in deployments, in-process memory for local dev. */
export interface Store {
  readonly kind: "redis" | "memory";
  /** Counts a hit in the current fixed window and returns the total so far. */
  hit(key: string, windowMs: number): Promise<number>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs: number): Promise<void>;
  ping(): Promise<boolean>;
  close(): void;
}

// INCR and PEXPIRE in one atomic step: a crash between them can never leave a counter without a TTL.
const HIT_SCRIPT = "local n = redis.call('INCR', KEYS[1]) if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end return n";

export class RedisStore implements Store {
  readonly kind = "redis" as const;
  readonly #client: RedisClient;

  constructor(url: string, timeoutMs?: number) {
    this.#client = new RedisClient(url, timeoutMs);
  }

  async hit(key: string, windowMs: number): Promise<number> {
    return Number(await this.#client.command(["EVAL", HIT_SCRIPT, 1, key, windowMs]));
  }

  async get(key: string): Promise<string | null> {
    const v = await this.#client.command(["GET", key]);
    return typeof v === "string" ? v : null;
  }

  async set(key: string, value: string, ttlMs: number): Promise<void> {
    await this.#client.command(["SET", key, value, "PX", ttlMs]);
  }

  async ping(): Promise<boolean> {
    try {
      return (await this.#client.command(["PING"])) === "PONG";
    } catch {
      return false;
    }
  }

  close(): void {
    this.#client.close();
  }
}

export class MemoryStore implements Store {
  readonly kind = "memory" as const;
  readonly #data = new Map<string, { value: string; expires: number }>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  #live(key: string) {
    const e = this.#data.get(key);
    if (e && e.expires <= this.#now()) {
      this.#data.delete(key);
      return undefined;
    }
    return e;
  }

  async hit(key: string, windowMs: number): Promise<number> {
    const e = this.#live(key);
    const n = e ? Number(e.value) + 1 : 1;
    this.#data.set(key, { value: String(n), expires: e?.expires ?? this.#now() + windowMs });
    return n;
  }

  async get(key: string): Promise<string | null> {
    return this.#live(key)?.value ?? null;
  }

  async set(key: string, value: string, ttlMs: number): Promise<void> {
    this.#data.set(key, { value, expires: this.#now() + ttlMs });
  }

  async ping(): Promise<boolean> {
    return true;
  }

  close(): void {
    this.#data.clear();
  }
}
