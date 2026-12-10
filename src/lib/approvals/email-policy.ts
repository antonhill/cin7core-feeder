// Outbound email policy for NewQuip approval notifications (pure; no I/O). The ONLY place that decides whether an approval email may leave the building.
//
// Fail closed: anything that is not exactly Vercel's "production" environment (a Preview, a local run, an unset variable) is RESTRICTED: the subject is marked
// [PREVIEW] and the message goes only to the exact allowlisted test mailboxes. A recipient outside the list is SUPPRESSED, never redirected; the in-app
// notification they have is unaffected. Production sends only after an EXPLICIT opt-in (NEWQUIP_PRODUCTION_EMAIL_ENABLED=true, default OFF): a configured RESEND_API_KEY alone
// never enables NewQuip Production email, because Preview and Production share one database and one notification queue. When enabled, Production behaviour is unchanged
// (no prefix, no allowlist).

export const PREVIEW_EMAIL_ALLOWLIST: readonly string[] = [
  "testing@sparkconsulting.co.za",
  "rep@sparkconsulting.co.za",
  "estimator@sparkconsulting.co.za",
  "manager@sparkconsulting.co.za",
  "anton@sparkconsulting.co.za",
];
export const PREVIEW_SUBJECT_PREFIX = "[PREVIEW] ";
export const PREVIEW_BODY_BANNER = "NewQuip PREVIEW notification (test environment, not a production message).";
/** Marker stored in last_error for a suppressed email until the database accepts the SUPPRESSED status (migration 0114). */
export const SUPPRESSED_MARK = "SUPPRESSED:";

export type EmailEnv = Readonly<Record<string, string | undefined>>;
export type EmailDecision = { action: "SEND"; subject: string; text: string } | { action: "SUPPRESS"; reason: string };

// The dedicated UAT deployment (CIN7_CREDENTIAL_STORE=uat) runs as Vercel "production" but is a TEST environment: it is RESTRICTED like a Preview (allowlist only, [PREVIEW] marking).
export const isRestricted = (env: EmailEnv): boolean => env.VERCEL_ENV !== "production" || env.CIN7_CREDENTIAL_STORE === "uat";

/**
 * The environment a queued email BELONGS to, recorded on the row when it is created (migration 0145) and checked again when it is sent. Preview, the UAT deployment and
 * Production can share one outbox table; without this tag a row queued elsewhere could be sent by Production once Production email is on.
 */
export type OriginEnv = "production" | "preview" | "uat" | "development";
export const ORIGIN_ENVS: readonly OriginEnv[] = ["production", "preview", "uat", "development"];
export const deploymentOrigin = (env: EmailEnv): OriginEnv => env.CIN7_CREDENTIAL_STORE === "uat" ? "uat" : env.VERCEL_ENV === "production" ? "production" : env.VERCEL_ENV === "preview" ? "preview" : "development";

/**
 * May this queued row leave from THIS deployment? `rowOrigin` is undefined when the column does not exist yet (migration 0145 not applied: behaviour is unchanged), null for a
 * row with no tag (queued before the migration, or by something that did not tag it) and a name otherwise. An untagged row is refused by an unrestricted Production
 * deployment (we cannot prove where it came from); a restricted deployment already sends only to the test allowlist, so it may send untagged rows.
 */
export function originAllows(rowOrigin: string | null | undefined, env: EmailEnv): { ok: true } | { ok: false; reason: string } {
  if (rowOrigin === undefined) return { ok: true };
  const here = deploymentOrigin(env);
  if (rowOrigin === null) return isRestricted(env) ? { ok: true } : { ok: false, reason: "This email has no environment tag, so Production cannot prove where it was queued; no email was sent. Send it again from here." };
  if (rowOrigin !== here) return { ok: false, reason: `This email was queued by the ${rowOrigin} environment, not ${here}; no email was sent.` };
  return { ok: true };
}

