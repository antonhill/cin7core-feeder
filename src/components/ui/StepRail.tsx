"use client";

import { useEffect, useRef, useState } from "react";
import { STEP_STATUS_LABEL, completeCount, groupCounts, stepBlockedId, stepHeadingId, type RailGroup, type RailGroupTone, type RailStep, type StepStatus } from "./step-rail-model";

// The step rail: an ordered list with one button per step (a number, or a check once the step is complete from DATA), its label and its status as TEXT. Presentation only.
// From 701px the cards sit in a grid of equal columns that wraps to more rows instead of scrolling or clipping; at 700px and below it collapses to a disclosure "Step n of N · name · k complete" that lists the steps.
// Cards in a row are EQUAL height (the row grows to the tallest card; no text is ever clamped): icon top-left at a fixed size, the title at the same top offset, the note
// under it and the status pinned to the bottom of the card. With `groups` each group is a labelled block with its own count and status line.

const TEXT_TONE: Record<StepStatus, string> = { complete: "text-slate-800", attention: "text-amber-900", incomplete: "text-slate-700", review: "text-slate-800", unavailable: "text-slate-600" };
const BADGE_TONE: Record<StepStatus, string> = {
  complete: "border-primary bg-primary text-white", attention: "border-amber-600 bg-amber-50 text-amber-900", incomplete: "border-slate-400 bg-white text-slate-700", review: "border-primary bg-primary-subtle text-primary", unavailable: "border-slate-300 bg-slate-50 text-slate-600",
};
const GROUP_TONE: Record<RailGroupTone, string> = { complete: "text-slate-800", attention: "bg-amber-50 text-amber-900", incomplete: "text-slate-700", neutral: "text-slate-700" };

function Card({ railId, step, number, current, onPick, tall, dense = false, oneLine = false }: { /** One-line notes (ellipsis; the full text is the tooltip and stays in the DOM). */ oneLine?: boolean; railId: string; step: RailStep; number: number; current: boolean; onPick: () => void; tall: boolean; /** Compact card: tighter padding, the status sits beside the title, no pinned bottom row. Same fields, same a11y. */ dense?: boolean }) {
  // Cards may shrink (min-w-0) so nothing clips: the rail is a wrapping grid of equal columns from 701px (equal height within a row); `tall` = a card inside a group, a flex item from 901px.
  // A LOCKED step (wizard contract) stays focusable (aria-disabled, not `disabled`) so a screen reader reaches it and hears why; it is not selectable and shows its reasons as visible text.
  const locked = step.locked === true;
  const reasons = locked ? (step.blockedBy ?? []) : [];
  const blockedId = stepBlockedId(railId, step.id);
  return (
    <li className={`flex ${tall ? "min-w-0 min-[901px]:flex-1" : "min-w-0"}`}>
      <button type="button" onClick={locked ? undefined : onPick} aria-current={current ? "step" : undefined} data-step={step.id} aria-disabled={locked || undefined} data-locked={locked || undefined} aria-describedby={locked && reasons.length > 0 ? blockedId : undefined}
        className={`flex min-h-11 w-full items-start rounded-lg border text-left transition-colors ${dense ? "gap-2 p-2" : "gap-3 p-3"} ${tall ? "min-[701px]:min-h-28" : ""} ${current ? "border-primary bg-primary-subtle ring-2 ring-primary" : locked ? "cursor-not-allowed border-slate-200 bg-slate-50" : "border-slate-200 bg-white hover:bg-slate-50"}`}>
        <span aria-hidden className={`flex size-7 shrink-0 items-center justify-center rounded-full border text-sm font-bold ${locked ? BADGE_TONE.unavailable : BADGE_TONE[step.status]}`}>{number}</span>
        <span className="flex min-h-full min-w-0 flex-1 flex-col self-stretch">
          <span className={`${dense ? "" : "pt-1"} text-sm font-semibold leading-5 ${locked ? "text-slate-700" : "text-slate-900"}`}>{step.label}</span>
          {step.note && !locked && <span className={`mt-0.5 text-xs text-slate-700 ${oneLine ? "truncate" : ""}`} title={oneLine ? step.note : undefined}>{step.note}</span>}
          {locked && reasons.length > 0 && <span id={blockedId} className="mt-0.5 text-xs text-slate-800" data-testid={`step-blocked-${step.id}`}>{reasons.join(" ")}</span>}
          <span className={`${dense ? "order-2" : "mt-auto pt-1"} text-xs font-semibold ${locked ? "text-slate-700" : TEXT_TONE[step.status]}`} data-testid={`step-status-${step.id}`}>{locked ? "Locked" : step.statusLabel ?? (step.optional && step.status === "incomplete" ? "Optional" : STEP_STATUS_LABEL[step.status])}</span>
        </span>
      </button>
    </li>
  );
}

