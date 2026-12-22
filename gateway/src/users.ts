import { scryptSync, timingSafeEqual, randomBytes } from "node:crypto";
import type { Role } from "./jwt.ts";

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  merchantId?: string;
  salt: Buffer;
  hash: Buffer;
}

function hashPassword(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
}

/** Demo accounts for the console. Passwords are only kept as scrypt hashes. */
export function demoUsers(password: string): Map<string, User> {
  const seed: Array<Omit<User, "salt" | "hash">> = [
    { id: "buyer-ana", email: "ana@buyer.test", name: "Ana (buyer)", role: "BUYER" },
    { id: "buyer-raj", email: "raj@buyer.test", name: "Raj (buyer)", role: "BUYER" },
    { id: "merchant-lumen", email: "ops@lumen.test", name: "Lumen Electronics", role: "MERCHANT", merchantId: "m-lumen" },
    { id: "merchant-fern", email: "ops@fern.test", name: "Fern & Co", role: "MERCHANT", merchantId: "m-fern" },
    { id: "agent-kim", email: "kim@arbiter.test", name: "Kim (dispute agent)", role: "AGENT" },
  ];
  const users = new Map<string, User>();
  for (const u of seed) {
    const salt = randomBytes(16);
    users.set(u.email, { ...u, salt, hash: hashPassword(password, salt) });
  }
  return users;
}

// Used for unknown emails so a login attempt costs the same whether or not the account exists.
const DUMMY_SALT = randomBytes(16);
const DUMMY_HASH = hashPassword("dummy-password", DUMMY_SALT);

export function checkPassword(users: Map<string, User>, email: string, password: string): User | null {
  const user = users.get(email.trim().toLowerCase());
  const candidate = hashPassword(password, user?.salt ?? DUMMY_SALT);
  const ok = timingSafeEqual(candidate, user?.hash ?? DUMMY_HASH);
  return ok && user ? user : null;
}
