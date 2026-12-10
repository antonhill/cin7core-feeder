"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Feedback, useIsPendingFn, type RunFn } from "./feedback-context";
import { OP } from "@/components/ui/operation-labels";
import type { Reconciled } from "@/components/ui/action-feedback";
import { Status } from "@/components/ui/Status";
import type { BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Panel, PanelTitle } from "@/components/ui/Panel";
import { formatCents, type ProjectView } from "@/lib/projects/project-view";
import { POST_CONFIRMATION_TEXT, canReconcile, canSend, memoFor, type PostingDisplayState } from "@/lib/projects/cin7-posting";
import { clearSelection, populateEligible, selectAllEligible, selectionToQuantities, toggleLine, visibleLines } from "@/lib/projects/invoice-selection";
import type { PreparedInvoice } from "@/lib/projects/invoice-proposal-store";
import { DisabledReason } from "./DisabledReason";
import { VoidRecovery } from "./VoidRecovery";
import { InvoiceStatusSection } from "./InvoiceStatusSection";
import { PostingInvoiceLines } from "./ClaimInvoiceStatus";
import { getCin7PostingStatusAction, recoverLinkCin7SaleAction, getInvoiceProposalAction, postClaimToCin7Action, reconcileClaimPostingAction, recordVoidedInvoiceAction, recordVoidedSaleAction, type Cin7PostingStatus } from "../cin7-actions";

// Cin7 Core: link the Project to ONE Advanced Sale, then post each APPROVED claim as ONE invoice. Everything here is display + intent:
// the server re-checks the rollout flag, the org, the manager role, the claim state and the confirmation on every call.

const TONE: Record<PostingDisplayState, BadgeTone> = { NOT_SENT: "neutral", PENDING: "warning", CREATED: "success", RECONCILED: "success", FAILED_CONFIRMED_NO_WRITE: "warning", FAILED_UNCERTAIN: "danger" };
const LABEL: Record<PostingDisplayState, string> = {
  NOT_SENT: "NOT SENT", PENDING: "PENDING", CREATED: "CREATED IN CIN7", RECONCILED: "RECONCILED", FAILED_CONFIRMED_NO_WRITE: "FAILED — NO INVOICE CREATED", FAILED_UNCERTAIN: "OUTCOME UNCERTAIN",
};

