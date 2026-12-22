/**
 * Removes personal data from free text before it leaves for a third-party model. Card numbers are matched as
 * 13-19 digits (spaces or dashes allowed) that pass the Luhn check, so order and tracking numbers stay readable.
 */

const CARD_CANDIDATE = /\b\d(?:[ -]?\d){12,18}\b/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const IBAN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g;
const PHONE_CANDIDATE = /(?<![\w-])\+?\(?\d[\d ().-]{7,}\d(?![\w-])/g;
const PHONE_CONTEXT = /(phone|mobile|cell|call|tel|whats ?app|contact|reach)[^.\n]{0,20}$/i;

/**
 * A digit run is treated as a phone number when it has 10-15 digits and looks like one: a "+" country code, an area
 * code in parentheses, three or more groups (555-123-4567), or a phone word just before it. Two-part identifiers such
 * as order numbers (112-4455667) are left alone so the agent and the model can still use them.
 */
function looksLikePhone(match: string, before: string): boolean {
  const digits = match.replace(/\D/g, "").length;
  if (digits < 10 || digits > 15) return false;
  if (match.startsWith("+") || match.includes("(")) return true;
  if (match.trim().split(/[ .-]+/).length >= 3) return true;
  return PHONE_CONTEXT.test(before);
}

export function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return digits.length > 0 && sum % 10 === 0;
}

export interface Redaction {
  text: string;
  counts: { card: number; email: number; phone: number; iban: number };
}

export function redact(input: string): Redaction {
  const counts = { card: 0, email: 0, phone: 0, iban: 0 };
  let text = input.replace(CARD_CANDIDATE, (m) => {
    const digits = m.replace(/[ -]/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) {
      counts.card++;
      return "[CARD]";
    }
    return m;
  });
  text = text.replace(EMAIL, () => {
    counts.email++;
    return "[EMAIL]";
  });
  text = text.replace(IBAN, () => {
    counts.iban++;
    return "[IBAN]";
  });
  text = text.replace(PHONE_CANDIDATE, (m: string, offset: number, whole: string) => {
    if (!looksLikePhone(m, whole.slice(Math.max(0, offset - 40), offset))) return m;
    counts.phone++;
    return "[PHONE]";
  });
  return { text, counts };
}
