import type { Claims } from "./jwt.ts";

export interface Actor {
  id: string;
  role: "BUYER" | "MERCHANT" | "AGENT" | "SYSTEM";
  merchantId?: string;
}

export const SYSTEM_ACTOR: Actor = { id: "triage-worker", role: "SYSTEM" };

export function actorFromClaims(c: Claims): Actor {
  return { id: c.sub, role: c.role, ...(c.merchantId ? { merchantId: c.merchantId } : {}) };
}

export interface UpstreamResponse {
  status: number;
  headers: Headers;
  body: string;
}

/**
 * Talks to the Java disputes service. Identity headers are built only from the verified JWT (or the internal system
 * actor), never copied from the incoming request, so a caller cannot impersonate another user or role.
 */
export class DisputesClient {
  readonly #baseUrl: string;
  readonly #token: string;
  readonly #timeoutMs: number;

  constructor(baseUrl: string, serviceToken: string, timeoutMs = 5000) {
    this.#baseUrl = baseUrl.replace(/\/+$/, "");
    this.#token = serviceToken;
    this.#timeoutMs = timeoutMs;
  }

  async call(
    actor: Actor,
    method: string,
    path: string,
    opts: { body?: unknown; headers?: Record<string, string>; requestId?: string } = {},
  ): Promise<UpstreamResponse> {
    const headers: Record<string, string> = {
      accept: "application/json",
      "x-service-token": this.#token,
      "x-actor-id": actor.id,
      "x-actor-role": actor.role,
      ...(actor.merchantId ? { "x-actor-merchant": actor.merchantId } : {}),
      ...(opts.requestId ? { "x-request-id": opts.requestId } : {}),
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      ...opts.headers,
    };
    const res = await fetch(`${this.#baseUrl}${path}`, {
      method,
      headers,
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    return { status: res.status, headers: res.headers, body: await res.text() };
  }

  async healthy(): Promise<boolean> {
    try {
      const res = await fetch(`${this.#baseUrl}/actuator/health/readiness`, { signal: AbortSignal.timeout(2000) });
      return res.ok;
    } catch {
      return false;
    }
  }
}
