"use client";

import { Status } from "@/components/ui/Status";
import type { ReactNode } from "react";

// THE SHARED HEADER for Phases 1, 3 and 4 (Phase 2's workspace header is the visual reference): which quotation, who for, where it is, up to three labelled figures, the one-line phase navigation
// and a single Details disclosure for everything secondary. Presentational only: every figure and handler is passed in by the page from data it already holds.
export interface HeaderFigure { label: string; labelTestId?: string; value: string; note?: string; tone?: "plain" | "warn" | "ok"; testId?: string }
export type HeaderTone = "neutral" | "warn" | "ok";

const LABEL: Record<NonNullable<HeaderFigure["tone"]>, string> = { plain: "text-slate-700", warn: "text-amber-900", ok: "text-slate-800" };

export function PhaseHeader({ name, reference, customer, rooms, basis, status, tone = "neutral", figures, phases, details, nextAction, workflow }: {
  name: string; reference: string; customer: string; rooms: number; basis: string; status: string; tone?: HeaderTone; figures: HeaderFigure[]; phases?: ReactNode; details?: ReactNode; nextAction?: ReactNode; workflow?: ReactNode;
}) {
  const facts: Array<[string, string]> = [["Customer", customer], ["Rooms", String(rooms)], ["Pricing basis", basis]];
  return (
    <header className="mt-2 rounded-xl border border-slate-200 bg-white px-4 py-3" data-testid="phase-header">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-700">{reference}</p>
          <h2 className="mt-0.5 break-words text-2xl font-bold text-slate-900" data-testid="phase-header-name">{name}</h2>
        </div>
        <p className="text-sm font-semibold text-slate-900" data-testid="phase-header-status"><Status tone={tone === "warn" ? "warning" : "neutral"}>{status}</Status></p>
      </div>
      <div className="mt-3 grid gap-x-8 gap-y-3 border-t border-slate-200 pt-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <dl className="grid min-w-0 grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm" data-testid="phase-header-sub">
          {facts.map(([k, v]) => (<div key={k} className="contents"><dt className="text-slate-700">{k}</dt><dd className="break-words font-medium text-slate-900">{v}</dd></div>))}
        </dl>
        <div className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] sm:divide-x sm:divide-slate-200 [&>div]:sm:pl-4 [&>div:first-child]:sm:pl-0">
          {figures.map((f) => (
            <div key={f.label} className="min-w-0">
              <p className={`text-sm ${LABEL[f.tone ?? "plain"]}`} data-testid={f.labelTestId}>{f.label}</p>
              <p className="whitespace-nowrap text-xl font-bold tabular-nums text-slate-900 max-sm:text-base" data-testid={f.testId}>{f.value}</p>
              {f.note && <p className="text-xs text-slate-700">{f.note}</p>}
            </div>
          ))}
        </div>
      </div>
      {workflow}
      {nextAction && <p className="mt-3 border-t border-slate-200 pt-2 text-sm text-slate-700" data-testid="next-action">{nextAction}</p>}
      {(phases || details) && (
        <div className="mt-3 border-t border-slate-200 pt-3">
          <details className="open:w-full" data-testid="phase-header-details"><summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold text-primary underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">Details and history</summary>
            <div className="mt-2 flex flex-col gap-3 text-sm">
              {phases && <section aria-label="Quotation lifecycle" data-testid="lifecycle"><h3 className="mb-2 text-sm font-bold text-slate-900">Quotation lifecycle</h3>{phases}</section>}
              {details}
            </div>
          </details>
        </div>
      )}
    </header>
  );
}

// THE NEXT ACTION, shown INSIDE the section of the role whose turn it is, right beside the control that does it (never as a separate banner, never for a role that is only looking: the phase rail's status
// text says whose turn it is). Presentation only: the text is whatever the page already derived.
export function InlineNext({ headline, detail }: { headline: string; detail: string | null }) {
  return (
    <div className="mt-3 rounded-lg border-l-4 border-primary bg-primary-subtle px-3 py-2" role="status" data-testid="next-action">
      <p className="text-sm font-semibold text-slate-900" data-testid="next-action-headline">{headline}</p>
      {detail && <p className="text-sm text-slate-800">{detail}</p>}
    </div>
  );
}
