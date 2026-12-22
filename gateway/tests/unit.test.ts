import { test } from "node:test";
import assert from "node:assert/strict";
import { signJwt, verifyJwt } from "../src/jwt.ts";
import { luhnValid, redact } from "../src/ai/redact.ts";
import { parseTriage, SchemaError } from "../src/ai/schema.ts";
import { CircuitBreaker, CircuitOpenError, HttpError, withRetry } from "../src/ai/resilience.ts";
import { encodeCommand, parseReply, RespError } from "../src/resp.ts";
import { rulesTriage } from "../src/ai/rules.ts";
import { MemoryStore } from "../src/store.ts";
import { checkPassword, demoUsers } from "../src/users.ts";

const SECRET = "test-secret-that-is-long-enough-123456";

test("jwt: round trip, tamper, expiry and alg confusion", () => {
  const t = signJwt({ sub: "u1", role: "AGENT", name: "Kim" }, SECRET, 60, 1_000_000);
  assert.equal(verifyJwt(t, SECRET, 1_000_000)?.sub, "u1");
  assert.equal(verifyJwt(t, "another-secret-another-secret-123", 1_000_000), null);
  assert.equal(verifyJwt(t, SECRET, 1_000_000 + 61_000), null, "expired");
  const [h, , s] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ sub: "u1", role: "AGENT", name: "x", iat: 1000, exp: 9e9 })).toString("base64url");
  assert.equal(verifyJwt(`${h}.${forged}.${s}`, SECRET, 1_000_000), null, "payload swap");
  const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  assert.equal(verifyJwt(`${none}.${forged}.`, SECRET, 1_000_000), null, "alg none");
  assert.equal(verifyJwt("a.b", SECRET), null);
});

test("users: correct password only, unknown user rejected", () => {
  const users = demoUsers("pw-123456");
  assert.equal(checkPassword(users, "KIM@arbiter.test ", "pw-123456")?.role, "AGENT");
  assert.equal(checkPassword(users, "kim@arbiter.test", "wrong"), null);
  assert.equal(checkPassword(users, "nobody@x.test", "pw-123456"), null);
});

function randomLuhn(len: number): string {
  const digits = Array.from({ length: len - 1 }, () => Math.floor(Math.random() * 10));
  for (let check = 0; check < 10; check++) {
    const candidate = [...digits, check].join("");
    if (luhnValid(candidate)) return candidate;
  }
  throw new Error("unreachable");
}

test("redact: 1,000 random Luhn-valid card numbers are always removed", () => {
  for (let i = 0; i < 1000; i++) {
    const card = randomLuhn(13 + (i % 7));
    const spaced = i % 3 === 0 ? card.replace(/(\d{4})(?=\d)/g, "$1 ") : i % 3 === 1 ? card.replace(/(\d{4})(?=\d)/g, "$1-") : card;
    const r = redact(`I was charged on card ${spaced} yesterday`);
    assert.ok(!r.text.includes(card.slice(-4) + " yesterday") || r.text.includes("[CARD]"), spaced);
    assert.equal(r.counts.card, 1, spaced);
    assert.ok(!/\d{6,}/.test(r.text.replace(/[ -]/g, "")), `digits leaked: ${r.text}`);
  }
});

test("redact: email, phone and IBAN removed; order numbers kept", () => {
  const r = redact("Contact jane.doe+x@mail.co or +91 98765 43210, IBAN DE89 3704 0044 0532 0130 00. Order 112-4455667");
  assert.match(r.text, /\[EMAIL\]/);
  assert.match(r.text, /\[PHONE\]/);
  assert.match(r.text, /\[IBAN\]/);
  assert.match(r.text, /Order 112-4455667/);
  assert.deepEqual(r.counts, { card: 0, email: 1, phone: 1, iban: 1 });
  for (const phone of ["call me on 9876543210", "at 555-123-4567 today", "dial (212) 555-0199", "+1 415 555 2671"]) {
    assert.equal(redact(phone).counts.phone, 1, phone);
  }
  for (const id of ["tracking 1Z999AA10123456784", "order 112-4455667", "on 2024-01-15", "ref 12345"]) {
    assert.equal(redact(id).counts.phone, 0, id);
  }
});

test("schema: accepts fenced valid JSON, rejects bad enums, ranges and prose", () => {
  const ok = parseTriage('```json\n{"category":"UNAUTHORIZED","priority":"URGENT","suggestedAction":"ESCALATE","rationale":" stolen card ","confidence":0.9,"extra":1}\n```');
  assert.deepEqual(ok, { category: "UNAUTHORIZED", priority: "URGENT", suggestedAction: "ESCALATE", rationale: "stolen card", confidence: 0.9 });
  const base = { category: "OTHER", priority: "LOW", suggestedAction: "NONE", rationale: "x", confidence: 0.5 };
  for (const bad of [
    { ...base, category: "REFUND_NOW" },
    { ...base, priority: "low" },
    { ...base, confidence: 1.5 },
    { ...base, confidence: "0.9" },
    { ...base, rationale: "" },
  ]) {
    assert.throws(() => parseTriage(JSON.stringify(bad)), SchemaError);
  }
  assert.throws(() => parseTriage("Sure, here you go"), SchemaError);
  assert.throws(() => parseTriage("[1,2]"), SchemaError);
});

