"use client";

import { Status } from "@/components/ui/Status";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Section, ValueRows } from "@/components/ui/Section";
import { MIN_EVIDENCE_NOTE, MAX_EVIDENCE_NOTE } from "@/newquip/pricing/estimator/manual-evidence";
import { money, type CompleteLine, type IndicatorState, type NextAction, type StatusWord, type Summary, type TaskIndicators, type TaskTag, type WorkspaceTask } from "@/newquip/quote/estimator-workspace";

// Presentational pieces of the Estimator workspace (the approved design): compact four-indicator rows, the legend, the next-action bar, the completed group, the commercial summary
// and the "what happens next" path. They render what estimator-workspace.ts derived; they decide nothing and do no arithmetic.

const WORD: Record<IndicatorState, string> = { done: "done", open: "needed", wait: "not yet", na: "not applicable" };
const CHECKS: Array<[keyof TaskIndicators, string]> = [["mapping", "Mapping"], ["price", "Selling price"], ["cost", "Supplier cost"], ["verified", "Verified"]];

/** The four underlying readiness checks of ONE product, as a small list for the product editor (never in the primary rows). */
export function ReadinessList({ value }: { value: TaskIndicators }) {
  return (
    <ul aria-label="Readiness checks" className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-slate-700" data-testid="editor-readiness">
      {CHECKS.filter(([k]) => value[k] !== "na").map(([k, name]) => <li key={k}><span className="text-slate-600">{name}:</span> <strong className={value[k] === "done" ? "text-slate-800" : value[k] === "open" ? "text-amber-900" : "text-slate-600"}>{WORD[value[k]]}</strong></li>)}
    </ul>
  );
}

const STATUS_CLASS: Record<StatusWord, string> = {
  "Confirmation needed": "bg-amber-50 text-amber-900", "Supplier cost needed": "bg-amber-50 text-amber-900", "Product selection needed": "bg-amber-50 text-amber-900", "Component pricing needed": "bg-amber-50 text-amber-900", "Price needed": "bg-amber-50 text-amber-900",
  "Evidence needed": "bg-amber-50 text-amber-900", Provisional: "bg-amber-50 text-amber-900", Complete: "text-slate-800",
};
export const StatusChip = ({ word }: { word: StatusWord }) => <span className={`inline-flex items-center whitespace-nowrap rounded px-2 py-0.5 text-xs font-bold ${STATUS_CLASS[word]}`} data-testid="row-status">{word}</span>;

const TAG_CLASS: Record<TaskTag, string> = { PRICE: "border border-slate-400 bg-white text-slate-800", COST: "border border-slate-400 bg-white text-slate-800", PRODUCT: "border border-slate-400 bg-white text-slate-800", COMPONENTS: "border border-slate-400 bg-white text-slate-800" };
export const Tag = ({ t }: { t: TaskTag }) => <span className={`inline-flex h-[22px] items-center rounded px-2 text-xs font-bold tracking-wide ${TAG_CLASS[t]}`}>{t}</span>;

/** ONE line of the open list: its name, ONE plain-English status and ONE action button. The four readiness checks live in the product editor. */
export function OpenRow({ n, id, plain, testId, dataState, label, tags, meta, why, status, action, active, onAct, canEdit, children }: { n: number; id: string; plain?: boolean; testId?: string; dataState?: string; label: string; tags?: TaskTag[]; meta: string; why: string; status: StatusWord; action: string; active: boolean; onAct: () => void; canEdit: boolean; children?: ReactNode }) {
  return (
    <li className={`border-b border-slate-200 px-4 py-2.5 sm:px-5 ${active ? "bg-primary-subtle" : ""}`} data-testid={testId ?? `task-${id}`} data-state={dataState}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className={`flex size-6 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold ${active ? "border-primary bg-primary text-white" : "border-slate-600 text-slate-900"}`} aria-hidden>{n}</span>
        <div className="min-w-0 flex-[1_1_14rem]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><strong className="text-[15px] text-slate-900">{label}</strong><StatusChip word={status} />{(tags ?? []).map((t) => <Tag key={t} t={t} />)}<span className="text-sm tabular-nums text-slate-600">{meta}</span></div>
          <p className="mt-0.5 text-[13px] text-slate-800">{why}</p>
        </div>
        <Button type="button" variant={active ? "primary" : "secondary"} className="min-h-11 w-full sm:w-[150px]" onClick={onAct} disabled={!canEdit} aria-label={plain ? undefined : `${action}: ${label}`}>{action}</Button>
      </div>
      {children}
    </li>
  );
}

