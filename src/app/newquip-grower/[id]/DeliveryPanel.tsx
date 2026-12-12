"use client";

import { DetailList } from "@/components/ui/DetailList";
import { PendingNotice } from "@/components/ui/action-feedback";
import { OP } from "@/components/ui/operation-labels";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Status, statusText } from "@/components/ui/Status";
import { Button } from "@/components/ui/Button";
import { Section } from "@/components/ui/Section";
import { formatSast } from "@/lib/approvals/time";
import { refreshApprovedBillingAddressAction } from "../customer-actions";
import { extendQuoteValidityAction } from "../governance-actions";
import { getQuoteDocumentsAction, issueQuoteDocumentAction, sendTestPdfToRepAction, sendTestQuotationToCustomerAction, type QuoteDocumentsView } from "../document-actions";
import { seedFresh, type BundleSeed } from "./bundle-seed";
import { getQuoteDeliveryAction, retryQuoteSendAction, sendQuoteToCustomerAction, type DeliveryView } from "../delivery-actions";
import { gateOf, type DeliveryGate } from "./delivery-gate";
import { resolveScheduleChoice, type ScheduleChoice } from "@/newquip/quote/billing-schedule";
import { DisabledReason } from "@/components/ApprovalDisabledReason";
import { ScheduleChooser } from "./ScheduleChooser";
import { BTN, CustomerAcceptanceSection, CustomerDeliveryDisabled } from "./HandoverSections";
import { acceptanceStatusText, deliveryControls, deliveryStatus, GENERATE_LABEL, sendRoleGuidance } from "@/newquip/quote/handover-controls";
import { AuditDetails } from "./AuditDetails";
import { createPortal } from "react-dom";
import { firstCommercialBlocker } from "@/newquip/quote/handover-status";
import { HandoverStatusCard } from "./HandoverStatusCard";
import { approveCommercialReadinessAction } from "../governance-actions";

// The customer-facing half of an APPROVED quotation: issue the PDF, review it, send it (Rep), then record the customer's response. Manager approval authorises issue;
// it is NOT customer acceptance. "Accepted by the email provider" means the provider took the message - it is not proof that the customer received it. Nothing here
// touches Cin7. The server re-checks every permission, the organisation and the approved revision on each action.
const inputCls = "h-9 rounded-md border border-slate-300 bg-white px-2 text-sm";
const SEND_LABEL: Record<string, string> = { ACCEPTED: "Accepted by the email provider (not proof of inbox delivery)", FAILED: "Failed", SUPPRESSED: "Not sent: recipient not permitted from this environment", QUEUED: "Queued / outcome unconfirmed" };
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);

export type { DeliveryGate } from "./delivery-gate";

