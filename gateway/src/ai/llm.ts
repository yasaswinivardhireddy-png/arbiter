import { TRIAGE_JSON_SCHEMA } from "./schema.ts";
import { HttpError } from "./resilience.ts";

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  complete(system: string, user: string, signal: AbortSignal): Promise<string>;
}

function retryAfterMs(res: Response): number | undefined {
  const h = res.headers.get("retry-after");
  if (!h) return undefined;
  const secs = Number(h);
  if (Number.isFinite(secs)) return secs * 1000;
  const at = Date.parse(h);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    throw new HttpError(res.status, `LLM provider returned ${res.status}: ${detail}`, retryAfterMs(res));
  }
  return (await res.json()) as unknown;
}

/** Any OpenAI-compatible Chat Completions endpoint (OpenAI, Azure OpenAI v1, Ollama, vLLM, LiteLLM). */
export class OpenAICompatibleProvider implements LlmProvider {
  readonly name = "openai-compatible";
  readonly model: string;
  readonly #baseUrl: string;
  readonly #apiKey: string | undefined;

  constructor(baseUrl: string, model: string, apiKey?: string) {
    this.#baseUrl = baseUrl.replace(/\/+$/, "");
    this.model = model;
    this.#apiKey = apiKey;
  }

  async complete(system: string, user: string, signal: AbortSignal): Promise<string> {
    const data = (await postJson(
      `${this.#baseUrl}/chat/completions`,
      this.#apiKey ? { authorization: `Bearer ${this.#apiKey}` } : {},
      {
        model: this.model,
        temperature: 0,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        response_format: { type: "json_schema", json_schema: { name: "dispute_triage", strict: true, schema: TRIAGE_JSON_SCHEMA } },
      },
      signal,
    )) as { choices?: Array<{ message?: { content?: string } }> };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new HttpError(502, "LLM response had no message content");
    return content;
  }
}

/** Google Gemini generateContent with a response schema (Gemini accepts an OpenAPI subset, so no maxLength etc.). */
export class GeminiProvider implements LlmProvider {
  readonly name = "gemini";
  readonly model: string;
  readonly #apiKey: string;
  readonly #baseUrl: string;

  constructor(apiKey: string, model: string, baseUrl = "https://generativelanguage.googleapis.com/v1beta") {
    this.#apiKey = apiKey;
    this.model = model;
    this.#baseUrl = baseUrl.replace(/\/+$/, "");
  }

  async complete(system: string, user: string, signal: AbortSignal): Promise<string> {
    const p = TRIAGE_JSON_SCHEMA.properties;
    const data = (await postJson(
      `${this.#baseUrl}/models/${encodeURIComponent(this.model)}:generateContent`,
      { "x-goog-api-key": this.#apiKey },
      {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          responseSchema: {
            type: "OBJECT",
            required: [...TRIAGE_JSON_SCHEMA.required],
            properties: {
              category: { type: "STRING", enum: [...p.category.enum] },
              priority: { type: "STRING", enum: [...p.priority.enum] },
              suggestedAction: { type: "STRING", enum: [...p.suggestedAction.enum] },
              rationale: { type: "STRING" },
              confidence: { type: "NUMBER" },
            },
          },
        },
      },
      signal,
    )) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    const text = data.candidates?.[0]?.content?.parts?.map((x) => x.text ?? "").join("");
    if (!text) throw new HttpError(502, "Gemini response had no text");
    return text;
  }
}