const CHECK = <svg aria-hidden viewBox="0 0 20 20" className="size-5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M4.5 10.5l3.5 3.5 7.5-8" /></svg>;

// NESTED variant: a lighter stepper that lives INSIDE a card (the card's own heading is rendered here: its title and "Step n of N"). A row of numbered circles (a check once complete from DATA, a filled ring for the
// current step) joined by a thin line, the step label under each circle (the current label bold with a navy underline). Same steps, same data-step / aria-current / aria-disabled contract and the same
// status, note and locked-reason text (visually hidden where the circle already says it). At phone widths only the current label is shown, as one line; every circle stays a 44px button.
function NestedRail({ id, steps, currentId, onSelect, ariaLabel, actions, moreActions, title }: { id: string; steps: RailStep[]; currentId: string; onSelect: (stepId: string) => void; ariaLabel: string; actions?: React.ReactNode; moreActions?: React.ReactNode; title?: string }) {
  const at = Math.max(0, steps.findIndex((s) => s.id === currentId));
  const cur = steps[at];
  const prevDone = (i: number) => i > 0 && (steps[i - 1].status === "complete" || steps[i - 1].counted === true);
  return (
    <nav aria-label={ariaLabel} className="min-w-0" data-testid="step-rail" data-variant="nested">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        {title && <h2 className="text-lg font-semibold text-slate-900">{title}</h2>}
        <p className="text-sm font-semibold text-slate-700" data-testid="step-rail-position">Step {at + 1} of {steps.length}</p>
      </div>
      <ol id={`${id}-list`} className="mt-3 flex min-w-0 items-start">
        {steps.map((s, i) => {
          const current = s.id === currentId;
          const locked = s.locked === true;
          const reasons = locked ? (s.blockedBy ?? []) : [];
          const blockedId = stepBlockedId(id, s.id);
          const done = s.status === "complete" || s.counted === true;
          const tone = current ? "border-primary bg-primary text-white ring-4 ring-primary/25" : locked ? "border-slate-300 bg-slate-100 text-slate-600" : done ? "border-primary bg-primary text-white" : s.status === "attention" ? "border-amber-600 bg-amber-50 text-amber-900" : "border-slate-400 bg-white text-slate-800 hover:bg-slate-50";
          return (
            <li key={s.id} className="relative flex min-w-0 flex-1 flex-col items-center">
              {i > 0 && <span aria-hidden className={`absolute right-1/2 top-[21px] h-0.5 w-full ${prevDone(i) ? "bg-primary" : "bg-slate-300"}`} />}
              <button type="button" onClick={locked ? undefined : () => { onSelect(s.id); }} aria-current={current ? "step" : undefined} data-step={s.id} aria-disabled={locked || undefined} data-locked={locked || undefined} aria-describedby={locked && reasons.length > 0 ? blockedId : undefined}
                title={s.label}
                className={`relative z-10 flex size-11 shrink-0 items-center justify-center rounded-full border-2 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${locked ? "cursor-not-allowed" : ""} ${tone}`}>
                {s.status === "complete" && !current ? CHECK : <span aria-hidden>{i + 1}</span>}<span className="sr-only">{s.label}, {locked ? "Locked" : s.statusLabel ?? (s.optional && s.status === "incomplete" ? "Optional" : STEP_STATUS_LABEL[s.status])}</span>
              </button>
              <span className={`mt-1.5 px-0.5 text-center text-xs leading-4 sm:text-sm sm:leading-5 ${current ? "border-b-2 border-primary font-bold text-slate-900" : "text-slate-700 max-sm:sr-only"}`} aria-hidden>{s.label}</span>
              <span className="sr-only" aria-hidden data-testid={`step-status-${s.id}`}>{locked ? "Locked" : s.statusLabel ?? (s.optional && s.status === "incomplete" ? "Optional" : STEP_STATUS_LABEL[s.status])}</span>
              {s.note && !locked && !current && <span className="sr-only">{s.note}</span>}
              {locked && reasons.length > 0 && <span id={blockedId} className="sr-only" data-testid={`step-blocked-${s.id}`}>{reasons.join(" ")}</span>}
            </li>
          );
        })}
      </ol>
      <p className="mt-2 text-center text-sm font-bold text-slate-900 sm:hidden" aria-hidden><span className="border-b-2 border-primary">{cur?.label}</span></p>
      {cur?.note && !cur.locked && <p className="mt-1 text-center text-xs text-slate-700">{cur.note}</p>}
      {(moreActions || actions) && (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-200 pt-2">
          {moreActions && <div className="flex flex-wrap items-center gap-x-4 gap-y-1" data-testid="step-rail-more">{moreActions}</div>}
          {actions}
        </div>
      )}
    </nav>
  );
}