export function Cin7PostingPanel({ view, run, working, boot }: { view: ProjectView; run: RunFn; working: boolean; boot: Cin7PostingStatus | null }) {
  const pendingOf = useIsPendingFn(); // UX-007: each button shows ITS OWN spinner
  const uid = useId(); // ids are unique per mounted workspace: several can be on one page (embedded per variation, hidden-but-mounted)
  const projectId = view.project.id;
  const [st, setSt] = useState<Cin7PostingStatus | null>(boot); // the initial state arrives with the tab (one round trip for the whole Commercial tab)
  // Administrative recovery only (collapsed, admin-only): never part of the normal flow.
  const [rec, setRec] = useState({ saleId: "", customerName: view.project.customer_name ?? "", location: "", revenueAccount: "", cin7TaxRule: "Standard Rate Sales", reason: "" });
  const [confirming, setConfirming] = useState<string | null>(null);
  // After a request whose outcome was lost, an invoice may exist in Cin7: nothing may be re-submitted until the posting state has been RE-READ.
  const [checking, setChecking] = useState(false);
  const [uncertain, setUncertain] = useState(false); // the last re-read failed: stay blocked
  // Proposed invoice per claim (prepared automatically when the manager opens the claim for posting; "Populate Products from Project" refreshes it).
  const [prep, setPrep] = useState<Record<string, { busy: boolean; error?: string; data?: PreparedInvoice }>>({});
  const [qty, setQty] = useState<Record<string, Record<string, string>>>({});
  const [early, setEarly] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [onlySelected, setOnlySelected] = useState<Record<string, boolean>>({});
  const selOf = (claimId: string) => ({ selected: new Set(picked[claimId] ?? []), qty: qty[claimId] ?? {} });
  const applySel = (claimId: string, s: { selected: ReadonlySet<string>; qty: Readonly<Record<string, string>> }) => { setPicked((m) => ({ ...m, [claimId]: [...s.selected] })); setQty((q) => ({ ...q, [claimId]: { ...s.qty } })); };
  const populate = async (claimId: string) => {
    setPrep((p) => ({ ...p, [claimId]: { busy: true } }));
    const r = await getInvoiceProposalAction(projectId, claimId);
    setPrep((p) => ({ ...p, [claimId]: r.ok && r.data ? { busy: false, data: r.data } : { busy: false, error: r.error ?? "Could not prepare the invoice" } }));
    if (r.ok && r.data) applySel(claimId, selectAllEligible(r.data.proposal.lines));
  };

  const load = useCallback(() => { getCin7PostingStatusAction(projectId).then((r) => r.ok && r.data && setSt(r.data)); }, [projectId]);
  /** Re-reads the posting state for the actions below. Null when the read failed (the outcome is then unknown). */
  const reload = async (): Promise<Cin7PostingStatus | null> => {
    try {
      const r = await getCin7PostingStatusAction(projectId);
      if (r.ok && r.data) { setSt(r.data); setUncertain(false); return r.data; }
    } catch { /* treated as a failed read */ }
    return null;
  };
  // The first run is the tab's own initial display; every later change to the claims re-reads the state.
  const initial = useRef(true);
  const claimsKey = view.claims.map((c) => c.status).join();
  useEffect(() => { if (initial.current) { initial.current = false; if (boot) return; } load(); }, [load, boot, view.claims.length, claimsKey]);

  if (!st || !st.gates.orgEnabled) return null; // the Cin7 posting capability is rolled out per organization
  const { gates, link, postings } = st;
  const approved = view.claims.filter((c) => c.status === "APPROVED");
  const stateOf = (claimId: string): PostingDisplayState => (postings.find((p) => p.claim_id === claimId)?.posting_state ?? "NOT_SENT") as PostingDisplayState;
  // The result's own message (e.g. the posting or reconcile outcome) is the success text, shown beside the control that ran it (key) - never at the top of the page.
  const rereading = checking || uncertain;
  const after = (fn: () => Promise<{ ok: boolean; error?: string; data?: unknown }>, key: string, claimId?: string, pending: string = OP.readBackCin7) =>
    run(async () => {
      setChecking(true);
      const r = await fn(); // a throw (lost response) leaves `checking` on: the reconcile below owns the re-read and releases it
      await reload();
      setChecking(false);
      return r;
    }, undefined, key, {
      pending,
      success: (_v, res) => (res.data as { message?: string } | undefined)?.message ?? "Done.",
      exclusive: true, cin7: true,
      doneAfterReconcile: "The invoice request was recorded (its response was lost). Its state is shown on the claim.",
      reconcile: async (): Promise<Reconciled> => {
        const s2 = await reload();
        setUncertain(s2 === null); // a failed read keeps posting blocked
        setChecking(false);
        if (!s2) return "unreadable";
        if (!claimId) return "unknown";
        const row = s2.postings.find((p) => p.claim_id === claimId);
        if (row) setConfirming(null); // a posting record exists: show it, not the form
        if (!row) return "not_done";
        if (row.posting_state === "CREATED" || row.posting_state === "RECONCILED") return "done";
        return row.posting_state === "FAILED_CONFIRMED_NO_WRITE" ? "not_done" : "unknown"; // PENDING / FAILED_UNCERTAIN: the claim shows it; never "recorded"
      },
    });

  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PanelTitle>Cin7 Core</PanelTitle>
        <Status tone={gates.writesEnabled ? "warning" : "neutral"}>{gates.writesEnabled ? "Cin7 writes ENABLED" : "Cin7 writes OFF"}</Status>
      </div>
      <p className="mt-1 text-sm text-slate-600">One Sales Order per Project; one draft invoice per approved claim. Never ships or moves stock.</p>

      <div className="mt-4 rounded-lg border border-slate-200 p-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-medium text-slate-900">Cin7 Sales Order</p>
          {link && <Status tone="success">{link.cin7_sale_number ? `${link.cin7_sale_number} · ` : ""}{st.linkOrigin === "ADMIN_RECOVERY" ? "Linked by administrator recovery" : "Linked and verified"}</Status>}
        </div>
        {link ? (
          <dl className="mt-2 grid gap-x-8 gap-y-1 sm:grid-cols-4">
            {[["Sales Order", link.cin7_sale_number ?? "—"], ["Link status", link.link_status === "LINKED" ? "Linked" : link.link_status], ["Linked", new Date(link.created_at).toLocaleDateString("en-ZA")], ["Last reconciled", link.last_reconciled_at ? new Date(link.last_reconciled_at).toLocaleString("en-ZA") : "—"]].map(([k, v]) => (
              <div key={k}><dt className="text-xs text-slate-600">{k}</dt><dd className="font-medium text-slate-900">{v}</dd></div>
            ))}
          </dl>
        ) : <p className="mt-1 text-slate-600">No Cin7 Sales Order yet. Use <strong>Create the Cin7 Sales Order</strong> above: products and charges come from the approved quotation, and the order is checked and linked automatically.</p>}
        {link && gates.isManager && <><VoidRecovery what="Sales Order" disabled={working} loading={pendingOf("post:void-sale")} onRecord={(reason) => after(() => recordVoidedSaleAction(projectId, reason), "post:void-sale")} /><Feedback k="post:void-sale" /></>}
        {!link && gates.isOrgAdmin && (
          <details className="mt-3 rounded border border-amber-200 bg-amber-50/40 p-3">
            <summary className="cursor-pointer py-1.5 text-xs font-medium text-amber-800">Advanced / administrative recovery (administrators only): attach an existing Cin7 Sale</summary>
            <p className="mt-2 text-xs text-slate-600">Only for a Sale the automatic creation could not finish linking. It reads the Sale live and links it ONLY if it is this project&apos;s own Sale (ExternalID, customer, products and totals all match the project). Another project&apos;s Sale, or any mismatch, is refused. A reason is required and the attempt is audited. Nothing is written to Cin7.</p>
            <div className="mt-2 grid gap-2 md:grid-cols-3">
              {([["saleId", "Cin7 SaleID"], ["customerName", "Cin7 customer name"], ["location", "Cin7 location"], ["revenueAccount", "Revenue account code"], ["cin7TaxRule", "Cin7 tax rule name"]] as const).map(([k, label]) => (
                <label key={k} className="flex flex-col gap-1"><span className="text-xs text-slate-600">{label}</span><input value={rec[k]} onChange={(e) => setRec({ ...rec, [k]: e.target.value })} className="h-9 rounded-md border border-slate-300 px-3 text-sm" /></label>
              ))}
              <label className="flex flex-col gap-1 md:col-span-3"><span className="text-xs text-slate-600">Reason for recovery (required, audited)</span><input value={rec.reason} onChange={(e) => setRec({ ...rec, reason: e.target.value })} className="h-9 rounded-md border border-slate-300 px-3 text-sm" /></label>
            </div>
            <div className="mt-2"><Button size="sm" variant="secondary" loading={pendingOf("post:recover")} disabled={working || Object.values(rec).some((v) => !v.trim())} aria-describedby={Object.values(rec).some((v) => !v.trim()) ? `${uid}-post-recover-reason` : undefined} onClick={() => after(() => recoverLinkCin7SaleAction(projectId, rec), "post:recover")}>Verify and link this Sale</Button>{Object.values(rec).some((v) => !v.trim()) && <DisabledReason id={`${uid}-post-recover-reason`} className="mt-1">Verify and link is disabled until every field above, including the reason, is filled in.</DisabledReason>}<Feedback k="post:recover" /></div>
          </details>
        )}
      </div>

      <InvoiceStatusSection view={view} postings={postings} projectId={projectId} isManager={gates.isManager} />

      <div className="mt-4 space-y-3">
        {approved.length === 0 && <p className="text-sm text-slate-600">No approved claims to post yet.</p>}
        {approved.map((c) => {
          const state = stateOf(c.id);
          const p = postings.find((x) => x.claim_id === c.id);
          const memo = memoFor(view.project.project_reference, c.claim_number);
          return (
            <div key={c.id} className="rounded-lg border border-slate-200 p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-medium text-slate-900">{c.claim_number}</div>
                {p?.last_error_code === "INVOICE_VOIDED" ? <Status tone="danger">VOIDED IN CIN7</Status> : <Status tone={TONE[state]}>{LABEL[state]}</Status>}
              </div>
              <dl className="mt-2 grid gap-x-8 gap-y-1 sm:grid-cols-4">
                {[["Sale", link?.cin7_sale_number ?? "not linked"], ["Ex VAT", formatCents(c.subtotal_cents)], ["VAT", formatCents(c.tax_cents)], ["Total", formatCents(c.total_cents)]].map(([k, v]) => (
                  <div key={k}><dt className="text-xs text-slate-600">{k}</dt><dd className="whitespace-nowrap font-medium tabular-nums text-slate-900">{v}</dd></div>
                ))}
              </dl>
              {(state === "CREATED" || state === "RECONCILED") && p && <div className="mt-2"><PostingInvoiceLines posting={p} /></div>}
              {p?.last_error_message && <div className="mt-2"><Alert tone={state === "FAILED_UNCERTAIN" || p.last_error_code === "AMOUNT_MISMATCH" ? "danger" : "warning"}>{p.last_error_message}</Alert></div>}
              {state === "FAILED_UNCERTAIN" && <div className="mt-2"><Alert tone="danger">The request outcome is uncertain. Do not retry until Cin7 has been reconciled.</Alert></div>}

              <div className="mt-3 flex flex-wrap gap-2">
                {canSend(state) && gates.isManager && link && (
                  <Button size="sm" variant="secondary" disabled={working || rereading || !gates.writesEnabled} aria-describedby={!link || working || rereading || !gates.writesEnabled ? `${uid}-post-reason-${c.id}` : undefined} onClick={() => { const open = confirming === c.id; setConfirming(open ? null : c.id); if (!open) void populate(c.id); }}>{state === "NOT_SENT" ? "Prepare and post claim to Cin7" : "Retry (confirmed no invoice)"}</Button>
                )}
                {canReconcile(state) && gates.isManager && <Button size="sm" variant="secondary" loading={pendingOf(`post:${c.id}`)} disabled={working} aria-describedby={working ? `${uid}-post-reconcile-reason-${c.id}` : undefined} onClick={() => after(() => reconcileClaimPostingAction(projectId, c.id), `post:${c.id}`, c.id)}>Reconcile with Cin7 (read-only)</Button>}
                {canReconcile(state) && gates.isManager && working && <DisabledReason id={`${uid}-post-reconcile-reason-${c.id}`} className="self-center">Another action is in progress.</DisabledReason>}
                {canSend(state) && gates.isManager && !link && <DisabledReason id={`${uid}-post-reason-${c.id}`} className="self-center">Posting needs a linked Cin7 Sales Order. Create or link it above first.</DisabledReason>}
                {canSend(state) && gates.isManager && link && (working || rereading || !gates.writesEnabled) && (
                  <DisabledReason id={`${uid}-post-reason-${c.id}`} className="self-center">{[!gates.writesEnabled && "Posting is disabled: Cin7 writes are switched off for this organisation.", working && "Another action is in progress.", rereading && "The Cin7 status is being re-read."].filter(Boolean).join(" ")}</DisabledReason>
                )}
                {!gates.isManager && <DisabledReason id={`${uid}-post-reason-${c.id}`} className="self-center">Only a manager can post to Cin7.</DisabledReason>}
              </div>
              {gates.isManager && (state === "CREATED" || state === "RECONCILED" || state === "FAILED_UNCERTAIN") && p?.last_error_code !== "INVOICE_VOIDED" && (
                <VoidRecovery what="invoice" disabled={working} loading={pendingOf(`post:${c.id}`)} onRecord={(reason) => after(() => recordVoidedInvoiceAction(projectId, c.id, reason), `post:${c.id}`, c.id)} />
              )}
              <Feedback k={`post:${c.id}`} />

              {confirming === c.id && link && (
                <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-4">
                  <p className="font-semibold text-amber-900">Proposed invoice — review, then confirm. This creates a real invoice in Cin7.</p>
                  {(() => {
                    const pr = prep[c.id];
                    if (!pr || pr.busy) return <p className="mt-2 text-sm text-slate-600">Populating products from the project and Cin7…</p>;
                    if (pr.error || !pr.data) return <div className="mt-2"><Alert tone="danger">{pr.error}</Alert></div>;
                    const pp = pr.data.proposal;
                    const over = pp.lines.some((l) => (Number(qty[c.id]?.[l.sku]) || 0) > (l.eligible ?? 0));
                    return (
                      <div className="mt-2 space-y-3 text-sm">
                        <div className="flex flex-wrap items-center gap-3">
                          <Button size="sm" variant="secondary" disabled={working} onClick={() => populate(c.id)}>Populate Products from Project</Button>
                          <span className="text-xs text-slate-600">Prepared {new Date(pr.data.preparedAt).toLocaleTimeString()} from Cin7 (shipments, invoices) and the approved scope. A proposal only: nothing is posted until you confirm.</span>
                        </div>
                        <div>
                          <p className="font-medium text-slate-900">Commercial charges (carry the whole invoice value)</p>
                          <ul className="mt-1">{pp.charges.map((ch) => <li key={ch.stageName} className="flex justify-between gap-6"><span>{ch.stageName}</span><span className="tabular-nums">{formatCents(ch.amountCents)} + VAT {formatCents(ch.taxCents)}</span></li>)}
                            <li className="flex justify-between gap-6 border-t border-amber-200 pt-1 font-semibold"><span>Invoice total</span><span className="tabular-nums">{formatCents(pp.totalCents)}</span></li></ul>
                        </div>
                        <div>
                          <p className="font-medium text-slate-900">Physical product lines (always R0; quantity only)</p>
                          {pp.lines.length > 1 && (
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                              <Button size="sm" variant="secondary" disabled={working} onClick={() => applySel(c.id, selectAllEligible(pp.lines))}>Select all eligible</Button>
                              <Button size="sm" variant="secondary" disabled={working} onClick={() => applySel(c.id, populateEligible(pp.lines, selOf(c.id)))}>Populate eligible quantities</Button>
                              <Button size="sm" variant="ghost" disabled={working} onClick={() => applySel(c.id, clearSelection(pp.lines))}>Clear selection</Button>
                              <label className="flex items-center gap-1"><input type="checkbox" checked={!!onlySelected[c.id]} onChange={(e) => setOnlySelected((m) => ({ ...m, [c.id]: e.target.checked }))} /> Show selected only</label>
                              <span className="text-slate-600">{selOf(c.id).selected.size} of {pp.lines.length} selected</span>
                            </div>
                          )}
                          {pp.lines.length === 0 ? <p className="text-slate-600">The Cin7 Sale has no product lines.</p> : (
                            <table className="mt-1 min-w-full text-xs">
                              <thead><tr className="text-left text-slate-600"><th scope="col" className="pr-3">SKU</th><th scope="col" className="pr-3 text-right">Ordered</th><th scope="col" className="pr-3 text-right">Invoiced</th><th scope="col" className="pr-3 text-right">Shipped</th><th scope="col" className="pr-3 text-right">Remaining</th><th scope="col" className="pr-3 text-right">Eligible</th><th scope="col" className="pr-3">Invoice qty</th><th scope="col">Why</th></tr></thead>
                              <tbody>{visibleLines(pp.lines, selOf(c.id), !!onlySelected[c.id]).map((l) => (
                                <tr key={l.sku} className="align-top"><td className="pr-3 font-mono"><label className="flex items-center gap-1"><input type="checkbox" aria-label={`Select ${l.sku}`} disabled={l.status === "UNKNOWN" || l.status === "EXCLUDED"} checked={(picked[c.id] ?? []).includes(l.sku)} onChange={(e) => applySel(c.id, toggleLine(pp.lines, selOf(c.id), l.sku, e.target.checked))} />{l.sku}</label></td>
                                  {[l.ordered, l.invoiced, l.shipped, l.remainingToInvoice, l.eligible].map((v, i) => <td key={i} className="pr-3 text-right tabular-nums">{v === null ? "?" : v}</td>)}
                                  <td className="pr-3"><input aria-label={`Invoice quantity for ${l.sku}`} className="h-7 w-20 rounded border border-slate-300 px-2 tabular-nums" value={qty[c.id]?.[l.sku] ?? "0"} disabled={l.status === "UNKNOWN"} onChange={(e) => { const cur = selOf(c.id); const sel = new Set(cur.selected); if (Number(e.target.value) > 0) sel.add(l.sku); else sel.delete(l.sku); applySel(c.id, { selected: sel, qty: { ...cur.qty, [l.sku]: e.target.value } }); }} /></td>
                                  <td className="text-slate-600">{l.reasons.join(" ") || (l.status === "PROPOSED" ? "Dispatched and not yet invoiced." : "")}</td></tr>
                              ))}</tbody>
                            </table>
                          )}
                          {pp.notes.map((n) => <p key={n} className="mt-1 text-xs text-slate-600">{n}</p>)}
                          {pr.data.scopeBlockers.length > 0 && <p className="mt-1 text-xs text-amber-800">Scope items still unresolved: {pr.data.scopeBlockers.join(" | ")}</p>}
                          {over && (
                            <label className="mt-2 flex flex-col gap-1"><span className="text-xs font-medium text-amber-900">A quantity above what has been dispatched needs a reason (contractual early invoicing)</span>
                              <input className="h-8 rounded border border-slate-300 px-2" value={early[c.id] ?? ""} onChange={(e) => setEarly((m) => ({ ...m, [c.id]: e.target.value }))} /></label>
                          )}

                        </div>
                      </div>
                    );
                  })()}
                  <dl className="mt-2 grid gap-x-8 gap-y-1 sm:grid-cols-2">
                    {[["Project", `${view.project.project_reference} — ${view.project.name}`], ["Claim", c.claim_number], ["Cin7 Sale", link.cin7_sale_number ?? link.cin7_sale_id], ["Memo / reference", memo], ["Ex VAT", formatCents(c.subtotal_cents)], ["VAT", formatCents(c.tax_cents)], ["Total", formatCents(c.total_cents)]].map(([k, v]) => (
                      <div key={k}><dt className="text-xs text-amber-800">{k}</dt><dd className="break-all font-medium text-slate-900">{v}</dd></div>
                    ))}
                  </dl>
                  <div className="mt-3">
                    {rereading && <Alert tone="warning">{checking ? "Checking the current Cin7 status. Posting stays disabled until it has been re-read." : "The outcome of the last request could not be confirmed and the status could not be re-read. Reload the page. Posting stays disabled until the status has been read."}</Alert>}
                  </div>
                  <div className="mt-3 flex gap-2">
                    <Button loading={pendingOf(`post:${c.id}`)} disabled={working || !prep[c.id]?.data || rereading} aria-describedby={!prep[c.id]?.data || rereading ? `${uid}-post-confirm-reason-${c.id}` : undefined} onClick={() => after(() => postClaimToCin7Action(projectId, c.id, POST_CONFIRMATION_TEXT, { lines: selectionToQuantities(prep[c.id]?.data?.proposal.lines ?? [], selOf(c.id)), earlyReason: early[c.id] }), `post:${c.id}`, c.id, OP.createInvoice).then((ok) => { if (ok) setConfirming(null); })}>{POST_CONFIRMATION_TEXT}</Button>
                    <Button variant="ghost" onClick={() => setConfirming(null)}>Cancel</Button>
                  </div>
                  {(!prep[c.id]?.data || rereading) && <DisabledReason id={`${uid}-post-confirm-reason-${c.id}`} className="mt-2">{rereading ? "Posting is disabled until the Cin7 status has been re-read." : prep[c.id]?.error ? "Posting is disabled because the proposed invoice could not be prepared. Use Populate Products from Project once the problem is fixed." : "Posting is disabled until the proposed invoice has been prepared."}</DisabledReason>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}
