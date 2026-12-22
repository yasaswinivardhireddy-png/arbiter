export class HttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | undefined;

  constructor(status: number, message: string, retryAfterMs?: number) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Timeouts, network errors, 408, 429 and 5xx are worth retrying; other 4xx mean the request itself is wrong. */
export function isRetryable(err: unknown): boolean {
  if (err instanceof HttpError) return err.status === 408 || err.status === 429 || err.status >= 500;
  if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) return true;
  return err instanceof TypeError; // fetch network failures
}

export interface RetryOptions {
  attempts: number;
  baseMs: number;
  maxMs: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Exponential backoff with full jitter; honours Retry-After when the provider sends it. */
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions): Promise<T> {
  const sleep = opts.sleep ?? realSleep;
  const random = opts.random ?? Math.random;
  let last: unknown;
  for (let attempt = 1; attempt <= opts.attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      last = err;
      if (attempt === opts.attempts || !isRetryable(err)) throw err;
      const backoff = Math.min(opts.maxMs, opts.baseMs * 2 ** (attempt - 1)) * random();
      const hinted = err instanceof HttpError && err.retryAfterMs !== undefined ? err.retryAfterMs : 0;
      await sleep(Math.min(opts.maxMs, Math.max(backoff, hinted)));
    }
  }
  throw last;
}

export class CircuitOpenError extends Error {
  constructor() {
    super("Circuit open: provider is failing, using fallback");
    this.name = "CircuitOpenError";
  }
}

export type BreakerState = "closed" | "open" | "half-open";

/**
 * Stops calling a failing provider: after `threshold` consecutive failures it opens for `cooldownMs`, then lets a
 * single probe through (half-open). Success closes it; failure re-opens it.
 */
export class CircuitBreaker {
  readonly #threshold: number;
  readonly #cooldownMs: number;
  readonly #now: () => number;
  #failures = 0;
  #openedAt = 0;
  #state: BreakerState = "closed";
  #probing = false;

  constructor(threshold: number, cooldownMs: number, now: () => number = Date.now) {
    this.#threshold = threshold;
    this.#cooldownMs = cooldownMs;
    this.#now = now;
  }

  get state(): BreakerState {
    if (this.#state === "open" && this.#now() - this.#openedAt >= this.#cooldownMs) this.#state = "half-open";
    return this.#state;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const state = this.state;
    if (state === "open" || (state === "half-open" && this.#probing)) throw new CircuitOpenError();
    if (state === "half-open") this.#probing = true;
    try {
      const result = await fn();
      this.#failures = 0;
      this.#state = "closed";
      return result;
    } catch (err) {
      this.#failures++;
      if (state === "half-open" || this.#failures >= this.#threshold) {
        this.#state = "open";
        this.#openedAt = this.#now();
      }
      throw err;
    } finally {
      if (state === "half-open") this.#probing = false;
    }
  }
}