export function StepRail({ id, steps, currentId, onSelect, ariaLabel, actions, groups, dense = false, oneLineNotes = false, moreActions, variant = "default", title }: {
  /** "nested": the lighter in-card stepper (numbered circles joined by a line) with the card heading and "Step n of N". Default: the card rail. */ variant?: "default" | "nested";
  /** Heading of the card (nested variant only). */ title?: string;
  /** Notes on one line each (Stage 2): the rail must not push the first control below the fold. */ oneLineNotes?: boolean;
  /** Secondary toolbar items (e.g. "Show all steps"): inline beside `actions` from 701px, but tucked inside the collapsed list on a phone. */ moreActions?: React.ReactNode;
  /** Compact cards (Stage 1): used where the rail must not push the first field below the fold. */ dense?: boolean;
  id: string; steps: RailStep[]; currentId: string; onSelect: (stepId: string) => void; ariaLabel: string; actions?: React.ReactNode;
  /** Optional: render the steps as labelled blocks (a step's `group` names its block). Without it the rail is one list, exactly as before. */
  groups?: RailGroup[];
}) {
  const [open, setOpen] = useState(false);
  if (variant === "nested") return <NestedRail id={id} steps={steps} currentId={currentId} onSelect={onSelect} ariaLabel={ariaLabel} actions={actions} moreActions={moreActions} title={title} />;
  const at = Math.max(0, steps.findIndex((s) => s.id === currentId));
  const cur = steps[at];
  const done = completeCount(steps);
  const attention = steps.filter((s) => s.status === "attention").length;
  const counts = groups ? groupCounts(steps, groups) : null;
  // Dense (Stage 1): the phone header is just "Step n of N · name" (the count of completed steps is in the list).
  const summary = dense && !counts ? `Step ${at + 1} of ${steps.length} · ${cur?.label ?? ""}` : counts
    ? `Step ${at + 1} of ${steps.length} · ${cur?.label ?? ""} · ${counts.map((c) => `${c.label} ${c.done} of ${c.total} complete`).join(" · ")}${attention > 0 ? ` · ${attention} need attention` : ""}`
    : `Step ${at + 1} of ${steps.length} · ${cur?.label ?? ""} · ${done} complete${attention > 0 ? ` · ${attention} need attention` : ""}`;
  const pick = (stepId: string) => () => { onSelect(stepId); setOpen(false); };
  // Inside a group: one column below 701px, a wrapping grid of equal-height rows at 701-900px (groups stack full width), one equal-height row of shrinkable cards from 901px.
  const groupListCls = "flex flex-col gap-2 min-[701px]:grid min-[701px]:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] min-[901px]:flex min-[901px]:flex-row";
  const numberOf = (s: RailStep) => steps.indexOf(s) + 1;
  const ungrouped = groups ? steps.filter((s) => !groups.some((g) => g.id === s.group)) : [];
  // From 901px the groups are columns of ONE grid with two shared rows (header, cards) via subgrid, so headers align and every card is the same height across groups; from 701 to 900px the groups stack full width. `hidden` applies only below 701px (max-[700px]), so it can never beat a layout class above it.
  return (
    <nav aria-label={ariaLabel} className="mt-4" data-testid="step-rail">
      <button type="button" aria-expanded={open} aria-controls={`${id}-list`} onClick={() => setOpen((o) => !o)} data-testid="step-rail-toggle"
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-sm font-semibold text-slate-900 min-[701px]:hidden">
        <span>{summary}</span><span aria-hidden>{open ? "▲" : "▼"}</span>
      </button>
      {!groups ? (
        <ol id={`${id}-list`} className={`${open ? "" : "max-[700px]:hidden"} mt-2 flex flex-col gap-2 min-[701px]:mt-0 min-[701px]:grid min-[701px]:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]`}>
          {steps.map((s, i) => <Card key={s.id} railId={id} step={s} number={i + 1} current={s.id === currentId} onPick={pick(s.id)} tall={false} dense={dense} oneLine={oneLineNotes} />)}
        </ol>
      ) : (
        <div id={`${id}-list`} style={{ gridTemplateColumns: [...groups.map((g) => `minmax(0,${Math.max(steps.filter((s) => s.group === g.id).length, 1)}fr)`), ...(ungrouped.length ? [`minmax(0,${ungrouped.length}fr)`] : [])].join(" ") }}
          className={`${open ? "" : "max-[700px]:hidden"} mt-2 flex flex-col gap-3 min-[701px]:mt-0 min-[901px]:grid min-[901px]:grid-rows-[auto_1fr] min-[901px]:gap-x-3 min-[901px]:gap-y-2`}>
          {groups.map((g, gi) => {
            const own = steps.filter((s) => s.group === g.id);
            const c = counts![gi];
            const tone = g.tone ?? "neutral";
            return (
              <div key={g.id} role="group" aria-labelledby={`${id}-${g.id}-label`} data-testid={`step-group-${g.id}`} className="flex min-w-0 flex-col gap-3 rounded-xl border border-slate-300 bg-slate-50/60 p-3 min-[901px]:row-span-2 min-[901px]:grid min-[901px]:grid-rows-subgrid min-[901px]:gap-y-2">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span id={`${id}-${g.id}-label`} className="text-xs font-bold uppercase tracking-wide text-slate-800">{g.label}</span>
                  {g.owner && <span className="rounded-md border border-slate-300 bg-white px-1.5 py-0.5 text-xs font-semibold text-slate-700" data-testid={`step-group-owner-${g.id}`}>{g.owner}</span>}
                  <span className="text-xs font-semibold text-slate-700" data-testid={`step-group-count-${g.id}`}>{c.done} of {c.total} complete</span>
                  {g.statusText && <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold ${GROUP_TONE[tone]}`} data-tone={tone} data-testid={`step-group-status-${g.id}`}>{g.statusText}</span>}
                </div>
                <ol aria-labelledby={`${id}-${g.id}-label`} className={groupListCls}>
                  {own.map((s) => <Card key={s.id} railId={id} step={s} number={numberOf(s)} current={s.id === currentId} onPick={pick(s.id)} tall />)}
                </ol>
              </div>
            );
          })}
          {ungrouped.length > 0 && <ol className={`${groupListCls} min-[901px]:row-span-2`}>{ungrouped.map((s) => <Card key={s.id} railId={id} step={s} number={numberOf(s)} current={s.id === currentId} onPick={pick(s.id)} tall />)}</ol>}
        </div>
      )}
      {/* No live region: the current step is announced by aria-current and by the focus move to its heading. */}
      {moreActions ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          <div className={`${open ? "flex" : "max-[700px]:hidden min-[701px]:flex"} flex-wrap items-center gap-x-4 gap-y-1`} data-testid="step-rail-more">{moreActions}</div>
          {actions}
        </div>
      ) : actions}
    </nav>
  );
}

/**
 * One step's content. A step that is not shown stays MOUNTED (so its requests and state are untouched) but is `hidden` and `inert`; with "show all" every step is shown.
 * When this step becomes the current one its heading takes focus.
 */
export function StepPanel({ railId, stepId, number, title, current, showAll, locked, className = "", headingClassName = "col-span-full", children }: {
  railId: string; stepId: string; number: number; title: string; current: boolean; showAll: boolean; /** Wizard contract: the step is locked. Its content stays mounted but hidden and inert, and (in show-all) only the heading and the reasons are shown. */ locked?: string[]; className?: string; /** Layout classes of the heading (default: a full-width row of a grid parent). */ headingClassName?: string; children: React.ReactNode;
}) {
  const isLocked = locked !== undefined;
  const sectionHidden = isLocked ? !showAll : !current && !showAll;
  const heading = useRef<HTMLHeadingElement>(null);
  const was = useRef(current);
  useEffect(() => {
    if (current && !was.current) heading.current?.focus({ preventScroll: true });
    was.current = current;
  }, [current]);
  return (
    <section hidden={sectionHidden} inert={sectionHidden} aria-labelledby={stepHeadingId(railId, stepId)} data-step-panel={stepId} data-step-locked={isLocked || undefined} className={isLocked ? "col-span-full" : className}>
      <h2 id={stepHeadingId(railId, stepId)} ref={heading} tabIndex={-1} className={`${headingClassName} text-lg font-semibold text-slate-900 outline-none focus-visible:ring-2 focus-visible:ring-primary`}>Step {number} · {title}</h2>
      {isLocked && <p className="mt-1 text-sm text-slate-800" data-testid={`panel-blocked-${stepId}`}><strong>Locked.</strong> {locked.join(" ")}</p>}
      {isLocked ? <div hidden inert>{children}</div> : children}
    </section>
  );
}
