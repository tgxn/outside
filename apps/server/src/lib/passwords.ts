import { hash, verify } from "@node-rs/argon2";
import { badRequest } from "./errors";

// @node-rs/argon2 defaults: argon2id, m=19 MiB, t=2, p=1 (OWASP minimum).
export const hashPassword = (password: string): Promise<string> => hash(password);

let dummyHash: Promise<string> | undefined;

/** Constant-ish time verify: a missing user still costs one argon2 verification. */
export async function verifyPassword(passwordHash: string | undefined, password: string): Promise<boolean> {
  if (!passwordHash) {
    dummyHash ??= hash("not-a-real-password");
    await verify(await dummyHash, password).catch(() => false);
    return false;
  }
  return verify(passwordHash, password).catch(() => false);
}

export const PASSWORD_MIN = 8;

export function assertPasswordPolicy(password: string): void {
  if (password.length < PASSWORD_MIN) throw badRequest(`Password must be at least ${PASSWORD_MIN} characters`);
  if (password.length > 512) throw badRequest("Password too long");
}
