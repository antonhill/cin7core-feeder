"use client";

import { Section, ValueRows } from "@/components/ui/Section";
import type { ReactNode } from "react";
import { rand } from "./phase-ux-format";

// PHASE 3 · THE MANAGER'S DECISION on ONE screen. It replaces the stack that used to precede the approval controls (owner strip, readiness alert, Rep summary, evidence table, Estimator result block) with five
// short facts and the list of what is still open. Presentational: every value is passed in from data the page already holds, the approval controls and their gates are the existing ones (passed as children), and
// the margin is only passed to roles that may see it.
export interface DecisionEvidence { label: string; recorded: boolean }

export function ManagerDecision({ decider, statusLine, totals, verification, margin, signoff, evidence, exceptions, afterFacts, children, confirmed, onOpenWork }: {
  decider: string; statusLine: string;
  /** The amount the Rep confirmed with the customer, as text (null = none yet). */
  confirmed?: string | null;
  /** Opens the work that is blocking the decision (permitted for the Manager: it is read-only for them). */
  onOpenWork?: () => void;
  totals: { exVat: number | null; vat: number | null; incVat: number | null };
  verification: { required: number; verified: number } | null;
  margin: { value: string; note: string } | null;
  signoff: { by: string | null; at: string | null; state: "current" | "stale" | "none" };
  evidence: DecisionEvidence[]; exceptions: string[]; afterFacts?: ReactNode; children?: ReactNode;
}) {
  const evidenceOpen = evidence.filter((e) => !e.recorded).length;
  const signoffText = signoff.state === "current" ? `Signed off by ${signoff.by ?? "Estimator"}${signoff.at ? `, ${signoff.at}` : ""}` : signoff.state === "stale" ? "Out of date: the quotation changed after sign-off." : "Not signed off yet.";
  const verificationText = verification == null ? "Not applicable to this quotation" : `${verification.verified} of ${verification.required} verified. ${verification.verified >= verification.required ? "All verified independently." : "Needs independent verification."}`;
  const ready = signoff.state === "current" && exceptions.length === 0;
  const waitingOn = signoff.state === "current" ? "Manager" : "Estimator";
  return (
    <div className="mt-4 space-y-4" data-testid="manager-decision">
      {ready ? (
        <div className="flex items-start gap-3 rounded-xl border border-green-300 bg-green-50 px-4 py-3" data-testid="decision-banner" data-ready="true">
          <span aria-hidden className="mt-0.5 text-xl text-green-700">✓</span>
          <div><h2 className="text-lg font-bold text-slate-900">Ready for decision</h2><p className="text-sm text-slate-900" role="status" aria-live="polite" data-testid="decision-status">Estimator sign-off recorded. No blocking items.</p></div>
        </div>
      ) : (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3" data-testid="decision-banner" data-ready="false">
          <h2 className="text-lg font-bold text-slate-900">With the {waitingOn}{signoff.state === "current" ? ": awaiting your decision" : ": awaiting sign-off"}</h2>
          <p className="text-sm text-slate-900" role="status" aria-live="polite" data-testid="decision-status">{statusLine}</p>
          {onOpenWork && signoff.state !== "current" && <button type="button" onClick={onOpenWork} className="mt-1 inline-flex min-h-11 items-center text-sm font-semibold text-primary underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" data-testid="decision-open-work">Open Cost &amp; Verify (read-only)</button>}
        </div>
      )}
      <p className="sr-only">Decision owner: {decider}.</p>

      {!ready && (
        <Section title={<>Blocking the decision {exceptions.length === 0 ? <span className="font-medium text-slate-700">· waiting for sign-off</span> : <span className="text-amber-900">· {exceptions.length}</span>}</>} testId="decision-open" headingLevel={3}>
          {exceptions.length > 0 && <ul className="space-y-1 text-sm text-slate-900">{exceptions.map((e) => <li key={e} className="flex flex-wrap items-baseline justify-between gap-x-3"><span className="min-w-0 break-words">{e}</span><span className="text-xs font-semibold text-slate-700">Owner: {waitingOn}</span></li>)}</ul>}
          {exceptions.length === 0 && <p className="text-sm text-slate-700">Nothing else is blocking. The Estimator has not signed off yet.</p>}
        </Section>
      )}

      <div className="grid gap-4 md:grid-cols-2" data-testid="decision-facts">
        <Section title="Quotation summary" testId="decision-totals" headingLevel={3}>
          <ValueRows rows={[
            { label: "Quote total (ex VAT)", value: totals.exVat == null ? "—" : rand(totals.exVat), strong: true },
            { label: "Customer-confirmed amount", value: <span data-testid="decision-confirmed">{confirmed ?? "none yet"}</span> },
            { label: "VAT", value: totals.vat == null ? "—" : rand(totals.vat) },
            { label: "Total inc VAT", value: totals.incVat == null ? "—" : rand(totals.incVat), strong: true },
            { label: "Estimator sign-off", value: <span data-testid="decision-signoff">{signoff.state === "current" ? "Recorded" : signoffText}</span>, tone: signoff.state === "current" ? "plain" : "warn" },
          ]} />
        </Section>
        <Section title="Approval readiness" headingLevel={3}>
          {ready && <p className="rounded-md bg-green-50 px-3 py-2 text-sm font-medium text-green-900" data-testid="decision-all-clear">✓ All approval checks are complete.</p>}
          <ValueRows rows={[
            { label: "Supplier-cost verification", value: <span data-testid="decision-verification">{verificationText}</span>, tone: verification != null && verification.verified < verification.required ? "warn" : "plain" },
            ...(margin ? [{ label: "Commercial margin", value: <span data-testid="decision-margin">{margin.value}<span className="block text-xs font-normal text-slate-700">{margin.note}</span></span> }] : []),
            ...(evidence.length > 0 ? [{ label: "Pricing evidence", value: <span data-testid="decision-evidence">{evidence.length - evidenceOpen} of {evidence.length} recorded</span>, tone: evidenceOpen > 0 ? "warn" as const : "plain" as const }] : []),
          ]} />
        </Section>
      </div>

      {afterFacts}
      {children}
    </div>
  );
}

// The Manager's supporting detail (the Rep's submission, per-line pricing evidence, the Estimator's result with exceptions and overrides) stays available, collapsed, under the decision facts.
export function SupportingDetail({ wrap, label, children }: { wrap: boolean; label: string; children: ReactNode }) {
  if (!wrap) return <>{children}</>;
  return <details className="rounded-xl border border-slate-200 bg-white px-4 py-1" data-testid="decision-supporting"><summary className="min-h-11 cursor-pointer py-2.5 text-sm font-semibold text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">{label}</summary><div className="space-y-3 pb-3">{children}</div></details>;
}