/** The Production-only enablement control. Exactly the string "true" (anything else, including "TRUE", "1" or unset, is OFF). Irrelevant outside Production. */
export const PRODUCTION_EMAIL_FLAG = "NEWQUIP_PRODUCTION_EMAIL_ENABLED";
export const productionEmailEnabled = (env: EmailEnv): boolean => env[PRODUCTION_EMAIL_FLAG] === "true";
/** True when this deployment is Production and the opt-in is OFF: NewQuip email must not leave. */
export const productionEmailBlocked = (env: EmailEnv): boolean => !isRestricted(env) && !productionEmailEnabled(env);
export const PRODUCTION_EMAIL_OFF = `Production email is not enabled (${PRODUCTION_EMAIL_FLAG}); no email was sent (the in-app notification is unaffected).`;

/** Exact, case-insensitive match against the list: no domain wildcards, no sub-addressing. */
export const isAllowlisted = (email: string): boolean => PREVIEW_EMAIL_ALLOWLIST.includes(email.trim().toLowerCase());

export function applyEmailPolicy(env: EmailEnv, mail: { to: string; subject: string; text: string }): EmailDecision {
  if (productionEmailBlocked(env)) return { action: "SUPPRESS", reason: PRODUCTION_EMAIL_OFF };
  if (!isRestricted(env)) return { action: "SEND", subject: mail.subject, text: mail.text };
  if (!isAllowlisted(mail.to)) return { action: "SUPPRESS", reason: `${mail.to.trim().toLowerCase()} is not on the Preview email allowlist; no email was sent (the in-app notification is unaffected).` };
  const subject = mail.subject.startsWith(PREVIEW_SUBJECT_PREFIX) ? mail.subject : `${PREVIEW_SUBJECT_PREFIX}${mail.subject}`;
  return { action: "SEND", subject, text: `${PREVIEW_BODY_BANNER}\n\n${mail.text}` };
}

/**
 * Where approval links point. NEXT_PUBLIC_SITE_URL wins; otherwise the STABLE per-branch alias (VERCEL_BRANCH_URL), never the per-deployment host
 * (VERCEL_URL), which goes stale at the next push. The deployment host is only the last resort.
 */
export function approvalBaseUrl(env: EmailEnv): string {
  const pick = env.NEXT_PUBLIC_SITE_URL?.trim() || (env.VERCEL_BRANCH_URL ? `https://${env.VERCEL_BRANCH_URL}` : "") || (env.VERCEL_URL ? `https://${env.VERCEL_URL}` : "");
  return pick.replace(/\/+$/, "");
}

/** Free text typed by an approver can mention costs or margins; the email (and notification) never repeats such a reason. It stays on the approval page. */
const CONFIDENTIAL_WORDS = /\b(costs?|costing|margins?|mark-?ups?|gross\s+profit|gp|profit(?:ability)?|landed|supplier\s+price)\b/i;
export const WITHHELD_REASON = "(withheld from email: it appears to mention costs or margins; open the approval to read it)";
export function safeReason(reason: string | null | undefined): string | null {
  const r = (reason ?? "").trim();
  if (!r) return null;
  return CONFIDENTIAL_WORDS.test(r) ? WITHHELD_REASON : r;
}

export interface EmailRowLike { status: string; last_error: string | null; channel?: string }
export type EmailDisplayStatus = "ACCEPTED" | "FAILED" | "SUPPRESSED" | "ABANDONED" | "QUEUED";
/** Honest status: SENT means the provider API accepted the message, not that it reached an inbox. */
export function displayEmailStatus(n: EmailRowLike): EmailDisplayStatus {
  if (n.status === "SUPPRESSED" || (n.status === "ABANDONED" && (n.last_error ?? "").startsWith(SUPPRESSED_MARK))) return "SUPPRESSED";
  if (n.status === "SENT") return "ACCEPTED";
  if (n.status === "FAILED") return "FAILED";
  if (n.status === "ABANDONED") return "ABANDONED";
  return "QUEUED";
}
export const EMAIL_STATUS_NOTE: Record<EmailDisplayStatus, string> = {
  ACCEPTED: "Accepted by the mail provider (Resend). This is not confirmation that it reached the inbox.",
  FAILED: "The provider refused it or could not be reached; it will not be retried automatically on a Preview.",
  SUPPRESSED: "Not sent: the Preview policy only emails the listed test mailboxes. The in-app notification was delivered.",
  ABANDONED: "Failed repeatedly; waiting for a manual retry.",
  QUEUED: "Waiting to be sent.",
};
