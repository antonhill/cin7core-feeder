// User-facing messages for Supabase email-code (OTP) errors on /login and /signup.
//
// supabase-js copies the server's response body into `error.message`. When the auth server
// fails internally (for example, its mail provider rejects the send) the body can be `{}`, which
// was shown verbatim as the whole error. This maps every failure to a plain sentence. Raw server
// text is used only when it is a readable sentence, never JSON or an empty object.
// Pure: safe in client and server code.

export type OtpStage = "send" | "verify";

export interface OtpErrorLike {
  message?: string | null;
  status?: number | null;
  code?: string | null;
  name?: string | null;
}

const SEND_UNAVAILABLE = "We couldn't send the sign-in code right now. Please try again in a few minutes.";
const VERIFY_UNAVAILABLE = "We couldn't check the code right now. Please try again in a few minutes.";
const NETWORK = "We couldn't reach the sign-in service. Check your connection and try again.";
const RATE_LIMITED = "Too many codes have been requested. Please wait a few minutes, then try again.";
const BAD_CODE = "That code is incorrect or has expired. Check the latest email, or request a new code.";

/** A readable sentence, not a serialised object or array. */
function readable(message: string | null | undefined): string | null {
  const t = (message ?? "").trim();
  if (t.length < 3 || t.length > 200) return null;
  if (/^[[{]/.test(t)) return null;
  return t;
}

export function otpErrorMessage(error: OtpErrorLike, stage: OtpStage): string {
  const status = typeof error.status === "number" ? error.status : null;
  const code = error.code ?? null;

  if (error.name === "AuthRetryableFetchError" || status === 0) return NETWORK;
  if (status === 429 || code === "over_email_send_rate_limit" || code === "over_request_rate_limit") return RATE_LIMITED;
  if (stage === "verify" && (code === "otp_expired" || status === 403 || status === 401)) return BAD_CODE;
  if (status !== null && status >= 500) return stage === "send" ? SEND_UNAVAILABLE : VERIFY_UNAVAILABLE;

  return readable(error.message) ?? (stage === "send" ? SEND_UNAVAILABLE : VERIFY_UNAVAILABLE);
}

/**
 * Sign-in for an email with no account (Supabase refuses with `otp_disabled` because /login never
 * creates users). /login must treat this exactly like a sent code, so the response never reveals
 * whether an account exists (account-enumeration review of #316).
 */
export function isUnknownAccountRefusal(error: OtpErrorLike): boolean {
  return error.code === "otp_disabled" || /signups not allowed for otp/i.test(error.message ?? "");
}

/** Diagnostic fields only: never the email address, code or raw response. */
export function otpErrorLogFields(error: OtpErrorLike, stage: OtpStage): Record<string, string> {
  return { stage, status: String(error.status ?? "none"), code: String(error.code ?? "none"), name: String(error.name ?? "none") };
}
