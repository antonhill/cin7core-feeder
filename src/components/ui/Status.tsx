import type { BadgeTone } from "@/components/ui/Badge";

/**
 * The one domain-status indicator for NewQuip (claim, variation, invoice, approval and scope states). Badge stays the generic pill for the rest of the
 * Toolbox. Presentation only; callers decide the tone from their own domain logic.
 *
 * Readability rules (NewQuip UI hotfix): the label is a plain word ("Priced", "Provisional", "Complete") and carries the meaning on its own, so there is no
 * decorative dot, tick, exclamation mark or cross in front of it. Only an ACTIONABLE state is tinted: warning (amber) and danger (red) keep a pale pill; every
 * other tone is plain charcoal text. Every tone is checked to at least 4.5:1 against its own surface, and no meaning rests on colour alone because the text names the state.
 */
const TONE: Record<BadgeTone, string> = {
  neutral: "text-slate-800",
  primary: "text-slate-800",
  success: "text-slate-800",
  info: "text-slate-800",
  warning: "rounded-md bg-amber-50 px-2 py-0.5 text-amber-900",
  danger: "rounded-md bg-red-50 px-2 py-0.5 text-red-800",
};

export function Status({ tone = "neutral", children }: { tone?: BadgeTone; children: React.ReactNode }) {
  return (
    <span className={`inline-flex max-w-full items-center whitespace-nowrap text-xs font-semibold ${TONE[tone]}`} data-tone={tone}>
      {children}
    </span>
  );
}

/** BASE or VARIATION: the one way a scope is identified wherever amounts of both appear. */
export function ScopeTag({ scope }: { scope: "BASE" | "VARIATION" | string }) {
  return scope === "VARIATION" ? <Status tone="primary">Variation</Status> : <Status tone="neutral">Base</Status>;
}

/** Codes whose sentence-cased form reads as machine output; the business wording is stated, not derived. */
const WORDING: Record<string, string> = {
  FAILED_CONFIRMED_NO_WRITE: "Failed, nothing written",
  FAILED_UNCERTAIN: "Outcome uncertain",
  CANCELLED_BEFORE_WRITE: "Cancelled",
  CIN7_PENDING: "Awaiting Cin7 result",
};

/** Sentence-case wording for a stored status or state code, e.g. READY_FOR_APPROVAL -> "Ready for approval", CIN7_CREATED -> "Cin7 created". */
export function statusText(code: string): string {
  if (Object.hasOwn(WORDING, code)) return WORDING[code];
  const s = code.replace(/_/g, " ").toLowerCase().replace(/\bcin7\b/g, "Cin7").replace(/\bvat\b/g, "VAT");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