test("retry: retries 5xx/429 with backoff, honours Retry-After, never retries 4xx", async () => {
  const sleeps: number[] = [];
  const opts = { attempts: 4, baseMs: 100, maxMs: 1000, sleep: async (ms: number) => void sleeps.push(ms), random: () => 1 };
  let n = 0;
  const v = await withRetry(async () => {
    n++;
    if (n === 1) throw new HttpError(503, "busy");
    if (n === 2) throw new HttpError(429, "slow down", 700);
    return "ok";
  }, opts);
  assert.equal(v, "ok");
  assert.deepEqual(sleeps, [100, 700]);

  let calls = 0;
  await assert.rejects(withRetry(async () => {
    calls++;
    throw new HttpError(400, "bad");
  }, opts));
  assert.equal(calls, 1);
});

test("circuit breaker: opens after threshold, half-open single probe, closes on success", async () => {
  let now = 0;
  const b = new CircuitBreaker(3, 1000, () => now);
  const fail = () => Promise.reject(new Error("x"));
  for (let i = 0; i < 3; i++) await assert.rejects(b.run(fail));
  assert.equal(b.state, "open");
  await assert.rejects(b.run(async () => 1), CircuitOpenError);
  now = 1000;
  assert.equal(b.state, "half-open");
  let release!: () => void;
  const probe = b.run(() => new Promise<number>((r) => (release = () => r(1))));
  await assert.rejects(b.run(async () => 2), CircuitOpenError, "only one probe at a time");
  release();
  assert.equal(await probe, 1);
  assert.equal(b.state, "closed");
});

test("resp: encodes commands and parses every reply type incrementally", () => {
  assert.equal(encodeCommand(["SET", "k", 5]).toString(), "*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$1\r\n5\r\n");
  const buf = Buffer.from("+OK\r\n:42\r\n$5\r\nhello\r\n$-1\r\n*2\r\n:1\r\n$1\r\nx\r\n-ERR boom\r\n");
  const out: unknown[] = [];
  let off = 0;
  for (;;) {
    const r = parseReply(buf, off);
    if (!r) break;
    out.push(r.value);
    off = r.next;
  }
  assert.deepEqual(out.slice(0, 5), ["OK", 42, "hello", null, [1, "x"]]);
  assert.ok(out[5] instanceof RespError);
  assert.equal(parseReply(Buffer.from("$5\r\nhel"), 0), null, "partial bulk string waits for more data");
});

test("rules: deterministic categories, priorities and status-valid suggestions", () => {
  const base = { amountMinor: 5000, currency: "USD", status: "OPEN" };
  assert.deepEqual(
    [rulesTriage({ ...base, reason: "UNAUTHORIZED", description: "I didn't make this" }).priority,
     rulesTriage({ ...base, reason: "UNAUTHORIZED", description: "x" }).suggestedAction],
    ["URGENT", "ESCALATE"],
  );
  assert.equal(rulesTriage({ ...base, reason: "OTHER", description: "I was charged twice" }).category, "DUPLICATE_CHARGE");
  assert.equal(rulesTriage({ ...base, amountMinor: 250_000, reason: "ITEM_NOT_RECEIVED", description: "never arrived" }).priority, "HIGH");
  assert.equal(rulesTriage({ ...base, status: "WAITING_FOR_SELLER", reason: "UNAUTHORIZED", description: "" }).suggestedAction, "NONE");
  assert.equal(rulesTriage({ ...base, status: "UNDER_REVIEW", reason: "NOT_AS_DESCRIBED", description: "broken" }).suggestedAction, "REQUEST_EVIDENCE");
});

test("memory store: fixed-window counter expires", async () => {
  let now = 0;
  const s = new MemoryStore(() => now);
  assert.equal(await s.hit("k", 1000), 1);
  assert.equal(await s.hit("k", 1000), 2);
  now = 1000;
  assert.equal(await s.hit("k", 1000), 1);
});

test("clientIp: trusts only the configured number of proxy hops", async () => {
  const { clientIp } = await import("../src/server.ts");
  const req = (xff?: string) => ({ socket: { remoteAddress: "10.0.0.9" }, headers: xff ? { "x-forwarded-for": xff } : {} }) as never;
  assert.equal(clientIp(req("1.1.1.1")), "10.0.0.9", "ignores the header by default");
  assert.equal(clientIp(req("6.6.6.6, 203.0.113.7"), 1), "203.0.113.7", "a spoofed prefix is ignored");
  assert.equal(clientIp(req("203.0.113.7"), 1), "203.0.113.7");
  assert.equal(clientIp(req(), 1), "10.0.0.9", "no header falls back to the socket");
});
