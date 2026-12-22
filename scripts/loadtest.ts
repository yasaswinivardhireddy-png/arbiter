/**
 * Closed-loop load test through the gateway: N workers create disputes (each create retried once with the same
 * Idempotency-Key to simulate client retries) and read them back. Reports throughput, latency percentiles and
 * verifies that no retry produced a duplicate dispute.
 * Usage: GATEWAY_URL=http://localhost:8080 CONCURRENCY=32 DURATION_S=20 node scripts/loadtest.ts
 */
import { randomUUID } from "node:crypto";

const base = process.env.GATEWAY_URL ?? "http://localhost:8080";
const concurrency = Number(process.env.CONCURRENCY ?? 32);
const durationMs = Number(process.env.DURATION_S ?? 20) * 1000;
const password = process.env.DEMO_PASSWORD ?? "arbiter-demo";

async function login(email: string): Promise<string> {
  const res = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  if (!res.ok) throw new Error(`login failed: ${res.status}`);
  return ((await res.json()) as { token: string }).token;
}

// Each worker uses its own buyer token (signed for distinct users would need more accounts), so the per-user rate
// limit must be raised for the gateway under test via USER_RATE_LIMIT.
const token = await login("ana@buyer.test");
const latencies: number[] = [];
const statuses = new Map<number, number>();
const createdIds: string[] = [];
let duplicates = 0;
let requests = 0;

async function timed(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const t0 = performance.now();
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json()) as { id?: string };
  latencies.push(performance.now() - t0);
  statuses.set(res.status, (statuses.get(res.status) ?? 0) + 1);
  requests++;
  return { status: res.status, json };
}

const deadline = Date.now() + durationMs;
const started = performance.now();
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (Date.now() < deadline) {
      const key = randomUUID();
      const body = {
        transactionId: `lt-${randomUUID()}`,
        merchantId: Math.random() < 0.5 ? "m-lumen" : "m-fern",
        amountMinor: 500 + Math.floor(Math.random() * 200_000),
        currency: "USD",
        reason: ["ITEM_NOT_RECEIVED", "NOT_AS_DESCRIBED", "UNAUTHORIZED", "DUPLICATE_CHARGE"][Math.floor(Math.random() * 4)],
        description: "Load test dispute: item never arrived and seller is not responding.",
      };
      const first = await timed("POST", "/api/disputes", body, { "idempotency-key": key });
      const retry = await timed("POST", "/api/disputes", body, { "idempotency-key": key });
      if (first.json.id && retry.json.id && first.json.id !== retry.json.id) duplicates++;
      if (first.status === 201 && first.json.id) {
        createdIds.push(first.json.id);
        await timed("GET", `/api/disputes/${first.json.id}`);
      }
    }
  }),
);
const elapsedS = (performance.now() - started) / 1000;

latencies.sort((a, b) => a - b);
const pct = (p: number) => latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))]!.toFixed(1);
const errors = [...statuses].filter(([s]) => s >= 500 || s === 429).reduce((n, [, c]) => n + c, 0);
const summary = {
  concurrency,
  durationS: Number(elapsedS.toFixed(1)),
  requests,
  rps: Math.round(requests / elapsedS),
  disputesCreated: createdIds.length,
  duplicateDisputes: duplicates,
  errorRate: Number((errors / requests).toFixed(4)),
  statuses: Object.fromEntries(statuses),
  latencyMs: { p50: pct(50), p95: pct(95), p99: pct(99), max: latencies.at(-1)!.toFixed(1) },
};
process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
if (duplicates > 0 || errors > 0) process.exit(1);
