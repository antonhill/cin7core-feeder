import type { ReactNode } from "react";

// THE SHARED QUOTATION SECTION: one card with a tinted title bar and a body, the same on every role's screen so a section that serves the same purpose looks the same (Rep, Estimator, Manager).
// Presentation only. `actions` sit on the right of the title bar. Use `ValueRows` for aligned label/value pairs and the shared table classes (`NQ_TABLE`) for compact tables.
export function Section({ title, actions, children, id, testId, className = "", bodyClassName = "p-4", headingLevel = 2 }: { title: ReactNode; actions?: ReactNode; children: ReactNode; id?: string; testId?: string; className?: string; bodyClassName?: string; headingLevel?: 2 | 3 }) {
  const H = headingLevel === 2 ? "h2" : "h3";
  return (
    <section id={id} data-testid={testId} data-nq-section className={`min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white ${className}`}>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-slate-200 bg-slate-50 px-4 py-2">
        <H className="text-base font-bold text-slate-900">{title}</H>
        {actions ? <div className="flex flex-wrap items-center gap-2 text-sm">{actions}</div> : null}
      </header>
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

/** Aligned label/value rows: labels on the left, values right-aligned in tabular figures, a light rule between rows. Empty rows are omitted. Use for any money or count summary. */
export function ValueRows({ rows, className = "", testId }: { rows: ReadonlyArray<{ label: ReactNode; value: ReactNode; strong?: boolean; tone?: "plain" | "warn"; testId?: string }>; className?: string; testId?: string }) {
  return (
    <dl className={`text-sm ${className}`} data-testid={testId}>
      {rows.filter((r) => r.value != null && r.value !== "").map((r, i) => (
        <div key={i} className="flex items-baseline justify-between gap-4 border-b border-slate-200 py-2 last:border-b-0" data-testid={r.testId}>
          <dt className="text-slate-700">{r.label}</dt>
          <dd className={`text-right tabular-nums ${r.strong ? "font-bold text-slate-900" : "font-medium text-slate-900"} ${r.tone === "warn" ? "text-amber-900" : ""}`}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Class names for the shared compact table (header row tint, light dividers, right-aligned numbers via `nq-num`). */
export const NQ_TABLE = { wrap: "overflow-x-auto", table: "w-full text-sm", head: "bg-slate-100 text-left text-xs font-semibold text-slate-800", th: "px-3 py-2 font-semibold", thRight: "px-3 py-2 text-right font-semibold", row: "border-b border-slate-200 align-top last:border-b-0", td: "px-3 py-2", tdRight: "px-3 py-2 text-right tabular-nums" } as const;
