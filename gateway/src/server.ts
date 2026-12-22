import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { signJwt, verifyJwt, type Claims } from "./jwt.ts";
import { checkPassword, type User } from "./users.ts";
import type { Store } from "./store.ts";
import type { Metrics } from "./metrics.ts";
import { actorFromClaims, SYSTEM_ACTOR, type Actor, type DisputesClient, type UpstreamResponse } from "./disputes-client.ts";
import type { TriageService } from "./ai/triage.ts";

export interface GatewayDeps {
  users: Map<string, User>;
  jwtSecret: string;
  store: Store;
  disputes: DisputesClient;
  triage: TriageService;
  metrics: Metrics;
  tokenTtlSeconds?: number;
  userRateLimit?: number;
  loginRateLimit?: number;
  /** Number of reverse proxies in front of the gateway whose X-Forwarded-For entries are trusted. */
  trustProxyHops?: number;
  statsCacheMs?: number;
  log?: (entry: Record<string, unknown>) => void;
}

class HttpProblem extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Record<string, string>;
  constructor(status: number, code: string, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

const MAX_BODY = 64 * 1024;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

async function readJson(req: IncomingMessage): Promise<unknown> {
  const type = req.headers["content-type"] ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    throw new HttpProblem(415, "unsupported_media_type", "Send application/json");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpProblem(413, "payload_too_large", "Body exceeds 64 KB");
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpProblem(400, "invalid_json", "Body is not valid JSON");
  }
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", ...SECURITY_HEADERS, ...headers });
  res.end(text);
}

function problem(res: ServerResponse, p: HttpProblem): void {
  send(res, p.status, { status: p.status, code: p.code, detail: p.message }, { "content-type": "application/problem+json", ...p.headers });
}

/** Copies an upstream answer to the client, keeping only the headers the console needs. */
function relay(res: ServerResponse, up: UpstreamResponse, extra: Record<string, string> = {}): void {
  const headers: Record<string, string> = { "content-type": up.headers.get("content-type") ?? "application/json", ...extra };
  const etag = up.headers.get("etag");
  if (etag) headers["etag"] = etag;
  const replayed = up.headers.get("idempotent-replayed");
  if (replayed) headers["idempotent-replayed"] = replayed;
  const location = up.headers.get("location");
  if (location) headers["location"] = location.replace(/^.*\/v1\/disputes/, "/api/disputes");
  send(res, up.status, up.body, headers);
}

/**
 * With `trustProxyHops` proxies in front (e.g. nginx), the client is the address that the outermost
 * trusted proxy saw: counted from the right of X-Forwarded-For, so a client-supplied prefix is ignored.
 */
