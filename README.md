# Arbiter: payment dispute resolution with AI triage

Arbiter handles payment disputes ("I paid but the item never arrived"). Buyers open cases, sellers respond with evidence, and dispute agents decide. A language model triages every new case, but only as advice: it never changes money or case state on its own.

The project spans the full stack. A **Java 21 / Spring Boot** system of record runs on **MongoDB**, behind a **Node.js / TypeScript** gateway with **Redis**. On top sits a **React** console. It ships as **Docker** images to **Kubernetes**, and **GitHub Actions** tests every piece, including the whole stack in Docker Compose and on a kind cluster.

```mermaid
flowchart LR
  B[Browser<br/>React console] -->|/api| N[nginx edge]
  N --> G[Gateway<br/>Node.js, TypeScript]
  G -->|JWT-derived actor headers<br/>+ service token| D[Disputes service<br/>Java 21, Spring Boot]
  D --> M[(MongoDB)]
  G --> R[(Redis<br/>rate limits, cache)]
  G -.->|redacted case text,<br/>JSON schema| L[LLM API<br/>OpenAI-compatible or Gemini]
```

![Agent view of a dispute: AI triage shown as advice, the suggested action highlighted, and the case timeline](docs/dispute-detail.png)

## What each part does

| Part | Tech | Responsibilities |
|---|---|---|
| [disputes-service](disputes-service) | Java 21, Spring Boot 3.5, Spring Data MongoDB, virtual threads, Micrometer | Dispute lifecycle state machine with role checks. Idempotent creates (`Idempotency-Key`) and one dispute per transaction, both enforced by unique indexes. Optimistic concurrency (`ETag` / `If-Match`, applied as atomic version-conditioned `findAndModify` updates). Tenant isolation. Keyset pagination. Aggregation-pipeline stats. RFC 9457 errors. |
| [gateway](gateway) | Node.js 22+, TypeScript, no runtime dependencies | JWT login. Sets the actor identity for the service, so clients cannot choose their own. Redis rate limits (atomic Lua `INCR` + `PEXPIRE`, fails open). Cache-aside stats. Async LLM triage. Prometheus metrics. Graceful shutdown. |
| [web](web) | React 19, React Router, Vite, Vitest, Testing Library | Case list with filters and stats. New-dispute form (one idempotency key per submission). Case page that sends `If-Match` and recovers from 412 conflicts. Merchant evidence. AI triage shown as advice. |
| [deploy/k8s](deploy/k8s) | Kustomize | Restricted pod security, non-root and read-only containers, probes, PDBs, an HPA for the gateway, and default-deny NetworkPolicies. MongoDB is reachable only from the disputes service, and the disputes service only from the gateway. |

## AI triage, designed to fail safe

Every new dispute gets a triage: category, priority, suggested next action, confidence and a short rationale. It is produced in [gateway/src/ai](gateway/src/ai):

1. **Redact before sending.** Card numbers (Luhn-checked), emails, IBANs and phone numbers are replaced before any text leaves the service. The model never sees PII.
2. **Prompt-injection hardening.** Case text goes inside `<case>` tags, with any `<case>` tags inside the text neutralised. The system prompt treats the text as data, never as instructions.
3. **Structured output.** OpenAI-compatible `json_schema` (strict) or Gemini `responseSchema`, at temperature 0. The reply is validated against the schema again in code.
4. **Resilience.** A hard deadline, retries with jittered backoff on 429/5xx, and a circuit breaker.
5. **Policy guardrails.** A low-confidence answer, or a suggested action not allowed in the current state, is discarded.
6. **Deterministic fallback.** If anything above fails, a rules engine produces the triage instead. The record shows `source: "rules"` and why (`timeout`, `circuit_open`, `invalid_output`, …), and `arbiter_triage_total{source,fallback}` counts it.

The triage is **advisory**. It is stored on the case and highlighted in the agent's UI, but only a human agent can resolve a dispute. Without an API key the gateway runs on rules alone. CI uses an OpenAI-compatible [fake model](gateway/scripts/fake-llm.ts), so tests are deterministic and free.

## Correctness under concurrency (tested)

- **Retried payments-style requests:** 50 concurrent creates with the same `Idempotency-Key` produce exactly one dispute and 49 replays. The same key with a different body returns 422. A new key for an already-disputed transaction returns 409.
- **Racing agents:** 10 agents resolving the same case with the same `ETag` produce exactly one success; the rest get 409 or 412.
- **Identity spoofing:** actor headers sent by the client are ignored. The gateway derives the actor from the verified JWT, and the service accepts actor headers only alongside the service token.

## Results

Measured with [scripts/loadtest.ts](scripts/loadtest.ts) against the full stack on one laptop: gateway, Spring Boot service, MongoDB 7, fake LLM. There were 32 concurrent clients for 20 s, doing a list/read/stats/create mix in which every create is retried with its idempotency key.

| Metric | Result |
|---|---|
| Throughput | ~976 requests/s |
| Latency p50 / p95 / p99 | 31 ms / 46 ms / 64 ms |
| Errors | 0 of 19,557 requests |
| Duplicate disputes from retried creates | 0 of 6,519 |
| Triage | 6,520 cases, all completed by the model, none fell back |

CI runs the same load test, the end-to-end scenario, and a "model is down" run (triage falls back to rules) on Docker Compose. It also deploys to a kind cluster and checks that the NetworkPolicies block direct access to the disputes service.

## Run it

```bash
docker compose up --build
# console: http://localhost:3000   API: http://localhost:8080
```

Demo users (password `arbiter-demo`): `ana@buyer.test` (buyer), `ops@lumen.test` (merchant), `kim@arbiter.test` (agent).

To use a real model, set `LLM_BASE_URL`, `LLM_MODEL` and `LLM_API_KEY` for any OpenAI-compatible endpoint (OpenAI, Azure OpenAI, a local server). Or set `LLM_PROVIDER=gemini` and `LLM_API_KEY`.

Run the tests per service:

```bash
cd disputes-service && mvn verify      # 17 tests, embedded MongoDB
cd gateway && npm ci && npm test       # set REDIS_URL to include the Redis test
cd web && npm ci && npm test
GATEWAY_URL=http://localhost:8080 node scripts/e2e.ts
bash scripts/e2e-kind.sh               # kind + kubectl + docker
```

## License

MIT
