"use client";

import { Status } from "@/components/ui/Status";
import type { ReactNode } from "react";

// THE SHARED HEADER for Phases 1, 3 and 4 (Phase 2's workspace header is the visual reference): which quotation, who for, where it is, up to three labelled figures, the one-line phase navigation
// and a single Details disclosure for everything secondary. Presentational only: every figure and handler is passed in by the page from data it already holds.
export interface HeaderFigure { label: string; labelTestId?: string; value: string; note?: string; tone?: "plain" | "warn" | "ok"; testId?: string }
export type HeaderTone = "neutral" | "warn" | "ok";

const LABEL: Record<NonNullable<HeaderFigure["tone"]>, string> = { plain: "text-slate-700", warn: "text-amber-900", ok: "text-slate-800" };

/** THE ONE QUOTATION HEADER, shared by every role and phase (and by the Estimator workspace): quotation reference · site, customer, status pill, and the single "Details and history" button in the same top-right place. Phase summaries and controls sit BELOW it; the full lifecycle sits inside the button's panel. */
export interface QuoteHeaderIds { root: string; ref: string; name: string; customer: string; status: string; details: string }
export function QuoteHeader({ reference, name, customer, status, tone = "neutral", ids, strip, children }: { reference: string; name: string; customer: string; status: string; tone?: HeaderTone; ids: QuoteHeaderIds; /** The status strip: stage and status, who acts next, what you can do. Shown directly under the header, never inside Details and history. */ strip?: ReactNode; children?: ReactNode }) {
  return (
    <>
    <header className="relative mt-2 border-b border-slate-300 pb-3 max-sm:pt-14" data-testid={ids.root}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 sm:pr-48">
        <div className="min-w-0">
          <h2 className="break-words text-2xl font-bold text-slate-900"><span data-testid={ids.ref}>{reference}</span> · <span data-testid={ids.name}>{name}</span></h2>
          <p className="text-sm text-slate-700" data-testid={ids.customer}>{customer}</p>
        </div>
        <p className="text-sm font-semibold text-slate-900 sm:mr-2" data-testid={ids.status}><Status tone={tone === "warn" ? "warning" : "neutral"}>{status}</Status></p>
      </div>
      <details data-testid={ids.details}>
        <summary className="inline-flex min-h-11 cursor-pointer items-center rounded-lg border-[1.5px] border-slate-700 bg-white px-4 text-sm font-semibold text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary absolute right-0 top-0">Details and history</summary>
        <div className="mt-3 flex flex-col gap-3 border-t border-slate-200 pt-3 text-sm">{children}</div>
      </details>
    </header>
    {strip}
    </>
  );
}

export function PhaseHeader({ name, reference, customer, rooms, basis, status, tone = "neutral", figures, phases, details, nextAction, strip }: {
  name: string; reference: string; customer: string; rooms: number; basis: string; status: string; tone?: HeaderTone; figures: HeaderFigure[]; phases?: ReactNode; details?: ReactNode; nextAction?: ReactNode; strip?: ReactNode;
}) {
  const facts: Array<[string, string]> = [["Customer", customer], ["Rooms", String(rooms)], ["Pricing basis", basis]];
  return (
    <QuoteHeader reference={reference} name={name} customer={customer} status={status} tone={tone} strip={strip} ids={{ root: "phase-header", ref: "phase-header-ref", name: "phase-header-name", customer: "phase-header-customer", status: "phase-header-status", details: "phase-header-details" }}>
      <dl className="grid min-w-0 grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-1" data-testid="phase-header-sub">
        {facts.map(([k, v]) => (<div key={k} className="contents"><dt className="text-slate-700">{k}</dt><dd className="break-words font-medium text-slate-900">{v}</dd></div>))}
      </dl>
      <div className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]">
        {figures.map((f) => (
          <div key={f.label} className="min-w-0">
            <p className={`text-sm ${LABEL[f.tone ?? "plain"]}`} data-testid={f.labelTestId}>{f.label}</p>
            <p className="whitespace-nowrap text-xl font-bold tabular-nums text-slate-900 max-sm:text-base" data-testid={f.testId}>{f.value}</p>
            {f.note && <p className="text-xs text-slate-700">{f.note}</p>}
          </div>
        ))}
      </div>
      {nextAction && <p className="text-sm text-slate-700" data-testid="next-action">{nextAction}</p>}
      {phases && <section aria-label="Quotation lifecycle" data-testid="lifecycle"><h3 className="mb-2 text-sm font-bold text-slate-900">Quotation lifecycle</h3>{phases}</section>}
      {details}
    </QuoteHeader>
  );
}

// THE NEXT ACTION, shown INSIDE the section of the role whose turn it is, right beside the control that does it (never as a separate banner, never for a role that is only looking: the phase rail's status
// text says whose turn it is). Presentation only: the text is whatever the page already derived.
export function InlineNext({ headline, detail, variant }: { headline: string; detail: string | null; /** "task": the page's one next-task heading (the Estimator's Cost & Verify). */ variant?: "task" }) {
  if (variant === "task") {
    return (
      <div role="status" data-testid="next-action" className="mt-1">
        <h2 className="text-3xl font-bold text-slate-900 max-sm:text-2xl" data-testid="next-action-headline">{headline}</h2>
        {detail && <p className="mt-1 text-sm text-slate-700">{detail}</p>}
      </div>
    );
  }
  return (
    <div className="mt-3 rounded-lg border-l-4 border-primary bg-primary-subtle px-3 py-2" role="status" data-testid="next-action">
      <p className="text-sm font-semibold text-slate-900" data-testid="next-action-headline">{headline}</p>
      {detail && <p className="text-sm text-slate-800">{detail}</p>}
    </div>
  );
}
