"use client";

import { PendingNotice } from "@/components/ui/action-feedback";
import { OP } from "@/components/ui/operation-labels";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Status, statusText } from "@/components/ui/Status";
import { Button } from "@/components/ui/Button";
import { Panel, PanelTitle } from "@/components/ui/Panel";
import { formatSast } from "@/lib/approvals/time";
import { refreshApprovedBillingAddressAction } from "../customer-actions";
import { extendQuoteValidityAction } from "../governance-actions";
import { getQuoteDocumentsAction, issueQuoteDocumentAction, sendTestPdfToRepAction, sendTestQuotationToCustomerAction, type QuoteDocumentsView } from "../document-actions";
import { seedFresh, type BundleSeed } from "./bundle-seed";
import { getQuoteDeliveryAction, retryQuoteSendAction, sendQuoteToCustomerAction, type DeliveryView } from "../delivery-actions";
import { resolveScheduleChoice, type ScheduleChoice } from "@/newquip/quote/billing-schedule";
import { DisabledReason } from "@/components/ApprovalDisabledReason";
import { ScheduleChooser } from "./ScheduleChooser";
import { StepPanel } from "@/components/ui/StepRail";
import { AuditDetails } from "./AuditDetails";

// The customer-facing half of an APPROVED quotation: issue the PDF, review it, send it (Rep), then record the customer's response. Manager approval authorises issue;
// it is NOT customer acceptance. "Accepted by the email provider" means the provider took the message - it is not proof that the customer received it. Nothing here
// touches Cin7. The server re-checks every permission, the organisation and the approved revision on each action.
const inputCls = "h-9 rounded-md border border-slate-300 bg-white px-2 text-sm";
const SEND_LABEL: Record<string, string> = { ACCEPTED: "Accepted by the email provider (not proof of inbox delivery)", FAILED: "Failed", SUPPRESSED: "Not sent: recipient not permitted from this environment", QUEUED: "Queued / outcome unconfirmed" };
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** UX-006c: when given, the two halves of the quotation section are the steps of the Stage 4 rail. Both stay MOUNTED; the other is only `hidden`+`inert` (no action or gate changes). */
export interface DeliverySteps { current: "issue" | "send"; showAll: boolean }
function Sec({ steps, id, number, title, children }: { steps?: DeliverySteps; id: "issue" | "send"; number: number; title: string; children: React.ReactNode }) {
  if (!steps) return <>{children}</>;
  return <StepPanel railId="s4" stepId={id} number={number} title={title} current={steps.current === id} showAll={steps.showAll} headingClassName="mt-5">{children}</StepPanel>;
}

export interface DeliveryGate { requires: boolean; accepted: boolean; status: string | null; hasDocument: boolean; evidenceNeeded?: boolean; linkState?: "NONE" | "ACTIVE" | "EXPIRED" | "REVOKED";
  /** An email of the LATEST issued document was actually accepted for sending. A customer response recorded by staff is NOT a send. Absent until the delivery status has been read. */
  emailSent?: boolean }
/** The one place the page's delivery gate is built from the delivery read. `emailSent` comes only from a recorded send of the latest document, never from a recorded response. */
export function gateOf(d: DeliveryView): DeliveryGate {
  return { requires: d.requiresAcceptance, accepted: d.accepted, status: d.status, hasDocument: d.latestDocumentId != null, linkState: d.links.state, evidenceNeeded: d.evidenceNeeded, emailSent: d.sends.some((s) => s.documentId === d.latestDocumentId && s.status === "ACCEPTED") };
}

