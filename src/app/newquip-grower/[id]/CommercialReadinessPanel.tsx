"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Section } from "@/components/ui/Section";
import { Status } from "@/components/ui/Status";
import type { BadgeTone } from "@/components/ui/Badge";
import { formatSast } from "@/lib/approvals/time";
import type { TakeOpeningRead } from "./bundle-seed";
import { approveCommercialReadinessAction, getCommercialReadinessAction, type ReadinessPanelView } from "../governance-actions";

// Estimator and Manager: whether each commercial input of this quotation is fit for a real customer document. The server classifies and re-checks everything.
const TONE: Record<string, BadgeTone> = { approved: "success", provisional: "warning", test: "danger", missing: "danger", not_applicable: "neutral" };
const LABEL: Record<string, string> = { approved: "Approved", provisional: "Provisional", test: "Test", missing: "Missing", not_applicable: "Not applicable" };

// Nothing to act on: one line, with the rows (who approved what, and when) behind it.
function Rows({ quiet, children }: { quiet: boolean; children: React.ReactNode }) {
  if (!quiet) return <>{children}</>;
  return <details data-testid="commercial-readiness-quiet"><summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium text-slate-900">Nothing needs action. Show details</summary>{children}</details>;
}

export function CommercialReadinessPanel({ quoteId, refreshKey, takeOpening, onApproved, full = false }: { quoteId: string; /** Show every row (completed and Not applicable too) with no "nothing needs action" fold: the checklist as it sits under Supporting details. */ full?: boolean; refreshKey: string; takeOpening?: TakeOpeningRead; /** Called after an approval was saved, so the rest of the page (e.g. Generate final quotation) re-reads at once. */ onApproved?: () => void }) {
  const [view, setView] = useState<ReadinessPanelView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const first = useRef(true);
  const load = useCallback(async () => {
    const seed = first.current ? takeOpening?.("readiness", "CommercialReadinessPanel") : null; first.current = false; // only this panel's FIRST read may use the opening bundle
    const r = seed ? { ok: true, data: seed.data, error: undefined } : await getCommercialReadinessAction(quoteId);
    if (r?.ok && r.data) { setView(r.data); setErr(null); } else setErr(r?.error ?? "Could not load commercial readiness.");
  }, [quoteId, takeOpening]);
  useEffect(() => { void (async () => { await load(); })(); }, [load, refreshKey]);

  const open = view?.rows.filter((r) => r.status === "provisional") ?? [];
  const approve = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await approveCommercialReadinessAction(quoteId, open.map((x) => ({ key: x.key, values: x.values })));
      if (r.ok && r.data) { setView(r.data); onApproved?.(); } else { await load(); setErr(r.error ?? "Nothing was approved."); }
    } catch { setErr("We could not confirm the approval. Reload before trying again."); }
    finally { setBusy(false); }
  };

  return (
    <Section title="Commercial readiness" testId="commercial-readiness-section">
      {err && <Alert tone="danger">{err}</Alert>}
      {view && (
        <>
          {view.demonstration && <p className="mt-1 text-xs text-slate-600">Demonstration wording</p>}
          <Rows quiet={!full && view.rows.every((r) => r.status === "approved" || r.status === "not_applicable")}>
          <ul className="divide-y divide-slate-200 text-sm" data-testid="commercial-readiness">
            {view.rows.map((r) => (
              <li key={r.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>{r.label}</span>
                <span className="flex items-center gap-2">
                  {r.approvedBy && <span className="text-xs text-slate-600">{r.approvedBy}, {formatSast(r.approvedAt)}</span>}
                  <Status tone={TONE[r.status]}>{LABEL[r.status]}</Status>
                </span>
              </li>
            ))}
          </ul>
          </Rows>
          {view.canApprove && open.length > 0 && <Button type="button" className="mt-2 min-h-11" loading={busy} disabled={busy} onClick={() => void approve()}>Approve {open.length} provisional</Button>}
        </>
      )}
    </Section>
  );
}
