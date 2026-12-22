import { createGateway } from "./server.ts";
import { demoUsers } from "./users.ts";
import { MemoryStore, RedisStore, type Store } from "./store.ts";
import { Metrics } from "./metrics.ts";
import { DisputesClient } from "./disputes-client.ts";
import { TriageService } from "./ai/triage.ts";
import { CircuitBreaker } from "./ai/resilience.ts";
import { GeminiProvider, OpenAICompatibleProvider, type LlmProvider } from "./ai/llm.ts";

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") throw new Error(`Missing required environment variable ${name}`);
  return v;
}

function providerFromEnv(): LlmProvider | null {
  const kind = (process.env.LLM_PROVIDER ?? "none").toLowerCase();
  if (kind === "openai") {
    return new OpenAICompatibleProvider(env("LLM_BASE_URL", "https://api.openai.com/v1"), env("LLM_MODEL", "gpt-4o-mini"), process.env.LLM_API_KEY);
  }
  if (kind === "gemini") return new GeminiProvider(env("LLM_API_KEY"), env("LLM_MODEL", "gemini-2.0-flash"));
  if (kind === "none") return null;
  throw new Error(`Unknown LLM_PROVIDER ${kind} (use openai, gemini or none)`);
}

const jwtSecret = env("JWT_SECRET", process.env.NODE_ENV === "production" ? undefined : "dev-only-jwt-secret-change-me-please");
if (jwtSecret.length < 32) throw new Error("JWT_SECRET must be at least 32 characters");

const metrics = new Metrics();
const store: Store = process.env.REDIS_URL ? new RedisStore(process.env.REDIS_URL) : new MemoryStore();
const triage = new TriageService(
  providerFromEnv(),
  {
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 8000),
    minConfidence: Number(process.env.LLM_MIN_CONFIDENCE ?? 0.5),
    retry: { attempts: 3, baseMs: 200, maxMs: 2000 },
    breaker: new CircuitBreaker(5, 30_000),
  },
  metrics,
);

const gateway = createGateway({
  users: demoUsers(env("DEMO_PASSWORD", "arbiter-demo")),
  jwtSecret,
  store,
  disputes: new DisputesClient(env("DISPUTES_URL", "http://localhost:8081"), env("SERVICE_TOKEN", "dev-service-token-change-me")),
  triage,
  metrics,
  userRateLimit: Number(process.env.USER_RATE_LIMIT ?? 120),
  loginRateLimit: Number(process.env.LOGIN_RATE_LIMIT ?? 10),
  trustProxyHops: Number(process.env.TRUST_PROXY_HOPS ?? 0),
});

const port = Number(process.env.PORT ?? 8080);
gateway.server.listen(port, () => {
  process.stdout.write(JSON.stringify({ level: "info", msg: "gateway listening", port, store: store.kind, llm: process.env.LLM_PROVIDER ?? "none" }) + "\n");
});

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  process.stdout.write(JSON.stringify({ level: "info", msg: "shutting down", signal }) + "\n");
  gateway.server.close();
  await Promise.race([gateway.idle(), new Promise((r) => setTimeout(r, 10_000))]);
  store.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
