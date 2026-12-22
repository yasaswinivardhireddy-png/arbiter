/**
 * An OpenAI-compatible /v1/chat/completions double for local runs and CI, so the full LLM path (HTTP, structured
 * output, parsing, fallbacks) is exercised without an API key. FAKE_LLM_MODE: ok | slow | error | garbage | flaky.
 */
import { createServer } from "node:http";
import { rulesTriage } from "../src/ai/rules.ts";

const mode = process.env.FAKE_LLM_MODE ?? "ok";
const port = Number(process.env.PORT ?? 8090);
let calls = 0;

createServer(async (req, res) => {
  if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
    res.writeHead(404).end();
    return;
  }
  calls++;
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw) as { messages: Array<{ role: string; content: string }> };
  const user = body.messages.find((m) => m.role === "user")?.content ?? "";
  const caseJson = JSON.parse(user.replace(/^<case>\n/, "").replace(/\n<\/case>$/, "")) as {
    declaredReason: string;
    amount: string;
    status: string;
    buyerDescription: string;
  };

  if (mode === "error" || (mode === "flaky" && calls % 2 === 1)) {
    res.writeHead(503, { "content-type": "application/json", "retry-after": "0" }).end('{"error":"overloaded"}');
    return;
  }
  if (mode === "slow") await new Promise((r) => setTimeout(r, 30_000));

  const [amount, currency] = caseJson.amount.split(" ");
  const t = rulesTriage({
    reason: caseJson.declaredReason,
    amountMinor: Math.round(Number(amount) * 100),
    currency: currency ?? "USD",
    description: caseJson.buyerDescription,
    status: caseJson.status,
  });
  const content = mode === "garbage" ? "Sure! Here is my analysis: it's probably fine." : JSON.stringify({ ...t, rationale: t.rationale.replace(/^Rules:/, "Model:"), confidence: 0.82 });
  res.writeHead(200, { "content-type": "application/json" }).end(
    JSON.stringify({ id: `chatcmpl-${calls}`, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }] }),
  );
}).listen(port, () => process.stdout.write(`fake LLM (${mode}) on :${port}\n`));