/** The page's one next-task heading (with the single button when the next step is not an open form). */
export function NextTaskHeading({ headline, detail, button, onAction }: { headline: string; detail: string | null; button: string | null; onAction: (() => void) | null }) {
  return (
    <div role="status" data-testid="next-action" className="mt-1">
      <h2 className="text-3xl font-bold text-slate-900 max-sm:text-2xl" data-testid="next-action-headline">{headline}</h2>
      {detail && <p className="mt-1 text-sm text-slate-700">{detail}</p>}
      {button && onAction && <Button type="button" className="mt-2 min-h-11" onClick={onAction}>{button}</Button>}
    </div>
  );
}

export function NextActionBar({ next, onAction }: { next: NextAction; onAction: (() => void) | null }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-primary px-5 py-3 text-white" data-testid="next-action" role="status">
      <div className="min-w-0 flex-[1_1_16rem]"><p className="text-xs font-semibold tracking-widest opacity-85">NEXT ACTION</p><p className="text-lg font-bold leading-snug">{next.headline}</p>{next.detail && <p className="mt-0.5 text-sm opacity-90">{next.detail}</p>}</div>
      {next.button && onAction && <button type="button" onClick={onAction} className="inline-flex min-h-11 items-center rounded-lg bg-white px-5 text-sm font-semibold text-slate-900 hover:bg-slate-100">{next.button}</button>}
    </div>
  );
}

