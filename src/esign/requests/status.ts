import "server-only";
// Display and cancellability rules for e-sign request states (design record §5.1 step 7, §6).
// Pure (server components and server modules only).

export type RequestState =
  | "claimed" | "create_unconfirmed" | "sent" | "viewed" | "completed_pending_recheck"
  | "accepted" | "declined" | "expired" | "archived" | "superseded"
  | "rejected_api_completion" | "send_failed" | "needs_review";

export type Tone = "neutral" | "progress" | "good" | "bad" | "attention";

const LABELS: Record<RequestState, { label: string; tone: Tone; help: string }> = {
  claimed: { label: "Sending", tone: "progress", help: "The request is being created with the signing provider." },
  create_unconfirmed: { label: "Confirming with provider", tone: "attention", help: "The provider did not confirm the send. Check status, or wait for reconciliation." },
  sent: { label: "Sent", tone: "progress", help: "The signing link has been emailed. Waiting for the customer." },
  viewed: { label: "Opened", tone: "progress", help: "The customer has opened the signing page." },
  completed_pending_recheck: { label: "Signed, verifying", tone: "progress", help: "Signed at the provider. Toolbox is re-checking the quote and evidence before accepting." },
  accepted: { label: "Accepted", tone: "good", help: "Signed by the customer and verified against the quote." },
  declined: { label: "Declined", tone: "bad", help: "The customer declined to sign." },
  expired: { label: "Expired", tone: "neutral", help: "The signing deadline passed." },
  archived: { label: "Cancelled", tone: "neutral", help: "Cancelled in Toolbox. The signing link no longer works." },
  superseded: { label: "Superseded", tone: "neutral", help: "Replaced by a newer request." },
  rejected_api_completion: { label: "Rejected", tone: "bad", help: "Completed by an API call, not by the customer. Not accepted." },
  send_failed: { label: "Send failed", tone: "bad", help: "No signing link was sent." },
  needs_review: { label: "Needs review", tone: "attention", help: "A check failed. A person must review this request; it was not accepted." },
};

export function isKnownState(s: string): s is RequestState {
  return Object.prototype.hasOwnProperty.call(LABELS, s);
}

export function describeState(s: string): { label: string; tone: Tone; help: string } {
  return isKnownState(s) ? LABELS[s] : { label: "Unknown", tone: "attention", help: "Unrecognised state." };
}

/** Only an adopted, still-open envelope can be cancelled (`sent`/`viewed` → `archived`). */
export function isCancellable(s: string): boolean {
  return s === "sent" || s === "viewed";
}

/** States where a signature may exist or a create may have happened: never cancellable (§5.1 step 7). */
export function isInFlight(s: string): boolean {
  return s === "claimed" || s === "create_unconfirmed" || s === "completed_pending_recheck";
}

export type EvidenceKind = "original_pdf" | "signed_pdf" | "audit_log";
export const EVIDENCE_KINDS: readonly EvidenceKind[] = ["original_pdf", "signed_pdf", "audit_log"];
export const EVIDENCE_LABELS: Record<EvidenceKind, string> = {
  original_pdf: "Original quote PDF",
  signed_pdf: "Signed PDF",
  audit_log: "Audit log",
};
export function isEvidenceKind(k: string): k is EvidenceKind {
  return (EVIDENCE_KINDS as readonly string[]).includes(k);
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const WHEN = new Intl.DateTimeFormat("en-ZA", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Johannesburg" });
export function formatWhen(iso: string | null): string {
  if (!iso) return "–";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "–" : WHEN.format(d);
}

export const TONE_CLASSES: Record<Tone, string> = {
  neutral: "bg-slate-100 text-slate-700",
  progress: "bg-sky-50 text-sky-800",
  good: "bg-emerald-50 text-emerald-800",
  bad: "bg-red-50 text-red-800",
  attention: "bg-amber-50 text-amber-900",
};
