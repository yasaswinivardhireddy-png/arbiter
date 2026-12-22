export const CATEGORIES = ["ITEM_NOT_RECEIVED", "NOT_AS_DESCRIBED", "UNAUTHORIZED", "DUPLICATE_CHARGE", "OTHER"] as const;
export const PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;
export const ACTIONS = ["ESCALATE", "REQUEST_EVIDENCE", "RESOLVE_FOR_BUYER", "RESOLVE_FOR_SELLER", "NONE"] as const;

export type Category = (typeof CATEGORIES)[number];
export type Priority = (typeof PRIORITIES)[number];
export type SuggestedAction = (typeof ACTIONS)[number];

export interface TriageOutput {
  category: Category;
  priority: Priority;
  suggestedAction: SuggestedAction;
  rationale: string;
  confidence: number;
}

/** JSON Schema sent to providers that support structured output, so the model is constrained at generation time. */
export const TRIAGE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["category", "priority", "suggestedAction", "rationale", "confidence"],
  properties: {
    category: { type: "string", enum: [...CATEGORIES] },
    priority: { type: "string", enum: [...PRIORITIES] },
    suggestedAction: { type: "string", enum: [...ACTIONS] },
    rationale: { type: "string", maxLength: 500 },
    confidence: { type: "number", minimum: 0, maximum: 1 },
  },
} as const;

export class SchemaError extends Error {}

/**
 * Validates model output again on our side: structured-output support differs by provider and model, and a reply
 * shaped by injected instructions must never reach the case. Unknown fields are dropped, enums are exact.
 */
export function parseTriage(raw: string): TriageOutput {
  let text = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fenced?.[1]) text = fenced[1];
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new SchemaError("Model output is not JSON");
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new SchemaError("Expected an object");
  const o = data as Record<string, unknown>;
  const pick = <T extends string>(key: string, allowed: readonly T[]): T => {
    const v = o[key];
    if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
      throw new SchemaError(`Invalid ${key}: ${JSON.stringify(v)?.slice(0, 60)}`);
    }
    return v as T;
  };
  const rationale = o.rationale;
  if (typeof rationale !== "string" || rationale.trim().length === 0) throw new SchemaError("Missing rationale");
  const confidence = o.confidence;
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new SchemaError("confidence must be a number in [0, 1]");
  }
  return {
    category: pick("category", CATEGORIES),
    priority: pick("priority", PRIORITIES),
    suggestedAction: pick("suggestedAction", ACTIONS),
    rationale: rationale.trim().slice(0, 500),
    confidence,
  };
}
