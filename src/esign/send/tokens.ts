import "server-only";
// Signing tokens (design record §9.1): 32 random bytes, base64url, only SHA-256 stored.
import { createHash, randomBytes } from "node:crypto";

export interface SigningToken {
  /** Goes into the signing-app URL path only. Never stored, never logged. */
  token: string;
  /** Lower-case hex SHA-256 of the token; the only form persisted. */
  sha256: string;
}

export function hashSigningToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function newSigningToken(random: (n: number) => Buffer = randomBytes): SigningToken {
  const token = random(32).toString("base64url");
  return { token, sha256: hashSigningToken(token) };
}

/** Signing-app link for a token. The origin is validated by readEsignConfig (https origin only). */
export function signingLink(origin: string, token: string): string {
  return `${origin}/s/${encodeURIComponent(token)}`;
}
