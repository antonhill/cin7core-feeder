"use client";

import type { ReactNode } from "react";

// THE CONNECTED STEP RAIL: one horizontal bar of arrow-joined segments, shared by every role's quotation screen. Presentation only: the caller owns what each segment means and what selecting it does.
// Two different facts are shown and never mixed up: the segment being VIEWED (filled NewQuip navy, aria-current="step") and the segment AWAITING ACTION (an amber underline plus its status text in amber,
// whichever segment is viewed). From 640px the segments are joined arrows; below that they are equal tabs where only the viewed one shows its label, so the current step stays visible and every step stays reachable.
export type RailSegmentState = "complete" | "default" | "disabled";
export interface RailSegment { id: string; number: number | string; label: string; status?: string; awaiting?: boolean; viewing: boolean; state?: RailSegmentState; onSelect: () => void; data?: Record<string, string | number> }

const ARROW = "sm:[clip-path:polygon(0_0,calc(100%-14px)_0,100%_50%,calc(100%-14px)_100%,0_100%,14px_50%)] sm:first:[clip-path:polygon(0_0,calc(100%-14px)_0,100%_50%,calc(100%-14px)_100%,0_100%)] sm:last:[clip-path:polygon(0_0,100%_0,100%_100%,0_100%,14px_50%)] sm:first:last:[clip-path:none]";

export function ConnectedRail({ ariaLabel, segments, testId, extra }: { ariaLabel: string; segments: RailSegment[]; testId?: string; extra?: ReactNode }) {
  const at = Math.max(0, segments.findIndex((s) => s.viewing));
  return (
    <nav aria-label={ariaLabel} data-testid={testId} className="min-w-0">
      <p className="mb-1.5 text-xs font-semibold text-slate-700 sm:hidden" aria-hidden data-testid="rail-phone-summary">Step {at + 1} of {segments.length} · {segments[at]?.label}{segments[at]?.status ? <span className="font-normal"> · {segments[at].status}</span> : null}</p>
      <ol className="flex min-w-0 gap-1 sm:gap-0">
        {segments.map((s, i) => {
          const tone = s.viewing ? "bg-primary text-white" : s.state === "complete" ? "bg-slate-100 text-slate-900 hover:bg-slate-200" : "bg-slate-100 text-slate-800 hover:bg-slate-200";
          return (
            <li key={s.id} className={`min-w-0 max-sm:flex-1 sm:flex-1 ${i > 0 ? "sm:-ml-2" : ""}`}>
              <button
                type="button"
                aria-current={s.viewing ? "step" : undefined}
                onClick={() => { if (!s.viewing) s.onSelect(); }}
                {...Object.fromEntries(Object.entries(s.data ?? {}).map(([k, v]) => [`data-${k}`, v]))}
                className={`relative flex min-h-11 w-full flex-col items-start justify-center px-3 py-1.5 text-left text-sm focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-primary max-sm:items-center max-sm:px-1 ${tone} ${ARROW} ${i > 0 ? "sm:pl-5" : ""}`}
              >
                <span className="flex min-w-0 items-baseline gap-1.5 font-semibold">
                  <span className={`text-xs ${s.viewing ? "text-white/85" : "text-slate-600"}`}>{s.number}</span>
                  <span className="truncate max-sm:sr-only">{s.label}</span>
                </span>
                {s.status && <span className={`truncate text-xs max-sm:sr-only ${s.awaiting ? (s.viewing ? "font-semibold text-amber-200" : "font-semibold text-amber-900") : s.viewing ? "text-white/85" : "text-slate-700"}`}>{s.status}</span>}
                {s.awaiting && <span aria-hidden className={`absolute inset-x-0 bottom-0 h-1 ${s.viewing ? "bg-amber-300" : "bg-amber-600"}`} />}
              </button>
            </li>
          );
        })}
      </ol>
      {extra}
    </nav>
  );
}
