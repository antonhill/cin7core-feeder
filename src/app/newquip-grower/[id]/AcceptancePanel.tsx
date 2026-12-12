"use client";

import { DetailList } from "@/components/ui/DetailList";
import { sastDate } from "@/lib/newquip-portal/validity";
import { AuditDetails } from "./AuditDetails";
import { splitEvidence } from "../technical-text";
import { PendingNotice } from "@/components/ui/action-feedback";
import { OP } from "@/components/ui/operation-labels";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Status } from "@/components/ui/Status";
import type { BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Section } from "@/components/ui/Section";
import { formatSast } from "@/lib/approvals/time";
import { seedFresh, type BundleSeed } from "./bundle-seed";
import { getQuoteDeliveryAction, recordCustomerResponseAction, reviewCustomerResponseAction, revokeResponseLinksAction, type DeliveryView, type ResponseRow } from "../delivery-actions";
import { EVIDENCE_ACCEPT, EVIDENCE_MAX_BYTES, EVIDENCE_MAX_FILES, EVIDENCE_MAX_TOTAL } from "@/lib/newquip-quotes/response-evidence-limits";
import { gateOf, type DeliveryGate } from "./delivery-gate";
import { postFormToOwnRoute } from "@/lib/browser/same-origin-upload";

// Stage 5 - Customer Acceptance. Records the customer's response to the ISSUED quotation (who responded, evidence files, the date), shows responses that arrived through the customer's
// emailed link and lets a Rep or Manager VERIFY or REJECT an emailed acceptance. Only a recorded-with-evidence or a verified acceptance of the current issued document opens Project
// Handover; Manager approval, a send, or an unverified emailed acceptance never does. Nothing here touches Cin7 or creates a Project. The server re-checks every permission.
const inputCls = "h-9 rounded-md border border-slate-300 bg-white px-2 text-sm";
const STANDING_TONE: Record<string, BadgeTone> = { RECORDED: "success", VERIFIED: "success", PENDING_VERIFICATION: "warning", EVIDENCE_MISSING: "warning", REJECTED: "danger" };
const STANDING_LABEL: Record<string, string> = { RECORDED: "Recorded", VERIFIED: "Verified", PENDING_VERIFICATION: "Verification pending", EVIDENCE_MISSING: "Evidence needed", REJECTED: "Rejected on verification" };
const RESPONSE_LABEL: Record<string, string> = { ACCEPTED: "Accepted", DECLINED: "Declined", CHANGES_REQUESTED: "Changes requested" };
type ContactChoice = "delivery" | "alt" | number;
const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;

/** The operation name for a busy key (ids carry the response they act on). */
const busyLabel = (b: string): string => b === "revoke" ? OP.revokeLinks : b === "record" ? OP.recordCustomerResponse : b.startsWith("attach-") ? OP.attachEvidence : b.startsWith("v-") || b.startsWith("r-") ? OP.verifyCustomerResponse : OP.loadCustomerResponse;

// While an emailed acceptance awaits verification, recording by hand is secondary: collapsed, with the same form and rules inside.
function RecordSection({ secondary, children }: { secondary: boolean; children: React.ReactNode }) {
  const title = "Record a response";
  if (!secondary) return <><h3 className="mt-5 border-t border-slate-200 pt-3 text-sm font-bold text-slate-900">{title}</h3>{children}</>;
  return <details className="mt-5" data-testid="record-secondary"><summary className="min-h-11 cursor-pointer py-2.5 text-sm font-semibold text-slate-800">{title}</summary>{children}</details>;
}

