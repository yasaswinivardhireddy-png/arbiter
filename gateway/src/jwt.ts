import { createHmac, timingSafeEqual } from "node:crypto";

export type Role = "BUYER" | "MERCHANT" | "AGENT";

export interface Claims {
  sub: string;
  role: Role;
  merchantId?: string;
  name: string;
  iat: number;
  exp: number;
}

const HEADER = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));

function b64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

function mac(secret: string, data: string): Buffer {
  return createHmac("sha256", secret).update(data).digest();
}

export function signJwt(claims: Omit<Claims, "iat" | "exp">, secret: string, ttlSeconds: number, now = Date.now()): string {
  const iat = Math.floor(now / 1000);
  const body = b64url(JSON.stringify({ ...claims, iat, exp: iat + ttlSeconds }));
  return `${HEADER}.${body}.${mac(secret, `${HEADER}.${body}`).toString("base64url")}`;
}

/**
 * Verifies an HS256 token. The header must match ours byte for byte, so "alg":"none" or algorithm-confusion tokens
 * are rejected before any signature work; the signature is compared in constant time.
 */
export function verifyJwt(token: string, secret: string, now = Date.now()): Claims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts as [string, string, string];
  if (header !== HEADER) return null;
  const expected = mac(secret, `${header}.${body}`);
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let claims: Claims;
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Claims;
  } catch {
    return null;
  }
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= now) return null;
  if (!["BUYER", "MERCHANT", "AGENT"].includes(claims.role) || typeof claims.sub !== "string") return null;
  return claims;
}
