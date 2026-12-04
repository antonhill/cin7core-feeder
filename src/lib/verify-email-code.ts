// Verifies a 6-digit email code for /login and /signup.
//
// Supabase issues two kinds of email code:
//   - an existing, confirmed user gets a sign-in ("magiclink") code;
//   - a brand-new user, when the project requires email confirmation, gets a sign-up
//     confirmation ("signup") code.
// Each must be verified with its own type; the wrong type is refused as "expired or invalid".
// Toolbox always tried "magiclink" (see the /login comment on why not "email"), so a new user
// could never finish /signup on a project that confirms emails (seen on the e-sign sandbox
// branch, 2026-12-04).
//
// So: try "magiclink" first. Only when that is refused as an invalid or expired code, try the
// same code as "signup". A code is consumed only by a successful verify, so the second attempt
// cannot burn a valid code, and a wrong code is still refused by both.
import type { SupabaseClient } from "@supabase/supabase-js";

type VerifyResult = Awaited<ReturnType<SupabaseClient["auth"]["verifyOtp"]>>;

function isWrongTypeRefusal(error: { status?: number; code?: string } | null): boolean {
  return !!error && (error.code === "otp_expired" || error.status === 403);
}

export async function verifyEmailCode(auth: Pick<SupabaseClient["auth"], "verifyOtp">, email: string, token: string): Promise<VerifyResult> {
  const first = await auth.verifyOtp({ email, token, type: "magiclink" });
  if (!isWrongTypeRefusal(first.error)) return first;
  const second = await auth.verifyOtp({ email, token, type: "signup" });
  if (!second.error) return second;
  // A rate limit or outage on the retry must be reported as such, not as a wrong code.
  const st = second.error.status ?? 0;
  if (st === 0 || st === 429 || st >= 500) return second;
  // When both refuse the code, report the first refusal (the normal sign-in path).
  return first;
}
