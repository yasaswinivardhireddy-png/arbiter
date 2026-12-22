import { test } from "node:test";
import assert from "node:assert/strict";
import { RedisStore } from "../src/store.ts";

const url = process.env.REDIS_URL;

test("redis store: atomic counters under concurrency, TTL, cache get/set", { skip: !url && "REDIS_URL not set" }, async () => {
  const store = new RedisStore(url!, 2000);
  try {
    assert.equal(await store.ping(), true);
    const key = `test:${Date.now()}:${Math.random()}`;
    const results = await Promise.all(Array.from({ length: 200 }, () => store.hit(key, 1500)));
    assert.deepEqual([...results].sort((a, b) => a - b), Array.from({ length: 200 }, (_, i) => i + 1), "every hit counted exactly once");
    await new Promise((r) => setTimeout(r, 1700));
    assert.equal(await store.hit(key, 1500), 1, "window expired");

    await store.set(`${key}:c`, '{"a":1}', 500);
    assert.equal(await store.get(`${key}:c`), '{"a":1}');
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(await store.get(`${key}:c`), null);
  } finally {
    store.close();
  }
});

test("redis store: unreachable server fails fast instead of hanging", async () => {
  const store = new RedisStore("redis://127.0.0.1:1", 300);
  const started = Date.now();
  assert.equal(await store.ping(), false);
  assert.ok(Date.now() - started < 3000);
  store.close();
});