/** `section`: Stage 4 (Customer Quotation) shows the PDF and the send; Stage 5 (Customer Acceptance) shows the customer's response. The same data and server actions serve both. */
export function DeliveryPanel({ quoteId, contractCents, onGate, section, steps, seed, onSeedUsed }: { /** The opening page bundle (see bundle-seed.ts): used once, only while fresh, so the panel does not read what the page just read. */ seed?: BundleSeed | null; /** Called once when the panel has taken the seed, so a later remount reads afresh. */ onSeedUsed?: () => void; quoteId: string; contractCents: number; onGate: (g: DeliveryGate) => void; section: "quotation"; steps?: DeliverySteps }) {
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
    if (b.ok && b.data) { setD(b.data); onGate(gateOf(b.data)); if (!to && b.data.defaultTo) setTo(b.data.defaultTo); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteId, onGate]);
  useEffect(() => {
    let live = true;
    if (init && !seededOnce.current) { seededOnce.current = true; onSeedUsed?.(); return () => { live = false; }; } // seeded by the page's opening read: nothing to fetch now
    void (async () => { if (live) await reload(); })();
    return () => { live = false; };
  }, [reload, init, onSeedUsed]);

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

  if (!docs || !d) return <Panel><PanelTitle>{section === "quotation" ? "Issue and send the quotation" : "Customer response"}</PanelTitle>{err ? <p className="mt-2 text-sm text-slate-600">{err}</p> : <PendingNotice label={section === "quotation" ? "Loading the quotation PDF and send history…" : OP.loadCustomerResponse} />}</Panel>;
  if (!docs.available || !d.available) return <Panel><PanelTitle>Customer quotation</PanelTitle><Alert tone="info">Sending is not available yet.</Alert></Panel>;
  const latest = docs.documents.find((x) => x.id === d.latestDocumentId) ?? docs.documents[0]; // the one the status above is about
  const split = (s: string) => s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
  const altNeeded = d.policy.production ? [...split(to), ...split(cc)].filter((a) => !d.contactEmails.includes(a.toLowerCase())) : [];
  const sendWhy = busy ? "Another action is in progress. Please wait."
    : !reviewed ? "Tick the box confirming you opened the PDF and the recipients are right."
    : split(to).length === 0 ? "Enter at least one recipient in To."
    : altNeeded.length > 0 && altReason.trim().length < 5 ? "Give a reason (at least 5 characters) for using an address that is not a Cin7 contact."
    : !!resendOf && resendReason.trim().length < 3 ? "Give a reason (at least 3 characters) for sending again."
    : undefined;
  const statusTone = d.status === "CUSTOMER_ACCEPTED" ? "success" : d.status === "CUSTOMER_DECLINED" || d.status === "CHANGES_REQUESTED" ? "warning" : "neutral";
  return (
    <Panel>
      <div className="flex items-center gap-2"><PanelTitle>{section === "quotation" ? "Issue and send the quotation" : "Customer response"}</PanelTitle><Status tone={statusTone}>{d.statusLabel}</Status></div>
      <p className="mt-1 text-xs text-slate-600">Manager approval is not customer acceptance. A Project needs recorded acceptance.</p>
      {err && <Alert tone="danger">{err}</Alert>}
      {note && <Alert tone="success">{note}</Alert>}
      {busy && <PendingNotice label={busy} />}

      {section === "quotation" && (<>
      <Sec steps={steps} id="issue" number={1} title="Issue PDF">
      <h3 className="mt-4 text-sm font-semibold text-slate-800">Quotation PDF</h3>
      {docs.blockers.length > 0 && <Alert tone="warning"><ul className="list-disc pl-4">{docs.blockers.map((b) => <li key={b}>{b}</li>)}</ul>{docs.blockers.some((b) => /no billing address/i.test(b)) && <Button type="button" variant="secondary" className="my-2 min-h-11" data-testid="refresh-billing-address" disabled={!!busy} onClick={() => void refreshAddress()}>Check Cin7 for the billing address</Button>}<Link className="underline" href="/newquip-grower/company-profile">Company details</Link></Alert>}
      {docs.previewAvailable && (
        <Alert tone="info">
          <p data-testid="test-preview-note"><strong>TEST-ONLY preview.</strong> The PDF below uses the current demonstration company details and is watermarked &quot;TEST ONLY – NOT FOR CUSTOMER ISSUE&quot;. It is not an issued quotation: it is not stored, cannot be sent, cannot be accepted by a customer and cannot start a live project. Issuing a customer PDF still needs real company details.</p>
          <a className="mt-1 inline-block text-indigo-700 underline" data-testid="test-preview-link" href={`/api/newquip-quote-preview/${quoteId}`} target="_blank" rel="noreferrer">Open TEST-ONLY preview PDF</a>
          {docs.testEmailAvailable && (
            <div className="mt-2">
              <Button type="button" variant="secondary" data-testid="send-test-pdf-to-rep" loading={busy === "Sending the test PDF"} disabled={busy !== null}
                onClick={() => void run(() => sendTestPdfToRepAction(quoteId), "TEST-ONLY PDF emailed to the assigned Rep. It was not issued or sent to a customer.", "Sending the test PDF")}>
                Send test PDF to Rep
              </Button>
              <Button type="button" variant="secondary" className="ml-2" data-testid="send-test-quotation-to-customer" loading={busy === "Sending the TEST quotation to the test customer"} disabled={busy !== null}
                onClick={() => void run(() => sendTestQuotationToCustomerAction(quoteId), "TEST quotation sent to the test customer mailbox with Accept / Decline links. It is a UAT test document, not a commercial quotation.", "Sending the TEST quotation to the test customer")}>
                Send TEST quotation to customer
              </Button>
              <span className="ml-2 text-xs text-slate-600">UAT only. Emails the watermarked PDF to the quotation&apos;s Rep; nothing is issued or sent to a customer.</span>
            </div>
          )}
        </Alert>
      )}
      {docs.documents.length > 0 && (
        <ul className="mt-2 divide-y rounded-md border border-slate-200 text-sm">
          {docs.documents.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 p-2">
              <span>Revision {x.revision} · version {x.version} · issued {formatSast(x.issuedAt)} by {x.issuedBy} · {(x.byteSize / 1024).toFixed(0)} KB</span>
              <a className="text-indigo-700 underline" href={`/api/newquip-quote-documents/${x.id}`} target="_blank" rel="noreferrer">Open PDF</a>
              <AuditDetails testId={`audit-details-${x.id}`} label={`Audit details for revision ${x.revision}, version ${x.version}`} className="w-full text-xs text-slate-600"><p>Issued PDF fingerprint: sha256 {x.contentHash.slice(0, 12)}…</p></AuditDetails>
            </li>
          ))}
        </ul>
      )}
      {docs.canIssue && !d.accepted && (
        <div className="mt-3 space-y-2">
          {!d.requiresAcceptance ? null : <p className="text-xs text-slate-600">The billing schedule you choose here is printed on the quotation and is the one the Project will use once the customer accepts.</p>}
          {!latest && <ScheduleChooser contractCents={contractCents} onChange={setChoice} />}
          <Button type="button" variant="secondary" loading={busy === OP.generatePdf} disabled={busy !== null || (!latest && !resolveScheduleChoice(choice).ok)} onClick={() => void run(() => issueQuoteDocumentAction(quoteId, choice), latest ? "Checked: the PDF is current (a new version is created only if an input changed)." : "Quotation PDF generated.", OP.generatePdf)}>
            {latest ? "Re-check / issue a new version if inputs changed" : "Generate customer quotation PDF"}
          </Button>
        </div>
      )}

      </Sec>

      <Sec steps={steps} id="send" number={2} title="Send to customer">
      <h3 className="mt-5 text-sm font-semibold text-slate-800">Send to the customer</h3>
      {d.validity && (
        <div className="mt-2 space-y-1 text-sm" data-testid="quote-validity">
          <p>Valid until {d.validity.until} {d.validity.expired && <Status tone="danger">Expired</Status>}</p>
          {d.validity.extensions.map((x) => <p key={x.at} className="text-xs text-slate-600">Extended to {x.until} by {x.by}, {formatSast(x.at)}: {x.reason}</p>)}
          {d.validity.canExtend && (
            <div className="flex flex-wrap items-end gap-2">
              <input type="date" aria-label="New valid-until date" className={inputCls} value={extension.until} onChange={(e) => setExtension({ ...extension, until: e.target.value })} />
              <input aria-label="Reason for the extension" placeholder="Reason" className={`${inputCls} w-72`} value={extension.reason} onChange={(e) => setExtension({ ...extension, reason: e.target.value })} />
              <Button type="button" variant="secondary" disabled={busy !== null || !extension.until || extension.reason.trim().length < 5} onClick={() => void run(() => extendQuoteValidityAction(quoteId, extension), "Validity extended.", "Extending validity…")}>Extend validity</Button>
            </div>
          )}
        </div>
      )}
      {d.policy.restricted && <Alert tone="info">Preview environment: only {d.policy.allowlist.join(", ")} will be emailed. Any other address is recorded as not sent, never redirected. Subjects are marked [PREVIEW].</Alert>}
      {!d.policy.emailConfigured && <Alert tone="warning">Email is not configured in this environment.</Alert>}
      {d.policy.productionEmailOff && <Alert tone="warning">Production email is switched off: nothing can be sent to customers from here yet.</Alert>}
      {d.canSend && latest ? (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-2">
            <label className="flex flex-col gap-1 text-sm"><span className="font-medium text-slate-700">To (confirm the customer&apos;s address)</span><input className={`${inputCls} w-80`} value={to} onChange={(e) => setTo(e.target.value)} /></label>
            <label className="flex flex-col gap-1 text-sm"><span className="font-medium text-slate-700">CC (optional)</span><input className={`${inputCls} w-80`} value={cc} onChange={(e) => setCc(e.target.value)} /></label>
          </div>
          <label className="flex flex-col gap-1 text-sm"><span className="font-medium text-slate-700">Message</span><textarea className="min-h-20 rounded-md border border-slate-300 p-2 text-sm" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Optional. Do not mention costs or margins." /></label>
          {resendOf && <label className="flex flex-col gap-1 text-sm"><span className="font-medium text-slate-700">Reason for sending again</span><input className={`${inputCls} w-full`} value={resendReason} onChange={(e) => setResendReason(e.target.value)} /></label>}
          {altNeeded.length > 0 && <label className="flex flex-col gap-1 text-sm"><span className="font-medium text-amber-800">{altNeeded.join(", ")} {altNeeded.length === 1 ? "is" : "are"} not a Cin7 contact of this customer. Reason for approving {altNeeded.length === 1 ? "this address" : "these addresses"} (audited)</span><input className={`${inputCls} w-full`} value={altReason} onChange={(e) => setAltReason(e.target.value)} /></label>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} /> I have opened and reviewed the PDF, and these are the right recipients.</label>
          <Button type="button" loading={busy === OP.sendCustomerEmail} aria-describedby={sendWhy ? "send-customer-why" : undefined} disabled={busy !== null || !reviewed || split(to).length === 0 || (altNeeded.length > 0 && altReason.trim().length < 5) || (!!resendOf && resendReason.trim().length < 3)} onClick={() => void run(async () => {
            const r = await sendQuoteToCustomerAction(quoteId, { documentId: latest.id, to: split(to), cc: split(cc), message, idempotencyKey: key, alternativeReason: altNeeded.length ? altReason : undefined, resendOfId: resendOf ?? undefined, resendReason: resendOf ? resendReason : undefined });
            if (r.ok && r.data) {
              setKey(newKey()); setResendOf(null); setResendReason(""); setReviewed(false);
              // The send is always RECORDED, but a recorded FAILED / SUPPRESSED send is not "sent": say so plainly instead of a success note.
              if (r.data.status === "FAILED") { await reload(); return { ok: false, error: "The email was NOT sent: the email provider or its settings refused it. It is recorded as FAILED in the history below; fix the cause and use Retry." }; }
              if (r.data.status === "SUPPRESSED") { await reload(); return { ok: false, error: "Not sent: no recipient is on the allowed list for this environment. It is recorded as SUPPRESSED in the history below." }; }
            }
            return r.ok && r.data ? { ok: true } : r;
          }, "Sent: the email provider accepted it (this is not proof of inbox delivery). See the history below.", OP.sendCustomerEmail, "We could not confirm whether the email was sent. Check the send history below before sending again: it may already have gone.")}>{resendOf ? "Send again" : "Send quotation to customer"}</Button>
          <DisabledReason id="send-customer-why">{sendWhy}</DisabledReason>
        </div>
      ) : <p className="mt-2 text-sm text-slate-600">{d.status === "CUSTOMER_ACCEPTED" ? "The customer has accepted; nothing further to send." : d.validity?.expired ? "Expired: it cannot be sent until a Manager extends it." : "Issue the quotation PDF first. Only a Rep can send it."}</p>}
      {d.sends.length > 0 && (
        <ul className="mt-3 divide-y rounded-md border border-slate-200 text-sm" data-testid="send-history">
          {d.sends.map((s) => (
            <li key={s.id} className="space-y-1 p-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span><Status tone={s.status === "ACCEPTED" ? "success" : s.status === "FAILED" ? "danger" : "warning"}>{statusText(s.status)}</Status> {SEND_LABEL[s.status]} · {formatSast(s.at)} · by {s.sentBy}</span>
                <span className="flex gap-2">
                  {s.status === "FAILED" && d.canSend && <Button type="button" variant="secondary" loading={busy === OP.retryCustomerEmail} disabled={busy !== null} onClick={() => void run(() => retryQuoteSendAction(quoteId, s.id), "Retry recorded.", OP.retryCustomerEmail, "We could not confirm whether the retry was sent. Check the send history below before retrying again.")}>Retry</Button>}
                  {s.status === "ACCEPTED" && d.canSend && <Button type="button" variant="secondary" onClick={() => { setResendOf(s.id); setKey(newKey()); setReviewed(false); }}>Send again…</Button>}
                </span>
              </div>
              <div className="text-xs text-slate-600">To {s.to.join(", ")}{s.cc.length ? ` · CC ${s.cc.join(", ")}` : ""}{s.suppressed.length ? ` · not sent to: ${s.suppressed.join(", ")}` : ""}{s.alternatives.length ? ` · approved non-contact recipients: ${s.alternatives.join(", ")} (reason: ${s.alternativeReason})` : ""}{s.error ? ` · ${s.error}` : ""}{s.resendReason ? ` · re-send reason: ${s.resendReason}` : ""}</div>
            </li>
          ))}
        </ul>
      )}
      </Sec>

      </>)}

    </Panel>
  );
}
