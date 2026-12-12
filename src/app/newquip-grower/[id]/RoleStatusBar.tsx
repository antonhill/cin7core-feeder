"use client";

import type { RoleWorkflow } from "@/newquip/quote/role-workflow";

// THE ONE CLEAR ANSWER under the shared quotation header, on every screen and for every role, in this order: (1) the stage and status, (2) who acts next, (3) what the signed-in person can do now, or why they are
// waiting. Rows 1 and 2 come from the stored workflow state and are identical for every login; only row 3 follows the viewer. The full six-stage lifecycle stays under Details and history. Presentation only.
export function RoleStatusBar({ w, jump, asNextAction = false }: { w: RoleWorkflow; jump?: { id: string; label: string } | null; /** The Estimator workspace: the third row IS the page's one next-action statement (announced politely, found by its test id). */ asNextAction?: boolean }) {
  const rows: Array<[string, string, string]> = [["Stage and status", w.where, "role-where"], ["Who acts next", w.ownerLine.replace(/^Next: /, ""), "role-owner"], [w.mine ? "Your action" : "What you can do", w.youCan, "role-youcan"]];
  return (
    <section className={`mt-3 rounded-lg border-l-4 px-4 py-3 text-sm ${w.mine ? "border-primary bg-primary-subtle" : "border-slate-300 bg-white"} border border-slate-200`} data-testid="role-status" data-mine={w.mine ? "true" : "false"} aria-label="Quotation status for you">
      <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[9rem_minmax(0,1fr)]">
        {rows.map(([k, v, t]) => (<div key={t} className="contents"><dt className="text-slate-700">{k}</dt><dd className={`min-w-0 break-words text-slate-900 ${t === "role-where" ? "text-base font-bold" : t === "role-youcan" ? "font-semibold" : ""}`} data-testid={t}>{asNextAction && t === "role-youcan" ? <span role="status" data-testid="next-action"><span data-testid="next-action-headline">{v}</span></span> : v}</dd></div>))}
        {jump && <div className="contents"><dt className="sr-only">Go to</dt><dd className="sm:col-start-2"><a href={`#${jump.id}`} data-testid="role-jump" className="inline-flex min-h-11 items-center font-semibold text-blue-800 underline" onClick={(e) => { const t = document.getElementById(jump.id); if (t) { e.preventDefault(); t.scrollIntoView({ block: "start" }); t.focus({ preventScroll: true }); } }}>{jump.label}</a></dd></div>}
      </dl>
    </section>
  );
}
