"use client";

import type { RoleWorkflow } from "@/newquip/quote/role-workflow";

// WHERE THE QUOTE IS, WHO NEEDS TO ACT, WHAT YOU CAN DO NOW: three labelled rows in the header, the same for every role except the last, which is the signed-in person's own. It replaces the four-phase rail
// as the primary navigation; the full lifecycle is under Details and history. Presentation only.
export function RoleStatusBar({ w, jump }: { w: RoleWorkflow; jump?: { id: string; label: string } | null }) {
  const rows: Array<[string, string, string]> = [["Where it is", w.where, "role-where"], ["Who acts next", w.ownerLine, "role-owner"], [w.mine ? "Your action" : "What you can do", w.youCan, "role-youcan"]];
  return (
    <dl className={`mt-3 grid gap-x-6 gap-y-1 rounded-lg border-l-4 px-3 py-2 text-sm sm:grid-cols-[8rem_minmax(0,1fr)] ${w.mine ? "border-primary bg-primary-subtle" : "border-slate-300 bg-slate-50"}`} data-testid="role-status" data-mine={w.mine ? "true" : "false"} aria-label="Quotation status for you">
      {rows.map(([k, v, t]) => (<div key={t} className="contents"><dt className="text-slate-700">{k}</dt><dd className={`min-w-0 break-words ${t === "role-where" ? "font-semibold" : ""} text-slate-900`} data-testid={t}>{v}</dd></div>))}
      {jump && <div className="contents"><dt className="sr-only">Go to</dt><dd className="sm:col-start-2"><a href={`#${jump.id}`} data-testid="role-jump" className="inline-flex min-h-11 items-center font-semibold text-blue-800 underline" onClick={(e) => { const t = document.getElementById(jump.id); if (t) { e.preventDefault(); t.scrollIntoView({ block: "start" }); t.focus({ preventScroll: true }); } }}>{jump.label}</a></dd></div>}
    </dl>
  );
}
