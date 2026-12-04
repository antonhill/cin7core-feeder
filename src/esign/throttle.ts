import "server-only";
// Per-organisation and per-user throttles for the session-authenticated e-sign actions and
// downloads (design record §16.5 residual from PR4; PR8). They use the 0131 fixed-window counter
// `esign_rate_limit_hit` (scope 'key', service role), with a domain-separated SHA-256 subject so
// the table never holds an org or user id in clear. Every throttle FAILS CLOSED: a counter error
// refuses the action.
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export type ThrottleName = "send_org" | "send_user" | "reconcile_org" | "cancel_org" | "download_user";

/** Window in seconds and the maximum hits per window. Pilot values; owner-tunable in code review. */
export const THROTTLES: Readonly<Record<ThrottleName, { windowSeconds: number; max: number }>> = {
  // A send fetches Cin7, checks a PDF and creates a provider envelope: the costly, outward action.
  send_org: { windowSeconds: 900, max: 10 },
  send_user: { windowSeconds: 900, max: 5 },
  // Per-request "check status" (reconcileUnconfirmed): one provider lookup each.
  reconcile_org: { windowSeconds: 600, max: 20 },
  // Cancel: one provider read and one archive each.
  cancel_org: { windowSeconds: 600, max: 20 },
  // Evidence downloads (each one a bucket read and a hash).
  download_user: { windowSeconds: 600, max: 60 },
};

export function throttleSubjectHash(name: ThrottleName, subject: string): string {
  return createHash("sha256").update(`esign-throttle-v1:${name}:${subject}`).digest("hex");
}

export type Throttle = (name: ThrottleName, subject: string) => Promise<boolean>;

/** True while the caller is within the limit. Any error is a refusal (fail closed). */
export function supabaseThrottle(db: SupabaseClient): Throttle {
  return async (name, subject) => {
    if (!subject) return false;
    const { windowSeconds, max } = THROTTLES[name];
    try {
      const { data, error } = await db.rpc("esign_rate_limit_hit", {
        p_scope: "key",
        p_subject_hash: throttleSubjectHash(name, subject),
        p_window_seconds: windowSeconds,
        p_max: max,
      });
      return !error && data === true;
    } catch {
      return false;
    }
  };
}

/** All of the named limits must allow; every one is counted (no short-circuit gaps). */
export async function allowAll(throttle: Throttle, checks: [ThrottleName, string][]): Promise<boolean> {
  const results = await Promise.all(checks.map(([n, s]) => throttle(n, s)));
  return results.every(Boolean);
}
