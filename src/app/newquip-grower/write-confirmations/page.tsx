"use client";

import { pageContainerClass } from "@/app/PageContainer";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ModuleHeader } from "@/app/ModuleHeader";
import { SOLUTION_BUILDER_MODULE } from "@/app/module-nav";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { DetailList } from "@/components/ui/DetailList";
import { Panel, PanelTitle } from "@/components/ui/Panel";
import { confirmProductionWriteAction, getWriteConfirmationOverviewAction, previewProductionWriteAction, type WriteConfirmIssued, type WriteConfirmOverview } from "../write-confirmation-actions";
import type { WritePreview } from "@/lib/cin7-control/confirmation-service";

// MANAGER-ONLY. Confirm ONE specific Production Cin7 write for a DIFFERENT person to submit. Nothing is sent to Cin7 from here and Production writes stay off unless the separate controls
// are enabled; every check is repeated on the server.
export default function WriteConfirmationsPage() {
  const [ov, setOv] = useState<WriteConfirmOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState("");
  const [preview, setPreview] = useState<WritePreview | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<WriteConfirmIssued | null>(null);
  const load = useCallback(() => { getWriteConfirmationOverviewAction().then((r) => { if (r.ok && r.data) { setOv(r.data); setError(null); } else setError(r.error ?? "Unable to load"); }); }, []);
  useEffect(() => { load(); }, [load]);

  async function review() {
    setBusy(true); setError(null); setIssued(null); setPreview(null);
    try { const r = await previewProductionWriteAction(sel); if (r.ok && r.data) setPreview(r.data); else setError(r.error ?? "Could not review the quotation."); }
    catch { setError("We could not load the quotation."); } finally { setBusy(false); }
  }
  async function confirm() {
    if (!preview) return;
    setBusy(true); setError(null);
    try { const r = await confirmProductionWriteAction(preview.quoteId, preview.payloadHash, reason); if (r.ok && r.data) { setIssued(r.data); setPreview(null); setReason(""); load(); } else setError(r.error ?? "The confirmation could not be recorded."); }
    catch { setError("We could not confirm. Check the list below before trying again."); } finally { setBusy(false); }
  }
  const ready = preview?.control.state === "READY";
  return (
    <div className={pageContainerClass("form", "compact")}>
      <ModuleHeader variant="workspace" module={SOLUTION_BUILDER_MODULE}>Production write confirmations</ModuleHeader>
      <p className="mt-1 text-sm text-slate-700"><Link className="underline" href="/newquip-grower/settings">← Settings</Link></p>
      {error && <Alert tone="danger">{error}</Alert>}
      {ov && (
        <div className="mt-4 space-y-6">
          <Panel>
            <PanelTitle>Confirm one write</PanelTitle>
            <p className="mt-1 text-sm text-slate-700">A confirmation lets one other person submit exactly the quotation you reviewed to Cin7, once, within 10 minutes. You cannot submit it yourself with your own confirmation. Nothing is sent from this page.</p>
            <label className="mt-3 block text-sm font-medium text-slate-900" htmlFor="wc-quote">Quotation</label>
            <select id="wc-quote" className="mt-1 w-full rounded border border-slate-300 p-2 text-sm" value={sel} onChange={(e) => { setSel(e.target.value); setPreview(null); setIssued(null); }}>
              <option value="">Choose a quotation…</option>
              {ov.quotes.map((q) => <option key={q.id} value={q.id}>{(q.customer_name ?? "No customer")}, {(q.location ?? "no location")}, {q.status}</option>)}
            </select>
            <div className="mt-2"><Button onClick={review} disabled={busy || !sel}>Review</Button></div>
            {preview && (
              <div className="mt-4 space-y-2 text-sm" data-testid="wc-preview">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                  <DetailList rows={[
                    { label: "Customer", value: preview.summary.customer ?? "No customer" },
                    { label: "Location", value: preview.summary.location ?? "No location" },
                    { label: "Lines", value: String(preview.summary.lineCount) },
                    { label: "Total excluding tax", value: <span className="tabular-nums">{preview.summary.totalExTax.toLocaleString("en-ZA", { minimumFractionDigits: 2 })}</span> },
                    { label: "Content fingerprint", value: <span className="font-mono text-xs font-normal">{preview.payloadHash.slice(0, 12)}…</span> },
                  ]} />
                </div>
                <Alert tone={ready ? "success" : "warning"}>{preview.control.message}</Alert>
                {ready && (<>
                  <label className="block font-medium text-slate-900" htmlFor="wc-reason">Reason for this Production write</label>
                  <textarea id="wc-reason" className="w-full rounded border border-slate-300 p-2" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
                  <Button onClick={confirm} disabled={busy || reason.trim().length < 10}>Confirm this write</Button>
                </>)}
              </div>
            )}
            {issued && (
              <div className="mt-4" data-testid="wc-issued">
                <Alert tone="success">Confirmation code (valid {issued.expiresInMinutes} minutes, single use): <code className="select-all font-mono">{issued.confirmationId}</code>. Give it to the person who will submit this quotation in Quotes. It works only for the content you reviewed.</Alert>
              </div>
            )}
          </Panel>
          <Panel>
            <PanelTitle>Recent confirmations</PanelTitle>
            {ov.recent.length === 0 ? <p className="mt-1 text-sm text-slate-600">None yet.</p> : (
              <ul className="mt-2 space-y-3 text-sm">
                {ov.recent.map((c) => <li key={c.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3"><DetailList labelWidth="8rem" rows={[
                  { label: "Confirmed", value: new Date(c.created_at).toLocaleString("en-ZA") },
                  { label: "Confirmed by", value: c.confirmed_by_email },
                  { label: "Status", value: c.consumed_at ? `Used by ${c.consumed_by_email}` : `Unused, expires ${new Date(c.expires_at).toLocaleTimeString("en-ZA")}` },
                  { label: "Reason", value: c.reason },
                ]} /></li>)}
              </ul>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