/** The form that records the pricing evidence for a SKU-less manual line (the EXISTING action; it never changes a price and the server binds the note to the current price). */
export function EvidenceForm({ line, onRecord, onDone }: { line: CompleteLine; onRecord: (itemKey: string, note: string, reference: string) => Promise<{ ok: boolean; errors?: string[] }>; onDone: () => void }) {
  const ev = line.evidence!;
  const [note, setNote] = useState(ev.note ?? "");
  const [ref, setRef] = useState(ev.reference ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const valid = note.trim().length >= MIN_EVIDENCE_NOTE && note.trim().length <= MAX_EVIDENCE_NOTE;
  async function save() { setBusy(true); setErr(null); try { const r = await onRecord(line.id, note.trim(), ref.trim()); if (!r.ok) setErr(r.errors?.[0] ?? "Could not record the evidence."); else onDone(); } catch { setErr("That did not complete. Nothing was recorded."); } finally { setBusy(false); } }
  return (
    <div className="mt-2 flex flex-wrap items-end gap-3 rounded-lg bg-slate-50 p-3">
      <div className="min-w-[16rem] flex-[2_1_16rem]"><Input label="What this price is based on" value={note} onChange={(e) => setNote(e.target.value)} helperText={`Min ${MIN_EVIDENCE_NOTE} characters, e.g. supplier quote reference and date.`} /></div>
      <div className="min-w-[8rem] flex-[1_1_8rem]"><Input label="Reference (optional)" value={ref} onChange={(e) => setRef(e.target.value)} /></div>
      <Button type="button" className="min-h-11" loading={busy} disabled={busy || !valid} onClick={save}>Save evidence</Button>
      {err && <p className="w-full text-sm text-amber-900" data-testid="evidence-error">{err}</p>}
    </div>
  );
}

/** A line in the OPEN list whose only open item is its pricing-evidence record: status "Evidence needed", one "Record evidence" button that opens the existing form under the row. */
export function EvidenceOpenRow({ n, line, canEdit, onRecord }: { n: number; line: CompleteLine; canEdit: boolean; onRecord: (itemKey: string, note: string, reference: string) => Promise<{ ok: boolean; errors?: string[] }> }) {
  const [open, setOpen] = useState(false);
  const ev = line.evidence!;
  const what = line.budgetBasis ? "Documented Budget basis, provisional (not a supplier cost). " : line.provisional ? "Manual quotation price, provisional. " : "";
  return (
    <OpenRow n={n} id={line.id} plain testId={`evidence-${line.id}`} dataState={ev.state} label={line.label} meta={`${line.quantity ?? "—"} × ${line.unit == null ? "—" : money(line.unit)}`} status="Evidence needed" action={open ? "Hide form" : "Record evidence"} active={false} canEdit={canEdit} onAct={() => setOpen((o) => !o)}
      why={`${what}Pricing evidence: ${ev.text}. Needed before sign-off.`}>
      {open && <EvidenceForm line={line} onRecord={onRecord} onDone={() => setOpen(false)} />}
    </OpenRow>
  );
}

/** The existing pricing-evidence state of a COMPLETE line (recorded evidence can be changed; nothing is needed). */
function EvidenceRecorder({ line, canEdit, onRecord }: { line: CompleteLine; canEdit: boolean; onRecord: (itemKey: string, note: string, reference: string) => Promise<{ ok: boolean; errors?: string[] }> }) {
  const ev = line.evidence!;
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1" data-testid={`evidence-${line.id}`} data-state={ev.state}>
      <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-xs font-bold ${ev.state === "recorded" ? "bg-slate-50 text-slate-800" : "bg-amber-50 text-amber-900"}`}>{ev.state === "recorded" ? "Evidence recorded" : ev.state === "outdated" ? "Evidence outdated" : "Evidence needed"}</span>
      {canEdit && <button type="button" className="ml-2 min-h-11 text-xs font-semibold text-primary underline" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{ev.state === "recorded" ? "Change evidence" : "Record evidence"}</button>}
      {open && <EvidenceForm line={line} onRecord={onRecord} onDone={() => setOpen(false)} />}
    </div>
  );
}

/** COMPLETED lines and charges: collapsed by default with a clear count; the manual-price reason and evidence stay reachable once opened. */
export function CompleteGroup({ lines, charges, onEdit, canEdit, onRecordEvidence }: { lines: CompleteLine[]; charges: Array<{ label: string; amountExTax: number | null }>; onEdit: (id: string) => void; canEdit: boolean; onRecordEvidence?: (itemKey: string, note: string, reference: string) => Promise<{ ok: boolean; errors?: string[] }> }) {
  const provisionalCount = lines.filter((c) => c.provisional).length;
  const chargesTotal = charges.reduce((a, c) => a + (c.amountExTax ?? 0), 0);
  return (
    <details className="group overflow-hidden rounded-xl border border-slate-200 bg-white" data-testid="complete-group">
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 px-4 py-2.5 sm:px-5"><h2 id="ws-complete" className="text-base font-bold text-slate-900">Complete <span className="font-medium text-slate-700" data-testid="complete-count">· {lines.length} line{lines.length === 1 ? "" : "s"} · {charges.length} charge{charges.length === 1 ? "" : "s"}{provisionalCount > 0 && <strong className="text-amber-900" data-testid="complete-provisional"> · {provisionalCount} provisional</strong>}</span></h2><span className="text-xs font-semibold text-primary underline group-open:hidden">Show</span><span className="hidden text-xs font-semibold text-primary underline group-open:inline">Hide</span></summary>
      <div className="overflow-x-auto border-t border-slate-200"><table className="w-full min-w-[480px] text-sm">
        <thead><tr className="bg-slate-100 text-left text-xs font-semibold text-slate-800"><th scope="col" className="px-4 py-2 font-semibold sm:px-5">LINE</th><th scope="col" className="px-2 py-2 font-semibold">HOW IT WAS RESOLVED</th><th scope="col" className="px-2 py-2 text-right font-semibold">QTY × UNIT</th><th scope="col" className="px-4 py-2 text-right font-semibold sm:px-5">EX VAT</th></tr></thead>
        <tbody>
          {lines.map((c) => (
            <tr key={c.id} className="border-t border-slate-200" data-testid={`complete-${c.id}`}>
              <td className="px-4 py-2.5 sm:px-5">{c.label}{c.provisional && <span className="ml-2 rounded-md bg-amber-50 px-1.5 py-0.5 text-xs font-semibold text-amber-900">Provisional</span>}</td>
              <td className="px-2 py-2.5 text-slate-700">{c.how}{c.manual && <details className="mt-1" data-testid={`manual-detail-${c.id}`}><summary className="cursor-pointer font-semibold text-primary">Reason and evidence</summary><dl className="mt-1 text-[13px] text-slate-900"><dt className="font-semibold">Reason</dt><dd className="whitespace-pre-wrap break-words">{c.manual.reason || "—"}</dd><dt className="mt-1 font-semibold">Evidence</dt><dd className="whitespace-pre-wrap break-words">{c.manual.evidence || (c.manual.legacy ? "Not recorded separately (an earlier entry): add it by editing." : "—")}</dd></dl></details>}{!c.estimatorPriced && canEdit && <> · <button type="button" className="font-semibold text-primary underline" onClick={() => onEdit(c.id)}>Edit</button></>}{c.evidence && onRecordEvidence && <EvidenceRecorder line={c} canEdit={canEdit} onRecord={onRecordEvidence} />}</td>
              <td className="whitespace-nowrap px-2 py-2.5 text-right tabular-nums">{c.quantity ?? "—"} × {c.unit == null ? "—" : money(c.unit)}</td>
              <td className="whitespace-nowrap px-4 py-2.5 text-right font-semibold tabular-nums sm:px-5">{c.revenue == null ? "—" : money(c.revenue)}</td>
            </tr>
          ))}
          <tr className="border-t border-slate-200 bg-slate-50"><td className="px-4 py-2.5 text-slate-700 sm:px-5" colSpan={3}>Charges: {charges.map((c) => `${c.label.toLowerCase()} ${c.amountExTax == null ? "not entered" : money(c.amountExTax)}`).join(" · ")}</td><td className="whitespace-nowrap px-4 py-2.5 text-right font-semibold tabular-nums sm:px-5">{money(chargesTotal)}</td></tr>
        </tbody>
      </table></div>
    </details>
  );
}

const Row = ({ label, value, strong, testId }: { label: ReactNode; value: ReactNode; strong?: boolean; testId?: string }) => (
  <div className={`flex items-baseline justify-between gap-3 text-sm ${strong ? "font-semibold" : ""}`}><span className="min-w-0">{label}</span><span className="shrink-0 whitespace-nowrap tabular-nums" data-testid={testId}>{value}</span></div>
);

/**
 * The ESTIMATOR RESULT card of the workspace: the quotation total against the customer-confirmed amount, the estimated cost and margin (this workspace is cost-entitled, so they are shown), the Estimator's sign-off state,
 * and what was excluded and why. Aligned label/value rows (the same card the Manager reads). The long explanation is optional help; what blocks sign-off lives in the Approval readiness card beside it.
 */
export function SummaryPanel({ s, signedOff, estimatedCost }: { s: Summary; signedOff: boolean; estimatedCost: number | null }) {
  const partial = s.totalKind === "partial";
  const num = "whitespace-nowrap tabular-nums";
  return (
    <Section title="Estimator result" testId="commercial-summary" className="min-w-0">
      <ValueRows rows={[
        { label: `Lines with a selling price (${s.pricedLineCount})`, value: money(s.pricedLinesExVat) },
        { label: "Charges", value: money(s.chargesExVat) },
        ...(s.unpricedLineCount > 0 ? [{ label: <span className="font-semibold text-amber-900">No price yet ({s.unpricedLineCount} line{s.unpricedLineCount === 1 ? "" : "s"})</span>, value: "not in total", tone: "warn" as const }] : []),
        { label: partial ? "Quote total, partial, ex VAT" : s.totalKind === "calculated" ? "Quote total, calculated, ex VAT" : "Quote total, ex VAT", value: <span className={num} data-testid="summary-total">{money(s.totalExVat)}</span>, strong: true },
        { label: <span className="text-slate-600">VAT 15%{partial ? " on this partial" : ""}</span>, value: <span className="font-normal text-slate-600">{money(s.vat)}</span> },
        { label: <span className="text-slate-600">Incl VAT{partial ? ", partial" : ""}</span>, value: <span className="font-normal text-slate-600">{money(s.totalIncVat)}</span> },
        ...(s.confirmedCents !== null ? [{ label: "Customer-confirmed amount", value: <strong>{money(s.confirmedCents / 100)}</strong>, testId: "summary-confirmed" }] : []),
        ...(s.confirmedCents !== null && s.differenceCents !== null && s.differenceCents !== 0 ? [{ label: <span className="text-amber-900">{partial ? "Partial total is" : "Total is"} {s.differenceCents > 0 ? "higher" : "lower"} by</span>, value: <strong className="text-amber-900">{money(Math.abs(s.differenceCents) / 100)}</strong> }] : []),
        ...(estimatedCost != null && s.marginLabel !== "none" ? [{ label: "Estimated cost (costed scope)", value: <span className={num}>{money(estimatedCost)}</span>, testId: "summary-cost" }] : []),
        { label: s.marginLabel === "verified" ? "Margin" : "Indicative margin", value: <span className={s.marginLabel === "indicative" ? "font-semibold text-amber-900" : "font-normal text-slate-600"}>{s.marginLabel === "none" ? "none yet" : s.marginLabel === "indicative" ? "indicative, unverified" : "verified"}</span>, testId: "summary-margin" },
        { label: "Estimator sign-off", value: signedOff ? "Signed off" : "Not signed off yet", testId: "summary-signoff" },
      ]} />
      {s.excluded.length > 0 && (
        <div className="mt-3 rounded-lg border border-amber-600 bg-amber-50 p-2.5 text-[13px] text-amber-900" data-testid="excluded-lines">
          <p className="font-bold">Excluded from this total until costed</p>
          <p className="mt-0.5">Priced at handover; not in the total above.</p>
          <ul className="mt-1.5 flex flex-col gap-1">{s.excluded.map((e) => <li key={e.id} className="flex items-baseline justify-between gap-3" data-testid={`excluded-${e.id}`}><span className="min-w-0">{e.label} <span className="text-amber-900">· {e.why}</span></span><span className="shrink-0 whitespace-nowrap tabular-nums">was {money(e.previous)}</span></li>)}</ul>
          <p className="mt-1.5 flex items-baseline justify-between gap-3 border-t border-amber-300 pt-1 font-semibold"><span className="min-w-0">Previously priced, now excluded</span><span className="shrink-0 whitespace-nowrap tabular-nums" data-testid="excluded-total">{money(s.excludedPreviousTotal)}</span></p>
        </div>
      )}
    </Section>
  );
}

/** The app's own wording for the verification gate: it is shown ONCE, as the single warning, instead of again in the blocker list and the margin caveat. */
const VERIFY_GATE = "Costs not independently verified";

/**
 * APPROVAL READINESS, beside the Estimator result on a wide screen and below it on a narrow one. It leads with what blocks sign-off (the app's own blocker texts, at most three) and the next action, states the
 * supplier-verification warning once, and keeps the four readiness checks in a collapsible section. It derives nothing new: every text comes from the workspace summary and next action.
 */
export function ApprovalReadiness({ s, nextAction }: { s: Summary; nextAction: ReactNode }) {
  const verifyOpen = s.blockers.includes(VERIFY_GATE);
  const blockers = s.blockers.filter((b) => b !== VERIFY_GATE);
  return (
    <Section title="Approval readiness" testId="approval-readiness" className="min-w-0" bodyClassName="flex flex-col gap-3 p-4">
      {s.blockers.length > 0 ? (
        <div className="text-sm" data-testid="summary-blockers">
          <p className="font-semibold text-slate-900">Blocking sign-off</p>
          {blockers.length > 0 && <ul className="mt-1 list-disc pl-5 text-slate-800">{blockers.slice(0, 3).map((b) => <li key={b}>{b}</li>)}</ul>}
          {blockers.length > 3 && <p className="mt-1 text-xs text-slate-700">and {blockers.length - 3} more</p>}
          {verifyOpen && <p className="mt-2 rounded-md bg-amber-50 px-2 py-1.5 font-semibold text-amber-900" data-testid="readiness-warning">Supplier costs still need verification.</p>}
        </div>
      ) : <p className="text-sm text-slate-800" data-testid="summary-ready">Ready: nothing is blocking sign-off.</p>}
      {nextAction}
      <ReadinessChecks s={s} />
    </Section>
  );
}

/** The four readiness checks, closed by default so they never lengthen the card. */
export function ReadinessChecks({ s }: { s: Summary }): ReactNode {
  const check = (c: { done: number; of: number }) => `${c.done} of ${c.of}`;
  return (
    <details className="rounded-lg border border-slate-200 bg-white px-3 py-1" data-testid="readiness-checks">
      <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-semibold text-slate-900">Readiness checks</summary>
      <div className="pb-3 text-sm">
        <div data-testid="four-checks"><Row label="Mapping complete" value={check(s.checks.mapping)} /><Row label="Selling price complete" value={check(s.checks.price)} /><Row label="Supplier cost complete" value={check(s.checks.cost)} /><Row label="Independently verified" value={check(s.checks.verified)} /></div>
        <p className="mt-2 text-xs text-slate-600" data-testid="margin-note">{s.marginNote}</p>
      </div>
    </details>
  );
}

export function RepItems({ items }: { items: Array<{ id: string; label: string; why: string }> }) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="ws-rep" className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 sm:px-5" data-testid="rep-items">
      <h2 id="ws-rep" className="text-base font-bold text-slate-900">Waiting for the Rep <span className="font-medium text-slate-700">· {items.length}</span></h2>
      <ul className="mt-1 text-sm text-slate-800">{items.map((i) => <li key={i.id} data-testid={`rep-item-${i.id}`}><strong>{i.label}</strong>: {i.why}</li>)}</ul>
    </section>
  );
}

/**
 * ONE compact header for the whole screen: which quotation, who for, where it is, the amount (labelled partial/calculated/confirmed, never a contract value while open), the Rep's amount, and how many items need
 * the Estimator. Everything else that used to stack above it (calculation status, submission and confirmation history, the readiness sentence, phase descriptions) is behind the one Details disclosure.
 */
export function WorkspaceHeader({ name, reference, customer, rooms, basis, stageLabel, summary, outstanding, phases, details, workflow }: {
  name: string; reference: string; customer: string; rooms: number; basis: string; stageLabel: string; summary: Summary; outstanding: number; phases?: ReactNode; details?: ReactNode; workflow?: ReactNode;
}) {
  const s = summary;
  // ONE slim row (quotation, customer, stage, Details and history); the figures and everything else sit behind Details and history.
  return (
    <header className="relative border-b border-slate-300 pb-3" data-testid="workspace-header">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 sm:pr-48">
        <div className="min-w-0">
          <h2 className="break-words text-2xl font-bold text-slate-900"><span data-testid="header-ref">{reference}</span> · <span data-testid="header-name">{name}</span></h2>
          <p className="flex flex-wrap gap-x-4 gap-y-0.5 text-sm text-slate-700" data-testid="header-sub"><span>{customer}</span></p>
        </div>
        <p className="text-sm font-semibold text-slate-900 sm:mr-2" data-testid="header-stage"><Status tone="neutral">{stageLabel}</Status></p>
      </div>
      <details className="group w-full max-sm:mt-2" data-testid="header-details">
        <summary className="inline-flex min-h-11 cursor-pointer items-center rounded-lg border-[1.5px] border-slate-700 bg-white px-4 text-sm font-semibold text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary sm:absolute sm:right-0 sm:top-0">Details and history</summary>
        <div className="mt-3 flex flex-col gap-3 border-t border-slate-200 pt-3 text-sm">
          <p className="flex flex-wrap gap-x-4 gap-y-0.5 text-slate-700" data-testid="header-facts"><span>{rooms} room{rooms === 1 ? "" : "s"}</span><span>{basis}</span></p>
          <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
        <div className="min-w-0 flex-[0_1_16rem]"><p className={`text-sm ${s.totalKind === "confirmed" ? "text-slate-800" : "text-amber-900"}`} data-testid="header-total-label">{s.totalLabel}</p><p className="text-2xl font-bold tabular-nums" data-testid="header-total">{money(s.totalExVat)}</p><p className="text-xs text-slate-700" data-testid="header-total-note">{s.totalKind === "confirmed" ? "Matches the Rep's amount." : "Not a contract value."}</p></div>
        <div className="min-w-0 flex-[0_1_14rem]"><p className="text-sm text-slate-700">Rep-confirmed (indicative)</p><p className="text-lg font-bold tabular-nums" data-testid="header-confirmed">{s.confirmedCents === null ? "none yet" : money(s.confirmedCents / 100)}</p>{s.confirmedCents !== null && <p className="text-xs text-slate-700" data-testid="header-confirmed-note">Not an approved price.</p>}</div>
        <div className="min-w-0 flex-[0_1_8rem]"><p className="text-sm text-slate-700">Needs you</p><p className="text-lg font-bold" data-testid="header-outstanding">{outstanding === 0 ? "Nothing open" : `${outstanding} item${outstanding === 1 ? "" : "s"}`}</p></div>
          </div>
          {workflow}
          {phases && <section aria-label="Quotation lifecycle" data-testid="lifecycle"><h3 className="mb-2 text-sm font-bold text-slate-900">Quotation lifecycle</h3>{phases}</section>}
          {details}
        </div>
      </details>
    </header>
  );
}
