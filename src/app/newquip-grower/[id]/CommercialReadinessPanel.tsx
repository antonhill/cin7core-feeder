"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Panel, PanelTitle } from "@/components/ui/Panel";
import { Status } from "@/components/ui/Status";
import type { BadgeTone } from "@/components/ui/Badge";
import { formatSast } from "@/lib/approvals/time";
import { approveCommercialReadinessAction, getCommercialReadinessAction, type ReadinessPanelView } from "../governance-actions";

// Estimator and Manager: whether each commercial input of this quotation is fit for a real customer document. The server classifies and re-checks everything.
const TONE: Record<string, BadgeTone> = { approved: "success", provisional: "warning", test: "danger", missing: "danger", not_applicable: "neutral" };
const LABEL: Record<string, string> = { approved: "Approved", provisional: "Provisional", test: "Test", missing: "Missing", not_applicable: "Not applicable" };

export function CommercialReadinessPanel({ quoteId, refreshKey }: { quoteId: string; refreshKey: string }) {
  const [view, setView] = useState<ReadinessPanelView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const r = await getCommercialReadinessAction(quoteId);
    if (r?.ok && r.data) { setView(r.data); setErr(null); } else setErr(r?.error ?? "Could not load commercial readiness.");
  }, [quoteId]);
  useEffect(() => { void (async () => { await load(); })(); }, [load, refreshKey]);

  const open = view?.rows.filter((r) => r.status === "provisional") ?? [];
  const approve = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await approveCommercialReadinessAction(quoteId, open.map((x) => ({ key: x.key, values: x.values })));
      if (r.ok && r.data) setView(r.data); else { await load(); setErr(r.error ?? "Nothing was approved."); }
    } catch { setErr("We could not confirm the approval. Reload before trying again."); }
    finally { setBusy(false); }
  };

  return (
    <Panel>
      <PanelTitle>Commercial readiness</PanelTitle>
      {err && <Alert tone="danger">{err}</Alert>}
      {view && (
        <>
          {view.demonstration && <p className="mt-1 text-xs text-slate-600">Demonstration wording</p>}
          <ul className="mt-2 divide-y text-sm" data-testid="commercial-readiness">
            {view.rows.map((r) => (
              <li key={r.key} className="flex flex-wrap items-center justify-between gap-2 py-1">
                <span>{r.label}</span>
                <span className="flex items-center gap-2">
                  {r.approvedBy && <span className="text-xs text-slate-600">{r.approvedBy}, {formatSast(r.approvedAt)}</span>}
                  <Status tone={TONE[r.status]}>{LABEL[r.status]}</Status>
                </span>
              </li>
            ))}
          </ul>
          {view.canApprove && open.length > 0 && <Button type="button" className="mt-2 min-h-11" loading={busy} disabled={busy} onClick={() => void approve()}>Approve {open.length} provisional</Button>}
        </>
      )}
    </Panel>
  );
}
