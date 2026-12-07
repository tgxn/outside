import { createHash, randomBytes, randomInt } from "node:crypto";

/** Opaque random token (32 bytes, base64url). Only its sha256 is ever stored. */
export const randomToken = (prefix = ""): string => prefix + randomBytes(32).toString("base64url");

export const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

// No 0/O/1/I to keep codes easy to read off a screen.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** One-time pairing code, e.g. "K7Q2-9XMV". */
export function pairingCode(): string {
  let s = "";
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
