/**
 * End-to-end scenario against a running stack (gateway -> disputes service -> MongoDB, Redis, LLM).
 * Usage: GATEWAY_URL=http://localhost:8080 node scripts/e2e.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const base = process.env.GATEWAY_URL ?? "http://localhost:8080";
const password = process.env.DEMO_PASSWORD ?? "arbiter-demo";
const expectSource = process.env.EXPECT_TRIAGE_SOURCE; // "llm" when a (fake) model is wired in

async function call(token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
}

async function login(email: string): Promise<string> {
  const r = await call(null, "POST", "/api/auth/login", { email, password });
  assert.equal(r.status, 200, `login ${email}`);
  return r.json.token as string;
}

function step(name: string) {
  process.stdout.write(`  - ${name}\n`);
}

const buyer = await login("ana@buyer.test");
const otherBuyer = await login("raj@buyer.test");
const merchant = await login("ops@lumen.test");
const otherMerchant = await login("ops@fern.test");
const agent = await login("kim@arbiter.test");

const txn = `txn-${randomUUID().slice(0, 12)}`;
const key = randomUUID();
const create = {
  transactionId: txn,
  merchantId: "m-lumen",
  amountMinor: 189_900,
  currency: "USD",
  reason: "ITEM_NOT_RECEIVED",
  description: "Paid for headphones 3 weeks ago, tracking has not moved. Card 4111 1111 1111 1111, reach me at ana@example.com",
};

step("50 concurrent retries of one create (same Idempotency-Key) -> exactly one dispute");
const results = await Promise.all(Array.from({ length: 50 }, () => call(buyer, "POST", "/api/disputes", create, { "idempotency-key": key })));
const created = results.filter((r) => r.status === 201);
const replayed = results.filter((r) => r.status === 200);
assert.equal(created.length, 1, `created: ${results.map((r) => r.status).join(",")}`);
assert.equal(replayed.length, 49);
const ids = new Set(results.map((r) => r.json.id));
assert.equal(ids.size, 1);
const id = [...ids][0] as string;

step("same key with a different body -> 422; new key for the same transaction -> 409");
assert.equal((await call(buyer, "POST", "/api/disputes", { ...create, amountMinor: 1 }, { "idempotency-key": key })).status, 422);
assert.equal((await call(buyer, "POST", "/api/disputes", create, { "idempotency-key": randomUUID() })).status, 409);

step("tenant isolation: other buyer and other merchant get 404, owner merchant sees it");
assert.equal((await call(otherBuyer, "GET", `/api/disputes/${id}`)).status, 404);
assert.equal((await call(otherMerchant, "GET", `/api/disputes/${id}`)).status, 404);
assert.equal((await call(merchant, "GET", `/api/disputes/${id}`)).status, 200);

step("async AI triage lands on the case with PII-free rationale");
let triage: Record<string, unknown> | undefined;
for (let i = 0; i < 150 && !triage; i++) {
  const r = await call(agent, "GET", `/api/disputes/${id}`);
  triage = r.json.triage;
  if (!triage) await new Promise((res) => setTimeout(res, 100));
}
assert.ok(triage, "triage never arrived");
assert.equal(triage.category, "ITEM_NOT_RECEIVED");
assert.equal(triage.priority, "HIGH");
if (expectSource) assert.equal(triage.source, expectSource);
assert.ok(!JSON.stringify(triage).includes("4111"));

step("lifecycle with optimistic concurrency: escalate -> request evidence -> merchant evidence -> resolve");
let r = await call(buyer, "POST", `/api/disputes/${id}/actions`, { action: "ESCALATE", note: "No response from seller" });
assert.equal(r.status, 200);
const etag = r.headers.get("etag")!;
r = await call(agent, "POST", `/api/disputes/${id}/actions`, { action: "REQUEST_EVIDENCE" }, { "if-match": '"1"' });
assert.equal(r.status, 412, "stale If-Match rejected");
r = await call(agent, "POST", `/api/disputes/${id}/actions`, { action: "REQUEST_EVIDENCE", note: "Proof of delivery please" }, { "if-match": etag });
assert.equal(r.status, 200);
assert.equal(r.json.status, "WAITING_FOR_SELLER");
r = await call(merchant, "POST", `/api/disputes/${id}/evidence`, { type: "TRACKING", note: "Carrier shows delivered to locker 14" });
assert.equal(r.json.status, "UNDER_REVIEW");
assert.equal((await call(merchant, "POST", `/api/disputes/${id}/actions`, { action: "RESOLVE_FOR_SELLER" })).status, 403, "merchant cannot decide");

step("10 agents race to resolve with the same ETag -> exactly one wins");
const current = await call(agent, "GET", `/api/disputes/${id}`);
const race = await Promise.all(
  Array.from({ length: 10 }, (_, i) =>
    call(agent, "POST", `/api/disputes/${id}/actions`, { action: i % 2 ? "RESOLVE_FOR_BUYER" : "RESOLVE_FOR_SELLER" }, { "if-match": current.headers.get("etag")! }),
  ),
);
assert.equal(race.filter((x) => x.status === 200).length, 1, race.map((x) => x.status).join(","));
assert.ok(race.every((x) => [200, 409, 412].includes(x.status)));
const final = await call(agent, "GET", `/api/disputes/${id}`);
assert.match(final.json.status, /^RESOLVED_/);
assert.ok(final.json.timeline.length >= 6);

step("stats: cache miss then hit");
const s1 = await call(merchant, "GET", "/api/disputes/stats");
const s2 = await call(merchant, "GET", "/api/disputes/stats");
assert.equal(s1.status, 200);
assert.equal(s2.headers.get("x-cache"), "hit");

step("readiness and metrics");
const ready = await call(null, "GET", "/readyz");
assert.equal(ready.status, 200, JSON.stringify(ready.json));
const metrics = await (await fetch(`${base}/metrics`)).text();
assert.match(metrics, /arbiter_triage_total/);
assert.match(metrics, /arbiter_pii_redactions_total\{kind="card"\}/);

process.stdout.write(`e2e passed (dispute ${id}, triage source ${triage.source})\n`);