export function AcceptancePanel({ quoteId, onGate, seed, onSeedUsed }: { quoteId: string; onGate: (g: DeliveryGate) => void; /** The opening page bundle (see bundle-seed.ts): used once, only while fresh. */ seed?: BundleSeed | null; onSeedUsed?: () => void }) {
  const [init] = useState(() => (seed && seedFresh(seed) && seed.delivery?.ok && seed.delivery.data ? seed.delivery.data : null));
  const seededOnce = useRef(false);
  const [d, setD] = useState<DeliveryView | null>(init);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const inFlight = useRef(false);
  const [response, setResponse] = useState<"ACCEPTED" | "DECLINED" | "CHANGES_REQUESTED">("ACCEPTED");
  const [choice, setChoice] = useState<ContactChoice>("delivery");
  const [alt, setAlt] = useState({ name: "", email: "", reason: "" });
  const [f, setF] = useState({ respondedOn: sastDate(), evidenceRef: "", note: "" });
  const [files, setFiles] = useState<File[]>([]);
  const [review, setReview] = useState<Record<string, string>>({});
  const [revokeReason, setRevokeReason] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  const reload = useCallback(async () => {
    const b = await getQuoteDeliveryAction(quoteId);
    if (b.ok && b.data) { setD(b.data); onGate(gateOf(b.data)); } else setErr(b.error ?? "Could not load the customer responses.");
  }, [quoteId, onGate]);
  useEffect(() => {
    let live = true;
    if (init && !seededOnce.current) { seededOnce.current = true; onSeedUsed?.(); return () => { live = false; }; } // seeded by the page's opening read: nothing to fetch now
    void (async () => { if (live) await reload(); })();
    return () => { live = false; };
  }, [reload, init, onSeedUsed]);

  const work = async (what: string, fn: () => Promise<{ ok: boolean; error?: string }>, done: string) => {
    if (inFlight.current) return; // a second click in the same tick (before React re-renders) is a no-op: the guard is a ref, not state
    inFlight.current = true;
    setBusy(what); setErr(null); setNote(null);
    try { const r = await fn(); if (r.ok) { setNote(done); await reload(); } else setErr(r.error ?? "The action failed. Nothing was changed."); }
    catch { setErr("We could not confirm whether this completed. The latest status is shown on this page: check it before trying again."); try { await reload(); } catch { /* unconfirmed, as the message says */ } }
    finally { inFlight.current = false; setBusy(null); }
  };
  const upload = (form: FormData) => postFormToOwnRoute("/api/newquip-quote-responses", form);

  if (!d) return <Section title={"Customer response"} headingLevel={3} className="mt-4">{err ? <p className="mt-2 text-sm text-slate-600">{err}</p> : <PendingNotice label={OP.loadCustomerResponse} />}</Section>;
  if (!d.available) return <Section title={"Customer response"} headingLevel={3} className="mt-4"><Alert tone="info">Customer responses are not available yet.</Alert></Section>;

  const statusTone: BadgeTone = d.status === "CUSTOMER_ACCEPTED" ? "success" : d.status === "ACCEPTANCE_PENDING_VERIFICATION" ? "warning" : d.status === "CUSTOMER_DECLINED" || d.status === "CHANGES_REQUESTED" || d.status === "ACCEPTANCE_REJECTED" ? "danger" : "neutral";
  const needsFile = response === "ACCEPTED" && d.portal;
  const altOk = alt.name.trim().length >= 2 && alt.reason.trim().length >= 5;
  const canSubmit = !!d.latestDocumentId && f.evidenceRef.trim().length >= 3 && (choice !== "alt" || altOk) && (!needsFile || files.length > 0) && (response !== "CHANGES_REQUESTED" || f.note.trim().length >= 3);

  const pick = (list: FileList | null) => {
    const picked = [...(list ?? [])];
    const tooBig = picked.find((x) => x.size > EVIDENCE_MAX_BYTES);
    if (picked.length > EVIDENCE_MAX_FILES) { setErr(`Attach at most ${EVIDENCE_MAX_FILES} files at a time.`); return; }
    if (tooBig) { setErr(`"${tooBig.name}" is larger than ${EVIDENCE_MAX_BYTES / 1024 / 1024} MB.`); return; }
    if (picked.reduce((a, x) => a + x.size, 0) > EVIDENCE_MAX_TOTAL) { setErr(`The files together are larger than ${EVIDENCE_MAX_TOTAL / 1024 / 1024} MB. Attach fewer now and add the rest afterwards.`); return; }
    setErr(null); setFiles(picked);
  };
  const contactJson = () => JSON.stringify(choice === "delivery" ? { source: "DELIVERY_CONTACT" } : choice === "alt" ? { source: "ALTERNATIVE", name: alt.name, email: alt.email, reason: alt.reason } : { source: "CIN7_CONTACT", contactIndex: choice });
  const record = () => work("record", async () => {
    const form = new FormData();
    form.set("intent", "record"); form.set("quoteId", quoteId); form.set("documentId", d.latestDocumentId ?? ""); form.set("response", response); form.set("contact", contactJson());
    form.set("respondedOn", f.respondedOn); form.set("evidenceRef", f.evidenceRef); form.set("note", f.note);
    for (const x of files) form.append("files", x);
    const r = await upload(form);
    if (r.ok) { setFiles([]); if (fileRef.current) fileRef.current.value = ""; setF({ ...f, evidenceRef: "", note: "" }); setAlt({ name: "", email: "", reason: "" }); setChoice("delivery"); }
    return r;
  }, "Customer response recorded.");
  const attach = (r: ResponseRow, input: HTMLInputElement | null) => {
    const picked = [...(input?.files ?? [])];
    if (!picked.length) { setErr("Choose a file to attach."); return; }
    void work(`attach-${r.id}`, async () => {
      const form = new FormData(); form.set("intent", "attach"); form.set("quoteId", quoteId); form.set("responseId", r.id);
      for (const x of picked) form.append("files", x);
      const res = await upload(form); if (res.ok && input) input.value = ""; return res;
    }, "Evidence attached.");
  };
  // legacy (migration 0117 not applied): the contact is recorded as a name only
  const recordLegacy = () => work("record", async () => {
    const name = choice === "alt" ? alt.name : choice === "delivery" ? d.deliveryContact?.name ?? "" : d.responseContacts.find((c) => c.index === choice)?.name ?? "";
    return recordCustomerResponseAction(quoteId, { documentId: d.latestDocumentId ?? "", response, contactName: name, respondedOn: f.respondedOn, evidenceRef: f.evidenceRef, note: f.note });
  }, "Customer response recorded.");

  const pending = d.responses.filter((r) => r.standing === "PENDING_VERIFICATION" && r.documentId === d.latestDocumentId);
  return (
    <Section title={"Customer response"} actions={<Status tone={statusTone}>{d.statusLabel}</Status>} headingLevel={3} className="mt-4">
      <p className="mt-1 text-xs text-slate-600">Manager approval is not customer acceptance. An emailed acceptance counts only once verified here.</p>
      {err && <Alert tone="danger">{err}</Alert>}
      {note && <Alert tone="success">{note}</Alert>}
      {busy && <PendingNotice label={busyLabel(busy)} />}
      {!d.portal && <Alert tone="info">Cin7 contacts, evidence files and emailed responses are not available yet. Record responses below.</Alert>}
      {d.portal && d.status !== "CUSTOMER_ACCEPTED" && (
        <p className="mt-2 text-xs text-slate-600" data-testid="link-state">
          {d.links.state === "ACTIVE" ? `The customer's emailed response link is active until ${d.links.expiresOn}.`
            : d.links.state === "EXPIRED" ? "The customer's emailed response link has expired. Send the quotation again (with a reason) to issue a new link."
            : d.links.state === "REVOKED" ? "The customer's emailed response links were withdrawn or replaced. Send the quotation again to issue a new link."
            : "No emailed response link has been issued for the current quotation yet (it is created when the quotation is sent)."}
          {d.links.state === "ACTIVE" && d.canReview && (
            <span className="ml-2 inline-flex items-center gap-2">
              <input className={`${inputCls} w-56`} aria-label="Reason for withdrawing the links" placeholder="Reason to withdraw the links" value={revokeReason} onChange={(e) => setRevokeReason(e.target.value)} />
              <Button type="button" variant="secondary" loading={busy === "revoke"} disabled={busy !== null || revokeReason.trim().length < 3} onClick={() => void work("revoke", () => revokeResponseLinksAction(quoteId, revokeReason), "The response links were withdrawn.")}>Withdraw links</Button>
            </span>
          )}
        </p>
      )}

      {pending.map((r) => (
        <div key={r.id} className="mt-3 space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm" data-testid="pending-acceptance">
          <p className="font-semibold text-slate-900">The customer accepted by email: verification required</p>
          <DetailList labelWidth="7rem" rows={[{ label: "Contact", value: `${r.contact}${r.company ? `, ${r.company}` : ""}` }, { label: "Email", value: r.contactEmail ?? "no email" }, { label: "Received", value: formatSast(r.at) }]} />
          <p className="text-slate-700">They confirmed they are authorised to accept for the customer and accepted this exact revision. Check that they really can bind the customer (for example contact them on a known number) before verifying. Nothing is created until you open Project Handover.</p>
          {d.canReview ? (
            <div className="flex flex-wrap items-end gap-2">
              <input className={`${inputCls} w-72`} aria-label="Verification note" placeholder="Note (required to reject)" value={review[r.id] ?? ""} onChange={(e) => setReview({ ...review, [r.id]: e.target.value })} />
              <Button type="button" loading={busy === `v-${r.id}`} disabled={busy !== null} onClick={() => void work(`v-${r.id}`, () => reviewCustomerResponseAction(quoteId, { responseId: r.id, decision: "VERIFIED", note: review[r.id] ?? "" }), "Acceptance verified. Project Handover is now available.")}>Verify acceptance</Button>
              <Button type="button" variant="secondary" loading={busy === `r-${r.id}`} disabled={busy !== null || (review[r.id] ?? "").trim().length < 3} onClick={() => void work(`r-${r.id}`, () => reviewCustomerResponseAction(quoteId, { responseId: r.id, decision: "REJECTED", note: review[r.id] ?? "" }), "Acceptance rejected.")}>Reject acceptance</Button>
            </div>
          ) : <p className="text-xs text-slate-600">A Rep or Manager verifies this.</p>}
        </div>
      ))}

      <RecordSection secondary={pending.length > 0}>
      {d.canRecord && !d.accepted ? (
        <div className="mt-2 space-y-3" data-testid="record-form">
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-sm"><span className="font-medium text-slate-700">Customer response</span>
              <select className={inputCls} value={response} onChange={(e) => setResponse(e.target.value as typeof response)}>
                <option value="ACCEPTED">Customer accepted</option><option value="DECLINED">Customer declined</option><option value="CHANGES_REQUESTED">Changes requested</option>
              </select></label>
            <label className="flex flex-col gap-1 text-sm"><span className="font-medium text-slate-700">Response date</span><input className={inputCls} type="date" value={f.respondedOn} onChange={(e) => setF({ ...f, respondedOn: e.target.value })} /></label>
          </div>
          <fieldset className="space-y-1.5" disabled={!!busy}>
            <legend className="text-sm font-medium text-slate-700">Who responded</legend>
            {d.deliveryContact && <label className={`flex cursor-pointer items-center gap-2 rounded-md border p-2 text-sm ${choice === "delivery" ? "border-primary bg-slate-50 ring-2 ring-primary" : "border-slate-300"}`}><input type="radio" name="resp-contact" checked={choice === "delivery"} onChange={() => setChoice("delivery")} /> The contact who received the quotation: <b>{d.deliveryContact.name}</b> &lt;{d.deliveryContact.email}&gt;</label>}
            {d.responseContacts.filter((c) => c.name !== d.deliveryContact?.name || c.email !== d.deliveryContact?.email).map((c) => (
              <label key={c.index} className={`flex cursor-pointer items-center gap-2 rounded-md border p-2 text-sm ${choice === c.index ? "border-primary bg-slate-50 ring-2 ring-primary" : "border-slate-300"}`}><input type="radio" name="resp-contact" checked={choice === c.index} onChange={() => setChoice(c.index)} /> Another contact of this customer: <b>{c.name}</b>{c.email ? ` <${c.email}>` : ""}</label>
            ))}
            <label className={`flex cursor-pointer items-center gap-2 rounded-md border p-2 text-sm ${choice === "alt" ? "border-primary bg-slate-50 ring-2 ring-primary" : "border-slate-300"}`}><input type="radio" name="resp-contact" checked={choice === "alt"} onChange={() => setChoice("alt")} /> Someone not listed (exception)</label>
            {choice === "alt" && (
              <div className="flex flex-wrap items-end gap-2 pl-6">
                <input className={inputCls} aria-label="Name" placeholder="Name" value={alt.name} onChange={(e) => setAlt({ ...alt, name: e.target.value })} />
                <input className={inputCls} aria-label="Email (optional)" placeholder="Email (optional)" value={alt.email} onChange={(e) => setAlt({ ...alt, email: e.target.value })} />
                <input className={`${inputCls} w-72`} aria-label="Reason for the exception" placeholder="Reason (required)" value={alt.reason} onChange={(e) => setAlt({ ...alt, reason: e.target.value })} />
                <p className="w-full text-xs text-slate-600">Recorded with your name and the time. This does not create or change a Cin7 contact.</p>
              </div>
            )}
          </fieldset>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-sm"><span className="font-medium text-slate-700">Evidence reference</span><input className={`${inputCls} w-80`} placeholder="Email date / subject, or signed copy number" value={f.evidenceRef} onChange={(e) => setF({ ...f, evidenceRef: e.target.value })} /></label>
            <label className="flex flex-col gap-1 text-sm"><span className="font-medium text-slate-700">{response === "CHANGES_REQUESTED" ? "What changes were requested" : "Notes (optional)"}</span><input className={`${inputCls} w-80`} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
          </div>
          {d.portal && (
            <label className="flex flex-col gap-1 text-sm"><span className="font-medium text-slate-700">Supporting evidence{response === "ACCEPTED" ? " (required for an acceptance)" : " (optional)"}</span>
              <input ref={fileRef} type="file" multiple accept={EVIDENCE_ACCEPT} onChange={(e) => pick(e.target.files)} className="text-sm" />
              <span className="text-xs text-slate-600">PDF, JPG, PNG or EML (saved email). Up to {EVIDENCE_MAX_FILES} files, {EVIDENCE_MAX_TOTAL / 1024 / 1024} MB in total per upload (add more later with Add evidence). Stored privately and never overwritten.</span>
              {files.length > 0 && <span className="text-xs text-slate-700">{files.map((x) => `${x.name} (${kb(x.size)})`).join(", ")}</span>}
            </label>
          )}
          <Button type="button" loading={busy === "record"} disabled={busy !== null || !canSubmit} onClick={() => void (d.portal ? record() : recordLegacy())}>Record response</Button>
          {needsFile && files.length === 0 && <p className="text-xs text-amber-700">Attach the evidence (for example the signed quotation or the customer&apos;s confirming email) to record an acceptance.</p>}
        </div>
      ) : <p className="mt-2 text-sm text-slate-600">{d.accepted ? "Accepted: this acceptance is final." : "A response can be recorded once the quotation has been issued. Only a Rep or Manager can record it."}</p>}
      </RecordSection>

      <h3 className="mt-5 border-t border-slate-200 pt-3 text-sm font-bold text-slate-900">Response history</h3>
      {d.responses.length === 0 ? <p className="mt-2 text-sm text-slate-600">No response has been received yet.</p> : (
        <ul className="mt-2 divide-y rounded-md border border-slate-200 text-sm" data-testid="response-history">
          {d.responses.map((r) => (
            <li key={r.id} className="space-y-1 p-2">
              <div className="flex flex-wrap items-center gap-2">
                <b>{RESPONSE_LABEL[r.response]}</b> <Status tone={STANDING_TONE[r.standing]}>{STANDING_LABEL[r.standing]}</Status>
                <span className="text-xs text-slate-600">{r.origin === "CUSTOMER_LINK" ? "via the customer's emailed link" : "recorded by staff"}</span>
              </div>
              <DetailList labelWidth="9rem" rows={[
                { label: "Contact", value: `${r.contact}${r.company ? `, ${r.company}` : ""}${r.contactEmail ? ` <${r.contactEmail}>` : ""}` },
                { label: "Contact source", value: r.contactSource ? (r.contactSource === "DELIVERY_CONTACT" ? "Contact who received the quotation" : r.contactSource === "CIN7_CONTACT" ? "Cin7 contact" : r.contactSource === "ALTERNATIVE" ? "Alternative contact" : "Details given by the customer") : null },
                { label: "Responded on", value: r.respondedOn },
                { label: r.origin === "CUSTOMER_LINK" ? "Received by" : "Recorded by", value: r.recordedBy },
                { label: "Recorded at", value: formatSast(r.at) },
              ]} />
              {r.exceptionReason && <div className="text-xs text-amber-900">Exception reason: {r.exceptionReason}</div>}
              <DetailList labelWidth="9rem" className="text-slate-700" rows={[
                { label: "Evidence", value: splitEvidence(r.evidence).plain },
                { label: "Note", value: r.note ? splitEvidence(r.note).plain : null },
                { label: "Authority confirmed", value: r.origin === "CUSTOMER_LINK" && r.response === "ACCEPTED" ? (r.authorityConfirmed ? "Yes" : "No") : null },
              ]} />
              {r.review && <DetailList className="text-xs" labelWidth="9rem" rows={[{ label: r.review.decision === "VERIFIED" ? "Verified by" : "Rejected by", value: r.review.by }, { label: "Reviewed", value: formatSast(r.review.at) }, { label: "Review note", value: r.review.note || null }]} />}
              {r.files.length > 0 && (
                <ul className="list-disc pl-5 text-xs">
                  {r.files.map((x) => <li key={x.id}><a className="text-primary underline" href={`/api/newquip-response-evidence/${x.id}`}>{x.fileName}</a> <span className="text-slate-700">({kb(x.bytes)}, uploaded by {x.uploadedBy})</span></li>)}
                </ul>
              )}
              {(splitEvidence(r.evidence).technical || splitEvidence(r.note).technical || r.files.length > 0) && (
                <AuditDetails testId={`audit-details-${r.id}`} label={`Audit details for ${RESPONSE_LABEL[r.response].toLowerCase()} response of ${r.respondedOn}`} className="text-xs text-slate-600">
                  {splitEvidence(r.evidence).technical && <p>Quotation document: {splitEvidence(r.evidence).technical}</p>}
                  {splitEvidence(r.note).technical && <p>Quotation document: {splitEvidence(r.note).technical}</p>}
                  {r.files.map((x) => <p key={x.id}>{x.fileName}: sha256 {x.sha256.slice(0, 12)}…</p>)}
                </AuditDetails>
              )}
              {d.portal && d.canRecord && r.origin === "STAFF" && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <input type="file" multiple accept={EVIDENCE_ACCEPT} id={`att-${r.id}`} />
                  <Button type="button" size="sm" variant="secondary" loading={busy === `attach-${r.id}`} disabled={busy !== null} onClick={() => attach(r, document.getElementById(`att-${r.id}`) as HTMLInputElement | null)}>Add evidence</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {(d.status === "CHANGES_REQUESTED" || d.status === "CUSTOMER_DECLINED" || d.status === "ACCEPTANCE_REJECTED") && <Alert tone="warning">Changes after approval follow the normal revision rules: an approved quotation is frozen, so prepare a revised quotation and take it through Estimator and Manager approval again.</Alert>}
    </Section>
  );
}
