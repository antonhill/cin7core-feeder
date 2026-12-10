"use client";

import { Section, ValueRows } from "@/components/ui/Section";
import type { ReactNode } from "react";
import { rand } from "./phase-ux-format";

// PHASE 3 · THE MANAGER'S DECISION on ONE screen. It replaces the stack that used to precede the approval controls (owner strip, readiness alert, Rep summary, evidence table, Estimator result block) with five
// short facts and the list of what is still open. Presentational: every value is passed in from data the page already holds, the approval controls and their gates are the existing ones (passed as children), and
// the margin is only passed to roles that may see it.
export interface DecisionEvidence { label: string; recorded: boolean }

export function ManagerDecision({ decider, statusLine, totals, verification, margin, signoff, evidence, exceptions, afterFacts, children }: {
  decider: string; statusLine: string;
  totals: { exVat: number | null; vat: number | null; incVat: number | null };
  verification: { required: number; verified: number } | null;
  margin: { value: string; note: string } | null;
  signoff: { by: string | null; at: string | null; state: "current" | "stale" | "none" };
  evidence: DecisionEvidence[]; exceptions: string[]; afterFacts?: ReactNode; children?: ReactNode;
}) {
  const evidenceOpen = evidence.filter((e) => !e.recorded).length;
  const signoffText = signoff.state === "current" ? `Signed off by ${signoff.by ?? "Estimator"}${signoff.at ? `, ${signoff.at}` : ""}` : signoff.state === "stale" ? "Out of date: the quotation changed after sign-off." : "Not signed off yet.";
  const verificationText = verification == null ? "Not applicable to this quotation" : `${verification.verified} of ${verification.required} verified. ${verification.verified >= verification.required ? "All verified independently." : "Needs independent verification."}`;
  return (
    <div className="mt-4 space-y-4" data-testid="manager-decision">
      <Section title="Commercial approval" id="decision-status-section">
        <p className="text-base font-semibold text-slate-900" role="status" aria-live="polite" data-testid="decision-status">{statusLine}</p>
        <p className="sr-only">Decision owner: {decider}.</p>
      </Section>

      <Section title={<>Outstanding {exceptions.length === 0 ? <span className="font-medium text-slate-700">· nothing open</span> : <span className="text-amber-900">· {exceptions.length}</span>}</>} testId="decision-open" headingLevel={3}>
        {exceptions.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm text-slate-900">{exceptions.map((e) => <li key={e}>{e}</li>)}</ul>}
        {evidence.length > 0 && <p className={`text-sm text-slate-700 ${exceptions.length > 0 ? "mt-2" : ""}`} data-testid="decision-evidence">Pricing evidence: {evidence.length - evidenceOpen} of {evidence.length} recorded.</p>}
        {exceptions.length === 0 && evidence.length === 0 && <p className="text-sm text-slate-700">Nothing is blocking the decision.</p>}
      </Section>

      <div className="grid gap-4 md:grid-cols-2" data-testid="decision-facts">
        <Section title="Selling total" testId="decision-totals" headingLevel={3}>
          <ValueRows rows={[
            { label: "Total ex VAT", value: totals.exVat == null ? "—" : rand(totals.exVat), strong: true },
            { label: "VAT", value: totals.vat == null ? "—" : rand(totals.vat) },
            { label: "Total inc VAT", value: totals.incVat == null ? "—" : rand(totals.incVat), strong: true },
          ]} />
        </Section>
        <Section title="Approval readiness" headingLevel={3}>
          <ValueRows rows={[
            { label: "Supplier-cost verification", value: <span data-testid="decision-verification">{verificationText}</span>, tone: verification != null && verification.verified < verification.required ? "warn" : "plain" },
            ...(margin ? [{ label: "Commercial margin", value: <span data-testid="decision-margin">{margin.value}<span className="block text-xs font-normal text-slate-700">{margin.note}</span></span> }] : []),
            { label: "Estimator sign-off", value: <span data-testid="decision-signoff">{signoffText}</span>, tone: signoff.state === "current" ? "plain" : "warn" },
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