export function clientIp(req: IncomingMessage, trustProxyHops = 0): string {
  const socketIp = req.socket.remoteAddress ?? "unknown";
  if (trustProxyHops <= 0) return socketIp;
  const header = req.headers["x-forwarded-for"];
  const hops = (Array.isArray(header) ? header.join(",") : header ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return hops[hops.length - trustProxyHops] ?? hops[0] ?? socketIp;
}

export interface Gateway {
  server: Server;
  /** Resolves once all background triage jobs have settled (used by tests and graceful shutdown). */
  idle(): Promise<void>;
}

export function createGateway(deps: GatewayDeps): Gateway {
  const ttl = deps.tokenTtlSeconds ?? 3600;
  const userLimit = deps.userRateLimit ?? 120;
  const loginLimit = deps.loginRateLimit ?? 10;
  const statsTtl = deps.statsCacheMs ?? 10_000;
  const log = deps.log ?? ((e) => process.stdout.write(JSON.stringify(e) + "\n"));
  const background = new Set<Promise<void>>();

  async function limit(key: string, max: number): Promise<void> {
    let n: number;
    try {
      // Fixed window that starts at the first hit (the store sets the TTL atomically with the first INCR).
      n = await deps.store.hit(`rl:${key}`, 60_000);
    } catch {
      return; // fail open: a cache outage must not take the API down
    }
    if (n > max) {
      deps.metrics.rateLimited.inc({ scope: key.split(":")[0]! });
      throw new HttpProblem(429, "rate_limited", "Too many requests, slow down", { "retry-after": "60" });
    }
  }

  function authenticate(req: IncomingMessage): Claims {
    const h = req.headers.authorization;
    const claims = h?.startsWith("Bearer ") ? verifyJwt(h.slice(7), deps.jwtSecret) : null;
    if (!claims) throw new HttpProblem(401, "unauthorized", "Missing or invalid token", { "www-authenticate": "Bearer" });
    return claims;
  }

  function runTriage(id: string, dispute: Record<string, unknown>, requestId: string): Promise<UpstreamResponse> {
    return deps.triage
      .triage({
        reason: String(dispute.reason),
        amountMinor: Number(dispute.amountMinor),
        currency: String(dispute.currency),
        description: String(dispute.description ?? ""),
        status: String(dispute.status),
      })
      .then((t) => deps.disputes.call(SYSTEM_ACTOR, "PUT", `/v1/disputes/${id}/triage`, { body: t, requestId }));
  }

  function queueTriage(dispute: Record<string, unknown>, requestId: string): void {
    const id = String(dispute.id);
    const job = runTriage(id, dispute, requestId)
      .then((up) => log({ level: up.status < 300 ? "info" : "warn", msg: "triage stored", disputeId: id, status: up.status, requestId }))
      .catch((err: unknown) => log({ level: "error", msg: "triage failed", disputeId: id, error: String(err), requestId }))
      .finally(() => background.delete(job));
    background.add(job);
  }

  async function route(req: IncomingMessage, res: ServerResponse, requestId: string): Promise<string> {
    const url = new URL(req.url ?? "/", "http://gateway");
    const path = url.pathname;
    const method = req.method ?? "GET";

    if (path === "/healthz") {
      send(res, 200, { status: "ok" });
      return "/healthz";
    }
    if (path === "/readyz") {
      const [store, upstream] = await Promise.all([deps.store.ping(), deps.disputes.healthy()]);
      send(res, store && upstream ? 200 : 503, { store: store ? "up" : "down", disputes: upstream ? "up" : "down", llmCircuit: deps.triage.breakerState });
      return "/readyz";
    }
    if (path === "/metrics") {
      send(res, 200, deps.metrics.render(), { "content-type": "text/plain; version=0.0.4" });
      return "/metrics";
    }

    if (path === "/api/auth/login" && method === "POST") {
      await limit(`login:${clientIp(req, deps.trustProxyHops)}`, loginLimit);
      const body = (await readJson(req)) as { email?: unknown; password?: unknown };
      if (typeof body.email !== "string" || typeof body.password !== "string" || body.password.length > 200) {
        throw new HttpProblem(400, "invalid_request", "email and password are required");
      }
      const user = checkPassword(deps.users, body.email, body.password);
      if (!user) throw new HttpProblem(401, "invalid_credentials", "Wrong email or password");
      const claims = { sub: user.id, role: user.role, name: user.name, ...(user.merchantId ? { merchantId: user.merchantId } : {}) };
      send(res, 200, { token: signJwt(claims, deps.jwtSecret, ttl), user: claims, expiresIn: ttl });
      return "/api/auth/login";
    }

    if (!path.startsWith("/api/")) throw new HttpProblem(404, "not_found", "No such route");

    const claims = authenticate(req);
    await limit(`user:${claims.sub}`, userLimit);
    const actor: Actor = actorFromClaims(claims);

    if (path === "/api/me" && method === "GET") {
      send(res, 200, { sub: claims.sub, role: claims.role, name: claims.name, merchantId: claims.merchantId });
      return "/api/me";
    }

    if (path === "/api/disputes" && method === "GET") {
      const q = new URLSearchParams();
      for (const k of ["status", "merchantId", "limit", "cursor"]) {
        const v = url.searchParams.get(k);
        if (v) q.set(k, v);
      }
      relay(res, await deps.disputes.call(actor, "GET", `/v1/disputes?${q}`, { requestId }));
      return "/api/disputes";
    }

    if (path === "/api/disputes" && method === "POST") {
      const key = req.headers["idempotency-key"];
      const body = await readJson(req);
      const up = await deps.disputes.call(actor, "POST", "/v1/disputes", {
        body,
        requestId,
        headers: typeof key === "string" ? { "idempotency-key": key } : {},
      });
      // Only a newly created case is triaged; a replayed retry already has (or is getting) its triage.
      if (up.status === 201) queueTriage(JSON.parse(up.body) as Record<string, unknown>, requestId);
      relay(res, up);
      return "/api/disputes";
    }

    if (path === "/api/disputes/stats" && method === "GET") {
      const merchantId = url.searchParams.get("merchantId") ?? "";
      const scope = actor.role === "AGENT" ? `agent:${merchantId}` : `${actor.role}:${actor.merchantId ?? actor.id}`;
      const cacheKey = `stats:${scope}`;
      const cached = await deps.store.get(cacheKey).catch(() => null);
      if (cached) {
        deps.metrics.cache.inc({ result: "hit" });
        send(res, 200, cached, { "x-cache": "hit" });
        return "/api/disputes/stats";
      }
      deps.metrics.cache.inc({ result: "miss" });
      const q = actor.role === "AGENT" && merchantId ? `?merchantId=${encodeURIComponent(merchantId)}` : "";
      const up = await deps.disputes.call(actor, "GET", `/v1/disputes/stats${q}`, { requestId });
      if (up.status === 200) await deps.store.set(cacheKey, up.body, statsTtl).catch(() => undefined);
      relay(res, up, { "x-cache": "miss" });
      return "/api/disputes/stats";
    }

    const m = /^\/api\/disputes\/([^/]+)(?:\/(actions|evidence|triage))?$/.exec(path);
    if (m) {
      const id = m[1]!;
      if (!ID.test(id)) throw new HttpProblem(400, "invalid_id", "Malformed dispute id");
      const sub = m[2];
      const ifMatch = req.headers["if-match"];
      const matchHeader: Record<string, string> = typeof ifMatch === "string" ? { "if-match": ifMatch } : {};

      if (!sub && method === "GET") {
        relay(res, await deps.disputes.call(actor, "GET", `/v1/disputes/${id}`, { requestId }));
        return "/api/disputes/:id";
      }
      if ((sub === "actions" || sub === "evidence") && method === "POST") {
        const body = await readJson(req);
        relay(res, await deps.disputes.call(actor, "POST", `/v1/disputes/${id}/${sub}`, { body, requestId, headers: matchHeader }));
        return `/api/disputes/:id/${sub}`;
      }
      if (sub === "triage" && method === "POST") {
        if (actor.role !== "AGENT") throw new HttpProblem(403, "forbidden", "Only agents can re-run triage");
        const current = await deps.disputes.call(actor, "GET", `/v1/disputes/${id}`, { requestId });
        if (current.status !== 200) {
          relay(res, current);
          return "/api/disputes/:id/triage";
        }
        relay(res, await runTriage(id, JSON.parse(current.body) as Record<string, unknown>, requestId));
        return "/api/disputes/:id/triage";
      }
    }
    throw new HttpProblem(404, "not_found", "No such route");
  }

  const server = createServer((req, res) => {
    const started = performance.now();
    const incoming = req.headers["x-request-id"];
    const requestId = typeof incoming === "string" && /^[\w-]{1,64}$/.test(incoming) ? incoming : randomUUID();
    res.setHeader("x-request-id", requestId);
    let routeName = "unmatched";
    route(req, res, requestId)
      .then((r) => {
        routeName = r;
      })
      .catch((err: unknown) => {
        if (err instanceof HttpProblem) return problem(res, err);
        const upstreamDown = err instanceof Error && (err.name === "TimeoutError" || err instanceof TypeError);
        log({ level: "error", msg: "request failed", error: String(err), requestId });
        problem(res, upstreamDown
          ? new HttpProblem(503, "upstream_unavailable", "Disputes service is unavailable")
          : new HttpProblem(500, "internal_error", "Unexpected error"));
      })
      .finally(() => {
        const seconds = (performance.now() - started) / 1000;
        deps.metrics.requests.inc({ route: routeName, method: req.method ?? "", status: String(res.statusCode) });
        deps.metrics.latency.observe(seconds, { route: routeName });
      });
  });

  return {
    server,
    async idle() {
      while (background.size) await Promise.allSettled([...background]);
    },
  };
}