/** Stage 4 (Customer Quotation): the Final quotation, Customer delivery and Customer acceptance sections. Both halves stay mounted. The same data and server actions as before serve them. */
export function DeliveryPanel({ quoteId, contractCents, onGate, seed, onSeedUsed, viewerIsRep, onOpenAcceptance, refreshKey , viewer, onGoPhase, onResolved, cardSlot }: { /** Where to show the handover status card: undefined = inline (default); an element = portal into it (directly under the page header); null = that slot is not mounted yet. */ cardSlot?: HTMLElement | null; /** The signed-in roles that decide who can act on each blocker. */ viewer?: { estimator: boolean; manager: boolean }; /** Go to the phase that resolves a blocker. */ onGoPhase?: (phase: 1 | 2 | 3) => void; /** A blocker was resolved here (for example a Manager approval): the page refreshes everything that reads readiness. */ onResolved?: () => void; /** Bumped by the page when something this panel depends on changed elsewhere (e.g. Company details approved): the blockers and Generate state are re-read at once. */ refreshKey?: number; /** The opening page bundle (see bundle-seed.ts): used once, only while fresh, so the panel does not read what the page just read. */ seed?: BundleSeed | null; /** Called once when the panel has taken the seed, so a later remount reads afresh. */ onSeedUsed?: () => void; quoteId: string; contractCents: number; onGate: (g: DeliveryGate) => void; section?: "quotation"; /** The viewer holds the Rep role (the server decides; this only words the reason beside a disabled Send). */ viewerIsRep?: boolean; /** Opens the Customer acceptance step (stage 5). */ onOpenAcceptance?: () => void }) {
  const [init] = useState(() => (seed && seedFresh(seed) && seed.documents?.ok && seed.documents.data && seed.delivery?.ok && seed.delivery.data ? { docs: seed.documents.data, d: seed.delivery.data } : null));
  const seededOnce = useRef(false);
  const [docs, setDocs] = useState<QuoteDocumentsView | null>(init?.docs ?? null);
  const [d, setD] = useState<DeliveryView | null>(init?.d ?? null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null); // UX-007: the operation in flight, by its label (null when idle)
  const inFlight = useRef(false);
  const [choice, setChoice] = useState<ScheduleChoice | undefined>(undefined);
  const [extension, setExtension] = useState({ until: "", reason: "" });
  const [to, setTo] = useState(init?.d.defaultTo ?? ""); const [cc, setCc] = useState(""); const [message, setMessage] = useState(""); const [reviewed, setReviewed] = useState(false);
  const [key, setKey] = useState(newKey); const [altReason, setAltReason] = useState(""); const [resendOf, setResendOf] = useState<string | null>(null); const [resendReason, setResendReason] = useState("");

  const reload = useCallback(async () => {
    const [a, b] = await Promise.all([getQuoteDocumentsAction(quoteId), getQuoteDeliveryAction(quoteId)]);
    if (a.ok && a.data) setDocs(a.data); else setErr(a.error ?? "Could not load documents.");
    if (b.ok && b.data) { setD(b.data); const g = gateOf(b.data); const open = a.ok && a.data?.handover ? a.data.handover.blockers.filter((x) => !x.id.startsWith("customer:")).length > 0 : undefined; onGate(open === undefined ? g : { ...g, blocked: open && !g.emailSent && !g.accepted, blockedBy: open && !g.emailSent && !g.accepted ? firstCommercialBlocker(a.data?.handover) : null }); if (!to && b.data.defaultTo) setTo(b.data.defaultTo); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteId, onGate]);
  useEffect(() => {
    let live = true;
    if (init && !seededOnce.current) { seededOnce.current = true; onSeedUsed?.(); return () => { live = false; }; } // seeded by the page's opening read: nothing to fetch now
    void (async () => { if (live) await reload(); })();
    return () => { live = false; };
  }, [reload, init, onSeedUsed]);
  // A blocker may be resolved by someone else (a Manager approving, an Estimator correcting a cost): re-read when this screen is looked at again, so the status is not stale.
  useEffect(() => { const again = () => { if (document.visibilityState === "visible" && !inFlight.current) void reload(); }; document.addEventListener("visibilitychange", again); window.addEventListener("focus", again); return () => { document.removeEventListener("visibilitychange", again); window.removeEventListener("focus", again); }; }, [reload]);
  // The page's status tiles must agree with the blockers listed here, also when this panel was seeded (no reload ran).
  useEffect(() => {
    if (!docs || !d || !docs.available || !d.available) return;
    const g = gateOf(d); const open = (docs.handover?.blockers ?? []).some((x) => !x.id.startsWith("customer:"));
    onGate({ ...g, blocked: open && !g.emailSent && !g.accepted, blockedBy: open && !g.emailSent && !g.accepted ? firstCommercialBlocker(docs.handover) : null });
  }, [docs, d, onGate]);
  const lastRefresh = useRef(refreshKey);
  useEffect(() => { if (refreshKey !== lastRefresh.current) { lastRefresh.current = refreshKey; void reload(); } }, [refreshKey, reload]);

  // An approved quotation's customer is locked, but its BILLING ADDRESS may be re-read from Cin7 (read-only GET; only the address is stored; audited). Shown only beside the missing-address blocker.
  const refreshAddress = async () => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy("Checking Cin7 for the billing address…"); setErr(null); setNote(null);
    try {
      const r = await refreshApprovedBillingAddressAction(quoteId, true);
      if (r.ok && r.data) { setNote(r.data.preview.applied ? "The billing address was updated from Cin7. Nothing else on the quotation changed." : "Cin7 still has no billing address for this customer. Add a Billing address in Cin7, then check again."); await reload(); }
      else setErr(r.error ?? "Could not check Cin7. Nothing was changed.");
    } catch { setErr("Could not check Cin7. Nothing was changed."); }
    finally { inFlight.current = false; setBusy(null); }
  };

  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>, done: string, label: string, lost: string = "We could not confirm whether this completed. The latest status is shown below: check it before trying again.") => {
    if (inFlight.current) return; // a second click in the same tick (before React re-renders) is a no-op: the guard is a ref, not state
    inFlight.current = true;
    setBusy(label); setErr(null); setNote(null);
    try { const r = await fn(); if (r.ok) { setNote(done); await reload(); } else setErr(r.error ?? "The action failed. Nothing was changed."); }
    catch { setErr(lost); try { await reload(); } catch { /* the message above already says the state is unconfirmed */ } }
    finally { inFlight.current = false; setBusy(null); }
  };

  if (!docs || !d) return <Section title="Final quotation" headingLevel={3} className="mt-4">{err ? <p className="mt-2 text-sm text-slate-600">{err}</p> : <PendingNotice label="Loading the quotation PDF and send history…" />}</Section>;
  if (!docs.available || !d.available) return <Section title={"Customer quotation"} headingLevel={3} className="mt-4"><Alert tone="info">Sending is not available yet.</Alert></Section>;
  const latest = docs.documents.find((x) => x.id === d.latestDocumentId) ?? docs.documents[0]; // the one the status above is about
  const split = (s: string) => s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
  const altNeeded = d.policy.production ? [...split(to), ...split(cc)].filter((a) => !d.contactEmails.includes(a.toLowerCase())) : [];
  const emailSent = !!latest && gateOf(d).emailSent === true;
  const ctl = deliveryControls({
    hasDocument: !!latest, canIssue: docs.canIssue && !d.accepted, blockers: docs.blockers, scheduleValid: resolveScheduleChoice(choice).ok, canSend: d.canSend, viewerIsRep, expired: d.validity?.expired, accepted: d.accepted,
    emailSent, busy: busy !== null, reviewed, hasRecipient: split(to).length > 0, altReasonOk: altNeeded.length === 0 || altReason.trim().length >= 5, resending: !!resendOf, resendReasonOk: resendReason.trim().length >= 3,
  });
  const dStatus0 = deliveryStatus({ hasDocument: !!latest, emailSent, readyToSend: ctl.readyToSend, expired: d.validity?.expired, accepted: d.accepted });
  const anyOpenBlocker = !emailSent && !d.accepted && (docs.handover?.blockers ?? []).some((b) => !b.id.startsWith("customer:"));
  const dStatus = anyOpenBlocker && dStatus0.text === "Ready to send" ? { text: "Blocked", tone: "warning" as const } : dStatus0; // never "Ready to send" beside a disabled Send
  const acceptanceText = acceptanceStatusText({ hasDocument: !!latest, emailSent, status: d.status, statusLabel: d.statusLabel });
  // The latest send attempt of the latest document: a FAILED or SUPPRESSED one stays visible here until a later send succeeds. It never changes the status (the server derives "sent" only from an ACCEPTED send).
  const lastSend = latest ? [...d.sends].filter((s) => s.documentId === latest.id).sort((x, y) => (x.at < y.at ? 1 : -1))[0] : undefined;
  const lastSendFailed = !emailSent && !!lastSend && (lastSend.status === "FAILED" || lastSend.status === "SUPPRESSED");
  const sendLabel = resendOf ? "Send again" : "Send to customer";
  const viewerRoles = { rep: !!viewerIsRep, estimator: !!viewer?.estimator, manager: !!viewer?.manager };
  const hb = docs.handover?.blockers ?? [];
  const generateReason = ctl.generate.reason && !ctl.generate.enabled && hb.length > 0 ? `Blocked: ${hb[0].text}${hb.length > 1 ? ` (and ${hb.length - 1} more)` : ""}. ${hb[0].owner === "Manager" ? "A Manager" : hb[0].owner === "Estimator" ? "The Estimator" : "The Rep"} acts next.` : ctl.generate.reason;
  // Sending is refused by the server while the quotation is not commercially ready (the same rule as generating): show it disabled with the blocker and its owner beside it.
  const sendBlockers = !emailSent && !d.accepted ? hb.filter((b) => !b.id.startsWith("customer:")) : [];
  const ownerPhrase = (o: string) => (o === "Manager" ? "A Manager" : o === "Estimator" ? "The Estimator" : "The Rep");
  const sendBlockedReason = sendBlockers.length > 0 ? `Blocked: ${sendBlockers[0].text}${sendBlockers.length > 1 ? ` (and ${sendBlockers.length - 1} more)` : ""}. ${ownerPhrase(sendBlockers[0].owner)} acts next.` : undefined;
  const sendEnabled = ctl.send.enabled && sendBlockers.length === 0;
  const lastAccepted = latest ? [...d.sends].filter((x) => x.documentId === latest.id && x.status === "ACCEPTED").sort((x, y) => (x.at < y.at ? 1 : -1))[0] : undefined;
  const delivered = emailSent && !resendOf && !!lastAccepted; // a successful send: the form gives way to the result and the next step
  const showSend = !delivered && !(viewerIsRep === false && !d.canSend); // the send belongs to the Rep (or whoever the server allows); other roles are told who sends
  const sendReason = sendBlockedReason ?? ctl.send.reason;
  const approveProvisional = () => void run(async () => { const r = await approveCommercialReadinessAction(quoteId, docs.handover?.approvable ?? []); if (r.ok) onResolved?.(); return r; }, "Approved. The status below is up to date.", "Approving the provisional values");
  const doSend = () => void run(async () => {
    if (!latest) return { ok: false, error: "There is no final quotation to send." };
    const r = await sendQuoteToCustomerAction(quoteId, { documentId: latest.id, to: split(to), cc: split(cc), message, idempotencyKey: key, alternativeReason: altNeeded.length ? altReason : undefined, resendOfId: resendOf ?? undefined, resendReason: resendOf ? resendReason : undefined });
    if (r.ok && r.data) {
      setKey(newKey()); setResendOf(null); setResendReason(""); setReviewed(false);
      // The send is always RECORDED, but a recorded FAILED / SUPPRESSED send is not "sent": say so plainly instead of a success note.
      if (r.data.status === "FAILED") { await reload(); return { ok: false, error: "The email was NOT sent: the email provider or its settings refused it. It is recorded as FAILED in the history below; fix the cause and use Retry." }; }
      if (r.data.status === "SUPPRESSED") { await reload(); return { ok: false, error: "Not sent: no recipient is on the allowed list for this environment. It is recorded as SUPPRESSED in the history below." }; }
    }
    return r.ok && r.data ? { ok: true } : r;
  }, "Sent: the email provider accepted it (this is not proof of inbox delivery). See the history below.", OP.sendCustomerEmail, "We could not confirm whether the email was sent. Check the send history below before sending again: it may already have gone.");
  const statusCard = <HandoverStatusCard handover={docs.handover} plainBlockers={docs.blockers} hasDocument={!!latest} emailSent={emailSent} accepted={d.accepted} expired={d.validity?.expired} canSend={d.canSend} viewer={viewerRoles} busy={busy !== null} onGoPhase={onGoPhase} onApprove={viewerRoles.manager ? approveProvisional : undefined} onRefreshAddress={() => void refreshAddress()} />;
  return (
    <div className="mt-4 space-y-6" data-testid="delivery-panel">
      {err && <Alert tone="danger"><span data-testid="delivery-error">{err}</span></Alert>}
      {!err && lastSendFailed && lastSend && <Alert tone="danger"><span data-testid="send-failed-alert">{lastSend.status === "SUPPRESSED" ? "The last send was not sent: no recipient is on the allowed list for this environment." : `The last send failed${lastSend.error ? `: ${lastSend.error}` : "."}`} The quotation has NOT been sent to the customer. Use Retry in the history below.</span></Alert>}
      {note && <Alert tone="success">{note}</Alert>}
      {busy && <PendingNotice label={busy} />}

      {/* ───── Lead: can the final quotation be generated or sent? Each blocker once, its owner and where it is resolved ───── */}
      {cardSlot === undefined ? statusCard : cardSlot ? createPortal(statusCard, cardSlot) : null}

      {/* ───── Customer delivery: the send group sits first so the action is at the point of decision ───── */}
      {latest && (<div id="delivery-actions" tabIndex={-1} className="scroll-mt-4 outline-none" data-testid="delivery-actions"><Section title="Customer delivery" headingLevel={3} testId="customer-delivery"actions={dStatus.text === "Blocked" ? undefined : <span data-testid="delivery-status"><Status tone={dStatus.tone}>{dStatus.text}</Status></span>}>
        {d.validity && (
          <div className="space-y-1 text-sm" data-testid="quote-validity">
            <p>Valid until {d.validity.until} {d.validity.expired && <Status tone="danger">Expired</Status>}</p>
            {d.validity.extensions.map((x) => <p key={x.at} className="text-xs text-slate-600">Extended to {x.until} by {x.by}, {formatSast(x.at)}: {x.reason}</p>)}
            {d.validity.canExtend && (
              <div className="flex flex-wrap items-end gap-2">
                <input type="date" aria-label="New valid-until date" className={inputCls} value={extension.until} onChange={(e) => setExtension({ ...extension, until: e.target.value })} />
                <input aria-label="Reason for the extension" placeholder="Reason" className={`${inputCls} w-72 max-w-full`} value={extension.reason} onChange={(e) => setExtension({ ...extension, reason: e.target.value })} />
                <Button type="button" variant="secondary" className="min-h-11" disabled={busy !== null || !extension.until || extension.reason.trim().length < 5} onClick={() => void run(() => extendQuoteValidityAction(quoteId, extension), "Validity extended.", "Extending validity…")}>Extend validity</Button>
              </div>
            )}
          </div>
        )}
        {delivered && lastAccepted && (
          <div className="mt-2 rounded-md border border-green-300 bg-green-50 p-3 text-sm" role="status" data-testid="delivery-result">
            <p className="font-semibold text-slate-900">Sent to {lastAccepted.to.join(", ")} on {formatSast(lastAccepted.at)}, by {lastAccepted.sentBy}.</p>
            <p className="mt-0.5 text-slate-800">Awaiting the customer&apos;s response. The email provider accepted it; that is not proof of inbox delivery.</p>
            <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
              {onOpenAcceptance && <Button type="button" variant="primary" className={BTN} data-testid="delivery-next-record-response" onClick={onOpenAcceptance}>Record the customer&apos;s response</Button>}
          <a className="inline-flex min-h-11 w-full items-center justify-center rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:border-slate-400 hover:bg-slate-50 sm:w-auto" data-testid="download-final-quotation" href={`/api/newquip-quote-documents/${latest.id}`} target="_blank" rel="noreferrer">Download final quotation</a>
              {d.canSend && <Button type="button" variant="secondary" className={BTN} data-testid="delivery-send-again" onClick={() => { setResendOf(lastAccepted.id); setKey(newKey()); setReviewed(false); }}>Send again…</Button>}
            </div>
          </div>
        )}
        {showSend && (<>
        {d.canSend && (
          <div className="mt-2 space-y-2">
            <div className="flex flex-wrap gap-2">
              <label className="flex min-w-0 flex-col gap-1 text-sm"><span className="font-medium text-slate-700">To (confirm the customer&apos;s address)</span><input className={`${inputCls} w-80 max-w-full`} value={to} onChange={(e) => setTo(e.target.value)} /></label>
              <label className="flex min-w-0 flex-col gap-1 text-sm"><span className="font-medium text-slate-700">CC (optional)</span><input className={`${inputCls} w-80 max-w-full`} value={cc} onChange={(e) => setCc(e.target.value)} /></label>
            </div>
            <label className="flex flex-col gap-1 text-sm"><span className="font-medium text-slate-700">Message</span><textarea className="min-h-20 rounded-md border border-slate-300 p-2 text-sm" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Optional. Do not mention costs or margins." /></label>
            {resendOf && <label className="flex flex-col gap-1 text-sm"><span className="font-medium text-slate-700">Reason for sending again</span><input className={`${inputCls} w-full`} value={resendReason} onChange={(e) => setResendReason(e.target.value)} /></label>}
            {altNeeded.length > 0 && <label className="flex flex-col gap-1 text-sm"><span className="font-medium text-amber-800">{altNeeded.join(", ")} {altNeeded.length === 1 ? "is" : "are"} not a Cin7 contact of this customer. Reason for approving {altNeeded.length === 1 ? "this address" : "these addresses"} (audited)</span><input className={`${inputCls} w-full`} value={altReason} onChange={(e) => setAltReason(e.target.value)} /></label>}
            <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} /> I have opened and reviewed the PDF, and these are the right recipients.</label>
          </div>
        )}
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <Button type="button" variant="primary" className={BTN} data-testid="send-to-customer" loading={busy === OP.sendCustomerEmail} aria-describedby={sendReason && sendReason !== sendRoleGuidance(viewerIsRep) ? "send-customer-why" : "send-role-guidance"} disabled={busy !== null || !sendEnabled} onClick={doSend}>{sendLabel}</Button>
          <a className="inline-flex min-h-11 w-full items-center justify-center rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:border-slate-400 hover:bg-slate-50 sm:w-auto" data-testid="download-final-quotation" href={`/api/newquip-quote-documents/${latest.id}`} target="_blank" rel="noreferrer">Download final quotation</a>
        </div>
        <p className="mt-2 text-sm text-slate-700" id="send-role-guidance" data-testid="send-role-guidance">{sendRoleGuidance(viewerIsRep)}</p>
        </>)}
        {!delivered && !showSend && (<div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center"><p className="text-sm text-slate-700" data-testid="send-role-guidance">{sendRoleGuidance(viewerIsRep)}</p>
          <a className="inline-flex min-h-11 w-full items-center justify-center rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:border-slate-400 hover:bg-slate-50 sm:w-auto" data-testid="download-final-quotation" href={`/api/newquip-quote-documents/${latest.id}`} target="_blank" rel="noreferrer">Download final quotation</a>
</div>)}
        {showSend && sendReason && sendReason !== sendRoleGuidance(viewerIsRep) && <div className="mt-1"><DisabledReason id="send-customer-why">{sendReason}</DisabledReason></div>}
        {d.policy.restricted && <Alert tone="info">Preview environment: only {d.policy.allowlist.join(", ")} will be emailed. Any other address is recorded as not sent, never redirected. Subjects are marked [PREVIEW].</Alert>}
        {!d.policy.emailConfigured && <Alert tone="warning">Email is not configured in this environment.</Alert>}
        {d.policy.productionEmailOff && <Alert tone="warning">Production email is switched off: nothing can be sent to customers from here yet.</Alert>}
        {d.sends.length > 0 && (
          <ul className="mt-3 divide-y rounded-md border border-slate-200 text-sm" data-testid="send-history">
            {d.sends.map((s) => (
              <li key={s.id} className="space-y-1 p-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-x-3"><Status tone={s.status === "ACCEPTED" ? "success" : s.status === "FAILED" ? "danger" : "warning"}>{statusText(s.status)}</Status><span>{SEND_LABEL[s.status]}</span><span>{formatSast(s.at)}</span><span>by {s.sentBy}</span></span>
                  <span className="flex gap-2">
                    {s.status === "FAILED" && d.canSend && <Button type="button" variant="secondary" className="min-h-11" loading={busy === OP.retryCustomerEmail} disabled={busy !== null} onClick={() => void run(() => retryQuoteSendAction(quoteId, s.id), "Retry recorded.", OP.retryCustomerEmail, "We could not confirm whether the retry was sent. Check the send history below before retrying again.")}>Retry</Button>}
                    {s.status === "ACCEPTED" && d.canSend && <Button type="button" variant="secondary" className="min-h-11" onClick={() => { setResendOf(s.id); setKey(newKey()); setReviewed(false); }}>Send again…</Button>}
                  </span>
                </div>
                <DetailList className="text-xs" labelWidth="9rem" rows={[
                  { label: "To", value: s.to.join(", ") },
                  { label: "CC", value: s.cc.length ? s.cc.join(", ") : null },
                  { label: "Not sent to", value: s.suppressed.length ? s.suppressed.join(", ") : null },
                  { label: "Approved non-contact recipients", value: s.alternatives.length ? `${s.alternatives.join(", ")} (reason: ${s.alternativeReason})` : null },
                  { label: "Error", value: s.error || null },
                  { label: "Re-send reason", value: s.resendReason || null },
                ]} />
              </li>
            ))}
          </ul>
        )}
      </Section></div>)}

      {/* ───── Final quotation ───── */}
      <Section title={latest ? "Final quotation ready" : "Final quotation required"} headingLevel={3} testId="final-quotation-card" actions={latest ? <Status tone="success">Quotation PDF available</Status> : undefined}>
        <p className="text-sm text-slate-700">{latest ? "Quotation PDF available. Manager approval is not customer acceptance: a Project needs recorded acceptance." : "Generate the final quotation to enable sending it to the customer."}</p>
        {docs.previewAvailable && (
          <Alert tone="info">
            <p data-testid="test-preview-note"><strong>TEST-ONLY preview.</strong> The PDF below uses the current demonstration company details and is watermarked &quot;TEST ONLY – NOT FOR CUSTOMER ISSUE&quot;. It is not an issued quotation: it is not stored, cannot be sent, cannot be accepted by a customer and cannot start a live project. Issuing a customer PDF still needs real company details.</p>
            <a className="mt-1 inline-block text-primary underline" data-testid="test-preview-link" href={`/api/newquip-quote-preview/${quoteId}`} target="_blank" rel="noreferrer">Open TEST-ONLY preview PDF</a>
            {docs.testEmailAvailable && (
              <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                <Button type="button" variant="secondary" className={BTN} data-testid="send-test-pdf-to-rep" loading={busy === "Sending the test PDF"} disabled={busy !== null}
                  onClick={() => void run(() => sendTestPdfToRepAction(quoteId), "TEST-ONLY PDF emailed to the assigned Rep. It was not issued or sent to a customer.", "Sending the test PDF")}>
                  Send test PDF to Rep
                </Button>
                <Button type="button" variant="secondary" className={BTN} data-testid="send-test-quotation-to-customer" loading={busy === "Sending the TEST quotation to the test customer"} disabled={busy !== null}
                  onClick={() => void run(() => sendTestQuotationToCustomerAction(quoteId), "TEST quotation sent to the test customer mailbox with Accept / Decline links. It is a UAT test document, not a commercial quotation.", "Sending the TEST quotation to the test customer")}>
                  Send TEST quotation to customer
                </Button>
                <span className="text-xs text-slate-600">UAT only. Emails the watermarked PDF to the quotation&apos;s Rep; nothing is issued or sent to a customer.</span>
              </div>
            )}
          </Alert>
        )}
        {docs.documents.length > 0 && (
          <ul className="mt-3 divide-y rounded-md border border-slate-200 text-sm">
            {docs.documents.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 p-2">
                <DetailList className="min-w-0 flex-1" labelWidth="7rem" rows={[{ label: "Revision", value: `${x.revision} (version ${x.version})` }, { label: "Issued", value: formatSast(x.issuedAt) }, { label: "Issued by", value: x.issuedBy }, { label: "Size", value: `${(x.byteSize / 1024).toFixed(0)} KB` }]} />
                <a className="text-primary underline" href={`/api/newquip-quote-documents/${x.id}`} target="_blank" rel="noreferrer">Open PDF</a>
                <AuditDetails testId={`audit-details-${x.id}`} label={`Audit details for revision ${x.revision}, version ${x.version}`} className="w-full text-xs text-slate-600"><p>Issued PDF fingerprint: sha256 {x.contentHash.slice(0, 12)}…</p></AuditDetails>
              </li>
            ))}
          </ul>
        )}
        {!d.accepted && (!latest || docs.canIssue) && (
          <div className="mt-3 space-y-2">
            {docs.canIssue && d.requiresAcceptance && <p className="text-xs text-slate-600">The billing schedule you choose here is printed on the quotation and is the one the Project will use once the customer accepts.</p>}
            {docs.canIssue && !latest && <ScheduleChooser contractCents={contractCents} onChange={setChoice} />}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Button type="button" variant={latest ? "secondary" : "primary"} className={BTN} data-testid={latest ? "recheck-final-quotation" : "generate-final-quotation"} loading={busy === OP.generatePdf} aria-describedby={ctl.generate.reason ? "generate-why" : undefined} disabled={busy !== null || !ctl.generate.enabled}
                onClick={() => void run(() => issueQuoteDocumentAction(quoteId, choice), latest ? "Checked: the PDF is current (a new version is created only if an input changed)." : "Final quotation generated.", OP.generatePdf)}>
                {latest ? "Re-check / issue a new version if inputs changed" : GENERATE_LABEL}
              </Button>
              <DisabledReason id="generate-why">{generateReason}</DisabledReason>
            </div>
          </div>
        )}
      </Section>

      {/* ───── Customer delivery (a quotation without a document shows the disabled version here) ───── */}
      {!latest && <CustomerDeliveryDisabled />}

      {/* ───── Customer acceptance ───── */}
      {onOpenAcceptance && <CustomerAcceptanceSection text={acceptanceText} onOpen={onOpenAcceptance} />}
    </div>
  );
}
