import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createGateway, type Gateway } from "../src/server.ts";
import { demoUsers } from "../src/users.ts";
import { MemoryStore } from "../src/store.ts";
import { Metrics } from "../src/metrics.ts";
import { DisputesClient } from "../src/disputes-client.ts";
import { TriageService } from "../src/ai/triage.ts";
import { CircuitBreaker } from "../src/ai/resilience.ts";
import { signJwt } from "../src/jwt.ts";

/** A tiny stand-in for the Java service that records what the gateway sends. */
interface Seen { method: string; url: string; headers: Record<string, string | string[] | undefined>; body: string }
const seen: Seen[] = [];
let statsCalls = 0;
let upstream: Server;
let gw: Gateway;
let base = "";
const SECRET = "gateway-test-secret-0123456789abcdef";

before(async () => {
  upstream = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
    const json = (status: number, v: unknown, h: Record<string, string> = {}) =>
      res.writeHead(status, { "content-type": "application/json", ...h }).end(JSON.stringify(v));
    if (req.url === "/actuator/health/readiness") return json(200, { status: "UP" });
    if (req.headers["x-service-token"] !== "svc-token-0123456789") return void res.writeHead(401).end();
    if (req.method === "POST" && req.url === "/v1/disputes") {
      const b = JSON.parse(body);
      const replay = req.headers["idempotency-key"] === "replay";
      return json(replay ? 200 : 201, { id: "d1", ...b, status: "OPEN", version: 1 }, {
        etag: '"1"',
        location: "/v1/disputes/d1",
        "idempotent-replayed": String(replay),
      });
    }
    if (req.url?.startsWith("/v1/disputes/stats")) {
      statsCalls++;
      return json(200, { total: 3 });
    }
    if (req.method === "GET" && req.url === "/v1/disputes/d1") {
      return json(200, { id: "d1", reason: "UNAUTHORIZED", amountMinor: 100, currency: "USD", description: "not me", status: "OPEN", version: 2 }, { etag: '"2"' });
    }
    if (req.method === "PUT" && req.url === "/v1/disputes/d1/triage") return json(200, { id: "d1", triage: JSON.parse(body), version: 3 });
    if (req.method === "POST" && req.url === "/v1/disputes/d1/actions") {
      return req.headers["if-match"] === '"1"' ? json(412, { code: "version_mismatch" }) : json(200, { id: "d1", version: 3 });
    }
    if (req.url?.startsWith("/v1/disputes?")) return json(200, { items: [] });
    json(404, { code: "not_found" });
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const upPort = (upstream.address() as AddressInfo).port;

  gw = createGateway({
    users: demoUsers("demo-pass-123"),
    jwtSecret: SECRET,
    store: new MemoryStore(),
    disputes: new DisputesClient(`http://127.0.0.1:${upPort}`, "svc-token-0123456789"),
    triage: new TriageService(null, { timeoutMs: 100, minConfidence: 0.5, retry: { attempts: 1, baseMs: 1, maxMs: 1 }, breaker: new CircuitBreaker(3, 1000) }),
    metrics: new Metrics(),
    userRateLimit: 40,
    loginRateLimit: 15,
    log: () => {},
  });
  await new Promise<void>((r) => gw.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(gw.server.address() as AddressInfo).port}`;
});

after(() => {
  gw.server.close();
  upstream.close();
});

async function login(email: string, password = "demo-pass-123") {
  const res = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  return { res, body: (await res.json()) as { token: string; user: { role: string } } };
}

const auth = (t: string) => ({ authorization: `Bearer ${t}`, "content-type": "application/json" });

test("login issues a JWT; wrong password is 401", async () => {
  const ok = await login("ana@buyer.test");
  assert.equal(ok.res.status, 200);
  assert.equal(ok.body.user.role, "BUYER");
  assert.equal((await login("ana@buyer.test", "nope")).res.status, 401);
});

test("unauthenticated and forged tokens are rejected", async () => {
  assert.equal((await fetch(`${base}/api/disputes`)).status, 401);
  const forged = signJwt({ sub: "agent-kim", role: "AGENT", name: "x" }, "some-other-secret-0123456789abcdef", 60);
  assert.equal((await fetch(`${base}/api/disputes`, { headers: auth(forged) })).status, 401);
});

test("identity comes from the JWT, never from client X-Actor headers", async () => {
  const { body } = await login("ana@buyer.test");
  seen.length = 0;
  await fetch(`${base}/api/disputes?status=OPEN&evil=1`, {
    headers: { ...auth(body.token), "x-actor-id": "agent-kim", "x-actor-role": "AGENT", "x-service-token": "guess" },
  });
  const h = seen[0]!.headers;
  assert.equal(h["x-actor-id"], "buyer-ana");
  assert.equal(h["x-actor-role"], "BUYER");
  assert.equal(h["x-service-token"], "svc-token-0123456789");
  assert.equal(seen[0]!.url, "/v1/disputes?status=OPEN", "unknown query params are dropped");
});

test("create forwards Idempotency-Key, rewrites Location and triages new cases once", async () => {
  const { body } = await login("raj@buyer.test");
  const payload = { transactionId: "t1", merchantId: "m-lumen", amountMinor: 100, currency: "USD", reason: "UNAUTHORIZED", description: "not me" };
  seen.length = 0;
  const res = await fetch(`${base}/api/disputes`, { method: "POST", headers: { ...auth(body.token), "idempotency-key": "k-1" }, body: JSON.stringify(payload) });
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("location"), "/api/disputes/d1");
  assert.equal(res.headers.get("etag"), '"1"');
  await gw.idle();
  const put = seen.find((s) => s.method === "PUT");
  assert.ok(put, "triage stored");
  assert.equal(put.headers["x-actor-role"], "SYSTEM");
  assert.equal(JSON.parse(put.body).source, "rules");
  assert.equal(seen[0]!.headers["idempotency-key"], "k-1");

  seen.length = 0;
  const replay = await fetch(`${base}/api/disputes`, { method: "POST", headers: { ...auth(body.token), "idempotency-key": "replay" }, body: JSON.stringify(payload) });
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get("idempotent-replayed"), "true");
  await gw.idle();
  assert.equal(seen.filter((s) => s.method === "PUT").length, 0, "replays are not re-triaged");
});

test("If-Match is forwarded and 412 is relayed", async () => {
  const { body } = await login("kim@arbiter.test");
  const res = await fetch(`${base}/api/disputes/d1/actions`, { method: "POST", headers: { ...auth(body.token), "if-match": '"1"' }, body: JSON.stringify({ action: "START_REVIEW" }) });
  assert.equal(res.status, 412);
});

test("only agents can re-run triage", async () => {
  const buyer = await login("ana@buyer.test");
  assert.equal((await fetch(`${base}/api/disputes/d1/triage`, { method: "POST", headers: auth(buyer.body.token) })).status, 403);
  const agent = await login("kim@arbiter.test");
  const res = await fetch(`${base}/api/disputes/d1/triage`, { method: "POST", headers: auth(agent.body.token) });
  assert.equal(res.status, 200);
  const out = (await res.json()) as { triage: { priority: string } };
  assert.equal(out.triage.priority, "URGENT");
});

test("stats are cached per scope", async () => {
  const { body } = await login("ops@lumen.test");
  statsCalls = 0;
  const a = await fetch(`${base}/api/disputes/stats`, { headers: auth(body.token) });
  const b = await fetch(`${base}/api/disputes/stats`, { headers: auth(body.token) });
  assert.equal(a.headers.get("x-cache"), "miss");
  assert.equal(b.headers.get("x-cache"), "hit");
  assert.deepEqual(await b.json(), { total: 3 });
  assert.equal(statsCalls, 1);
});

test("input hardening: bad JSON, wrong content type, oversized body, bad id", async () => {
  const { body } = await login("ana@buyer.test");
  const post = (b: string, h: Record<string, string> = auth(body.token)) => fetch(`${base}/api/disputes`, { method: "POST", headers: h, body: b });
  assert.equal((await post("{not json")).status, 400);
  assert.equal((await post("{}", { authorization: `Bearer ${body.token}`, "content-type": "text/plain" })).status, 415);
  assert.equal((await post(JSON.stringify({ d: "x".repeat(70_000) }))).status, 413);
  assert.equal((await fetch(`${base}/api/disputes/..%2Fadmin`, { headers: auth(body.token) })).status, 400);
});

test("rate limits: login per IP and API per user return 429 with Retry-After", async () => {
  let last = 0;
  for (let i = 0; i < 10; i++) last = (await login("ops@fern.test", "bad")).res.status;
  assert.equal(last, 429);
  const token = signJwt({ sub: "rl-user", role: "BUYER", name: "x" }, SECRET, 60);
  const statuses: number[] = [];
  for (let i = 0; i < 45; i++) statuses.push((await fetch(`${base}/api/me`, { headers: auth(token) })).status);
  assert.equal(statuses.filter((s) => s === 200).length, 40);
  const res = await fetch(`${base}/api/me`, { headers: auth(token) });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "60");
});

test("health, readiness, metrics and security headers", async () => {
  const ready = await fetch(`${base}/readyz`);
  assert.equal(ready.status, 200);
  const metrics = await (await fetch(`${base}/metrics`)).text();
  assert.match(metrics, /arbiter_http_requests_total\{.*route="\/api\/disputes".*\} \d+/);
  assert.match(metrics, /arbiter_rate_limited_total/);
  const res = await fetch(`${base}/healthz`, { headers: { "x-request-id": "abc-123" } });
  assert.equal(res.headers.get("x-request-id"), "abc-123");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});
