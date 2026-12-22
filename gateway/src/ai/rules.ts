import type { Category, Priority, SuggestedAction, TriageOutput } from "./schema.ts";

export interface CaseFacts {
  reason: string;
  amountMinor: number;
  currency: string;
  description: string;
  status: string;
}

const SIGNALS: Array<[Category, RegExp]> = [
  ["UNAUTHORIZED", /\b(unauthori[sz]ed|did ?n[o']t (authori[sz]e|make)|stolen|fraud|don'?t recogni[sz]e|hacked)\b/i],
  ["DUPLICATE_CHARGE", /\b(charged twice|double[- ]?charged?|duplicate|billed twice|two charges)\b/i],
  ["ITEM_NOT_RECEIVED", /\b(never (arrived|received|came)|not (arrived|received|delivered)|did ?n[o']t (arrive|receive)|tracking|lost in transit)\b/i],
  ["NOT_AS_DESCRIBED", /\b(broken|damaged|defective|counterfeit|fake|wrong (item|size|colou?r)|not as described|different from)\b/i],
];

/** Which suggestions make sense from each case status (mirrors the disputes service state machine). */
export const ACTIONS_BY_STATUS: Record<string, readonly SuggestedAction[]> = {
  OPEN: ["ESCALATE", "NONE"],
  UNDER_REVIEW: ["REQUEST_EVIDENCE", "RESOLVE_FOR_BUYER", "RESOLVE_FOR_SELLER", "NONE"],
  WAITING_FOR_SELLER: ["NONE"],
};

/**
 * Deterministic triage used when the model is unavailable, slow, low-confidence or returns something invalid.
 * Transparent and auditable: every decision is a keyword or threshold a reviewer can read.
 */
export function rulesTriage(c: CaseFacts): TriageOutput {
  const matched = SIGNALS.find(([, re]) => re.test(c.description))?.[0];
  const declared = (["ITEM_NOT_RECEIVED", "NOT_AS_DESCRIBED", "UNAUTHORIZED", "DUPLICATE_CHARGE"] as string[]).includes(c.reason)
    ? (c.reason as Category)
    : undefined;
  const category: Category = declared ?? matched ?? "OTHER";

  let priority: Priority = c.amountMinor >= 100_000 ? "HIGH" : c.amountMinor >= 20_000 ? "MEDIUM" : "LOW";
  if (category === "UNAUTHORIZED") priority = "URGENT";
  else if (category === "DUPLICATE_CHARGE" && priority === "LOW") priority = "MEDIUM";

  const allowed = ACTIONS_BY_STATUS[c.status] ?? ["NONE"];
  let suggestedAction: SuggestedAction = "NONE";
  if (c.status === "OPEN" && (category === "UNAUTHORIZED" || category === "DUPLICATE_CHARGE" || priority === "HIGH")) {
    suggestedAction = "ESCALATE";
  } else if (c.status === "UNDER_REVIEW" && category !== "OTHER") {
    suggestedAction = "REQUEST_EVIDENCE";
  }
  if (!allowed.includes(suggestedAction)) suggestedAction = "NONE";

  const why = [
    declared ? `buyer selected ${declared}` : matched ? `description mentions ${matched.toLowerCase().replaceAll("_", " ")}` : "no clear signal",
    `amount ${(c.amountMinor / 100).toFixed(2)} ${c.currency}`,
  ];
  const agrees = declared !== undefined && (matched === undefined || matched === declared);
  return {
    category,
    priority,
    suggestedAction,
    rationale: `Rules: ${why.join("; ")}.`,
    confidence: agrees ? 0.6 : 0.4,
  };
}
