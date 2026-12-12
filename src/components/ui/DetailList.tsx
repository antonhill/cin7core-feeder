/**
 * Stacked label-value rows: the one way NewQuip shows "who/what/where" facts (customer, contact, address, terms). Replaces long run-on strings such as
 * "Currency ZAR · Payment terms 30 days · VAT 123". The label sits in a steady left column and the value is left-aligned beside it; on a narrow screen the
 * label sits above its value. A row whose value is null/undefined/"" is omitted, so a missing fact never leaves an empty line (use "Not set" when the absence matters).
 */
export type DetailRow = { label: string; value: React.ReactNode; testId?: string };

export function DetailList({ rows, className = "", labelWidth = "10rem" }: { rows: ReadonlyArray<DetailRow>; className?: string; /** CSS width of the label column (wide screens). */ labelWidth?: string }) {
  const shown = rows.filter((r) => r.value !== null && r.value !== undefined && r.value !== "" && r.value !== false);
  return (
    <dl className={`grid grid-cols-1 gap-y-2 text-sm sm:grid-cols-[var(--nq-label-w)_minmax(0,1fr)] sm:gap-x-4 sm:gap-y-1.5 ${className}`} style={{ "--nq-label-w": labelWidth } as React.CSSProperties}>
      {shown.map((r) => (
        <div key={r.label} className="contents" data-testid={r.testId}>
          <dt className="text-slate-600 max-sm:text-xs">{r.label}</dt>
          <dd className="min-w-0 break-words font-medium text-slate-900">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
