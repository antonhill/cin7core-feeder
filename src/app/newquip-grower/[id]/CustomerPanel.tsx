"use client";

import { OP } from "@/components/ui/operation-labels";
import { useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Spinner } from "@/app/Spinner";
import { Status } from "@/components/ui/Status";
import { DetailList } from "@/components/ui/DetailList";
import { Button } from "@/components/ui/Button";
import { formatSast } from "@/lib/approvals/time";
import type { ContactChoice } from "@/lib/newquip-quotes/customer-snapshot";
import { chooseQuoteContactAction, clearQuoteCustomerAction, getQuoteCustomerAction, refreshApprovedBillingAddressAction, refreshQuoteCustomerAction, searchQuoteCustomersForQuoteAction, selectQuoteCustomerAction, type QuoteCustomerView, type RefreshPreview } from "../customer-actions";
import { sharedMountRead } from "@/lib/shared-mount-read";
import type { TakeOpeningRead } from "./bundle-seed";
import type { CustomerHit } from "@/lib/newquip-customers/cin7-customer-read";
import { fieldValue, isValidEmail, type Field } from "@/lib/newquip-quotes/customer-snapshot";
import type { Stage1CustomerFacts } from "@/newquip/quote/stage1-steps";

// Cin7 customer lookup, quotation contact and the customer-details snapshot. Cin7 stays the master: nothing here is ever written to Cin7. A field Cin7 did not supply is
// shown as "not in Cin7", never as a blank. The server re-checks the Rep role and the organisation on every action.

/** One concise line for what a change did to the customer's confirmation (the server's effect). */
function effectText(e: { confirmationCleared: boolean; signoffCleared: boolean; returnedToRep: boolean; approvalSyncError?: string }): string {
  const parts = [e.confirmationCleared ? "The customer's price confirmation was withdrawn" : "", e.returnedToRep ? "the quotation was returned to you as a new revision" : "", e.signoffCleared ? "the Estimator's sign-off was withdrawn" : ""].filter(Boolean);
  const base = parts.length ? `${parts.join("; ")}. Reconfirm the amount with the customer, then submit again.` : "";
  return `${base}${e.approvalSyncError ? ` The approval request could not be updated: ${e.approvalSyncError}` : ""}`.trim();
}
const show = (f: Field | undefined): string => (!f || f.state === "missing" ? "not in Cin7" : f.state === "empty" ? "blank in Cin7" : f.value);
const inputCls = "h-11 rounded-md border border-slate-300 bg-white px-2 text-sm";

export function CustomerPanel({ quoteId, takeOpening, editable, onPicked, onFacts, onQuoteChanged }: { quoteId: string; takeOpening?: TakeOpeningRead; editable: boolean; onPicked: (customerName: string) => void; onFacts?: (facts: Stage1CustomerFacts) => void; /** A contact change withdrew the confirmation / returned the quotation: the page re-reads the quotation. */ onQuoteChanged?: () => void }) {
  const [v, setV] = useState<QuoteCustomerView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // What the server is doing right now (null = idle). Every button that waits on the server shows it: a click is never silent.
  const [label, setLabel] = useState<string | null>(null);
  const inFlight = useRef(false);
  const busy = label !== null;
  const [searched, setSearched] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<CustomerHit[]>([]);
  const [entered, setEntered] = useState({ name: "", email: "", phone: "" });
  const [diff, setDiff] = useState<RefreshPreview | null>(null);
  const [changing, setChanging] = useState(false);
  const [pending, setPending] = useState<{ kind: "replace"; name: string } | { kind: "clear" } | null>(null);
  const [fix, setFix] = useState<{ index: number; email: string; reason: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [choosing, setChoosing] = useState(false); // the list of other contacts is offered only on request, so the chosen contact and email are shown once
  // A contact change that would withdraw the customer's confirmation is stated BEFORE it happens and needs an explicit confirm (passed to the server as confirmWithdrawal).
  const [pendingContact, setPendingContact] = useState<{ choice: ContactChoice; label: string } | null>(null);
  const [effectNote, setEffectNote] = useState<string | null>(null);

  // The Stage 1 step rail reads what this panel already loaded (no extra request): the snapshot and whether a contact is chosen.
  const factsRef = useRef(onFacts);
  useEffect(() => { factsRef.current = onFacts; });
  useEffect(() => {
    if (!v) return;
    const chosen = v.snapshot?.chosenContact ?? null;
    const title = v.snapshot ? (v.snapshot.tradingName.state === "present" ? v.snapshot.tradingName.value : v.snapshot.name.state === "present" ? v.snapshot.name.value : null) : null;
    factsRef.current?.({ loaded: true, available: v.available, hasSnapshot: !!v.snapshot, hasContact: !!chosen || !!v.confirmationContact, contactName: chosen?.name ?? v.confirmationContact?.name ?? null, contactEmail: chosen?.email ?? v.confirmationContact?.email ?? null, customerTitle: title });
  }, [v]);

  useEffect(() => {
    let live = true;
    const failed = (message: string) => { setErr(message); factsRef.current?.({ loaded: true, available: true, hasSnapshot: false, hasContact: false, contactName: null, loadError: true }); };
    const seed = takeOpening?.("customer", "CustomerPanel"); // the opening bundle already read it (once, bound to this quotation version, no input since): no extra server call
    void (seed ? Promise.resolve({ ok: true as const, data: seed.data, error: undefined }) : sharedMountRead(`customer:${quoteId}`, () => getQuoteCustomerAction(quoteId))).then((r) => { if (!live) return; if (r.ok && r.data) setV(r.data); else failed(r.error ?? "Could not load the customer details."); }).catch(() => { if (live) failed("Could not load the customer details."); });
    return () => { live = false; };
  }, [quoteId]);

  const run = async (fn: () => Promise<{ ok: boolean; error?: string; data?: QuoteCustomerView }>, what: string = OP.saveCustomer) => {
    if (inFlight.current) return; // same-tick double click: the guard is a ref, not state
    inFlight.current = true;
    setLabel(what); setErr(null); setNotice(null); setEffectNote(null);
    try { const r = await fn(); if (r.ok && r.data) { setV(r.data); setDiff(null); const e = r.data.effect; if (e && (e.confirmationCleared || e.signoffCleared || e.returnedToRep || e.approvalSyncError)) { setEffectNote(effectText(e)); onQuoteChanged?.(); } } else setErr(r.error ?? "The customer was not changed. Nothing was saved; you can try again."); } catch { setErr("We could not confirm whether this was saved. Reload the page and check the customer shown before trying again."); } finally { inFlight.current = false; setLabel(null); setPicking(null); }
  };
  // The search panel always opens and closes EMPTY: no stale query, results or "no customers found" message.
  const resetSearch = () => { setQ(""); setHits([]); setSearched(null); };
  const search = async () => {
    setErr(null); setLabel(OP.searchCustomers); setHits([]); setSearched(null);
    try { const r = await searchQuoteCustomersForQuoteAction(q); if (r.ok) { setHits(r.data ?? []); setSearched(q.trim()); } else setErr(r.error ?? "Search failed."); }
    catch { setErr("Search failed. Please try again."); } finally { setLabel(null); }
  };
  // Choosing a contact: when that would withdraw the customer's confirmation, state it first and ask (the server refuses without confirmWithdrawal).
  const doChoose = (choice: ContactChoice, then: () => void, confirmWithdrawal: boolean, picking_?: string) => { if (picking_) setPicking(picking_); setNotice(null); void run(async () => { const r = await chooseQuoteContactAction(quoteId, choice, confirmWithdrawal); if (r.ok) then(); return r; }, "Saving the quotation contact…"); };
  const chooseContact = (choice: ContactChoice, label: string, then: () => void, picking_?: string) => {
    if (v?.contactChangeWithdrawsConfirmation) { setPendingContact({ choice, label }); return; }
    doChoose(choice, then, false, picking_);
  };
  const finishPick = (name: string, confirmReplace: boolean) => { setPicking(name); return run(async () => {
    const r = await selectQuoteCustomerAction(quoteId, name, confirmReplace);
    if (r.ok) { onPicked(r.data?.snapshot?.name.state === "present" ? r.data.snapshot.name.value : name); setHits([]); setQ(""); setChanging(false); setPending(null); }
    return r;
  }, "Reading the customer from Cin7…"); };
  // The first selection needs no confirmation; replacing an existing customer asks first (and the server insists on it too).
  const pick = (name: string) => { if (v?.snapshot) setPending({ kind: "replace", name }); else void finishPick(name, false); };
  const confirmPending = () => {
    if (!pending) return;
    if (pending.kind === "replace") void finishPick(pending.name, true);
    else void run(async () => { const r = await clearQuoteCustomerAction(quoteId, true); if (r.ok) { onPicked(""); setHits([]); setChanging(false); setPending(null); } return r; }, "Clearing the customer…");
  };
  const preview = async (apply: boolean) => {
    setLabel(apply ? "Applying the Cin7 changes…" : "Checking Cin7 for changes…"); setErr(null);
    try {
      const r = v?.addressRefreshable ? await refreshApprovedBillingAddressAction(quoteId, apply) : await refreshQuoteCustomerAction(quoteId, apply);
      if (r.ok && r.data) { setDiff(r.data.preview); setV(r.data.view); const e = r.data.view.effect; if (apply && e && (e.confirmationCleared || e.signoffCleared || e.returnedToRep || e.approvalSyncError)) { setEffectNote(effectText(e)); onQuoteChanged?.(); } } else setErr(r.error ?? "Refresh failed.");
    } catch { setErr("Refresh failed. Please try again."); } finally { setLabel(null); }
  };

  if (!v) return <p className="mt-4 text-sm text-slate-600">{err ?? "Loading customer details…"}</p>;
  if (!v.available) return <Alert tone="info">Cin7 customer lookup is not available yet. The typed customer name is used.</Alert>;
  const s = v.snapshot;
  const a = s?.billingAddress;
  const addressLines = a ? [[a.line1], [a.line2], [a.city, a.state, a.postcode], [a.country]].map((g) => g.map((f) => fieldValue(f)).filter(Boolean).join(", ")).filter(Boolean) : [];
  const canChange = v.editable && editable;
  const showSearch = canChange && (!s || changing);
  return (
    <div className="mt-4 space-y-3 rounded-md border border-slate-200 p-3" data-testid="customer-panel">
      {!s && <div className="flex flex-wrap items-center gap-2"><span className="text-sm font-semibold text-slate-800">Cin7 customer</span><Status tone="warning">Not selected</Status></div>}
      {err && <Alert tone="danger">{err}</Alert>}
      {label && <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm text-slate-600" data-testid="customer-busy"><Spinner />{label}</p>}
      {!canChange && <Alert tone="info">{v.lockedReason ?? "The customer cannot be changed here."}</Alert>}
      {pending && (
        <Alert tone="warning">
          <p className="font-medium" data-testid="replace-warning-title">{pending.kind === "replace" ? `Replace ${show(s?.name)} with ${pending.name}?` : `Clear the customer (${show(s?.name)}) from this quotation?`}</p>
          <p className="mt-1 text-sm">Before you confirm, this is what it does:</p>
          <ul className="mt-1 list-disc pl-4 text-sm" data-testid="replace-warning-effects">
            <li>The quotation contact and delivery email chosen for {show(s?.name)} are dropped; choose the contact again for the new customer.</li>
            <li>The price confirmation and any Estimator sign-off are withdrawn.</li>
            <li>{v.changeReturnsToRep ? "This quotation is in Estimator review: it returns to the Rep as a new revision." : "If the quotation is in Estimator review it returns to the Rep as a new revision."}</li>
            <li>The measurements, equipment, quantities and prices you entered are kept. The earlier customer snapshot stays in the history. Nothing is written to Cin7.</li>
          </ul>
          <div className="mt-2 flex gap-2">
            <Button type="button" className="min-h-11" disabled={busy} onClick={confirmPending}>{pending.kind === "replace" ? "Replace customer" : "Clear customer"}</Button>
            <Button type="button" className="min-h-11" variant="secondary" disabled={busy} onClick={() => { setPending(null); setChanging(false); resetSearch(); }}>Cancel</Button>
          </div>
        </Alert>
      )}
      {showSearch && !pending && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-sm"><span className="font-medium text-slate-700">Search by name, contact or email</span>
            <input className={inputCls} value={q} onChange={(e) => { setQ(e.target.value); setSearched(null); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (q.trim().length >= 2 && !busy) void search(); } }} /></label>
          <Button type="button" className="min-h-11" variant="secondary" onClick={() => void search()} disabled={busy || q.trim().length < 2} loading={label?.startsWith("Searching") ?? false}>{label?.startsWith("Searching") ? "Searching…" : "Search Cin7 customers"}</Button>
          {changing && <Button type="button" className="min-h-11" variant="secondary" disabled={busy} onClick={() => { setChanging(false); resetSearch(); }}>Keep current customer</Button>}
        </div>
      )}
      {showSearch && !pending && q.trim().length < 2 && <p className="text-sm text-slate-700" data-testid="search-min">Type at least 2 characters to search.</p>}
      {showSearch && !pending && searched !== null && hits.length === 0 && <p className="text-sm text-slate-600" data-testid="no-customer-results">No customers found for “{searched}”. Try part of the name, a contact name or an email.</p>}
      {showSearch && !pending && hits.length > 0 && (
        <ul className="divide-y rounded-md border border-slate-200 text-sm">
          {hits.map((h) => (
            <li key={h.name} className="flex items-center justify-between gap-2 p-2">
              <span><b>{h.name}</b>{h.tradingName ? ` (${h.tradingName})` : ""} · {h.contactName ?? "no contact"} · {h.email ?? "no email"} · {h.currency ?? "no currency"}</span>
              <Button type="button" className="min-h-11" variant="secondary" onClick={() => void pick(h.name)} disabled={busy} loading={picking === h.name}>Select</Button>
            </li>
          ))}
        </ul>
      )}
      {s && (
        <div data-testid="customer-summary">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h3 className="min-w-0 text-xl font-semibold text-slate-900" data-testid="customer-title">{s.tradingName.state === "present" ? s.tradingName.value : show(s.name)}</h3>
            {canChange && !changing && !pending && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => { resetSearch(); setChanging(true); }}>Change customer</Button>
                <Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => setPending({ kind: "clear" })}>Clear selection</Button>
              </div>
            )}
          </div>
          <DetailList className="mt-3" rows={[
            s.tradingName.state === "present" ? { label: "Registered name", value: show(s.name) } : { label: "", value: null },
            { label: "Currency", value: show(s.currency) },
            { label: "Payment terms", value: show(s.paymentTerm) },
            { label: "VAT number", value: show(s.vatNumber) },
            { label: "Billing address", value: a ? (addressLines.length ? addressLines.map((l, i) => <span key={i} className="block">{l}</span>) : "blank in Cin7") : "no billing address in Cin7" },
          ]} />
        </div>
      )}
      {v.currency?.status === "MISSING" && <Alert tone="warning">{v.currency.message}</Alert>}
      {v.currency?.status === "INCOMPATIBLE" && <Alert tone="danger">{v.currency.message}</Alert>}
      {s && v.issues.length > 0 && <Alert tone="warning"><ul className="list-disc pl-4">{v.issues.map((i) => <li key={i}>{i}</li>)}</ul></Alert>}
      {s && (
        <div className="space-y-3 border-t border-slate-200 pt-4" data-testid="contact-chooser">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="text-lg font-semibold text-slate-900" id={`${quoteId}-contact-label`}>Quotation contact</p>
            {v.editable && editable && (
              <div className="flex flex-wrap gap-2" role="group" aria-labelledby={`${quoteId}-contact-label`}>
                {s.contacts.length > 0 && <Button type="button" variant="secondary" className="min-h-11" aria-expanded={choosing || !s.chosenContact} disabled={busy} onClick={() => setChoosing((c) => !c)}>Change contact</Button>}
                {s.chosenContact?.source === "CIN7_CONTACT" && typeof v.selectedContactIndex === "number" && !isValidEmail(s.chosenContact.email ?? "") && <Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => setFix({ index: v.selectedContactIndex as number, email: s.chosenContact?.email ?? "", reason: "" })}>Correct email</Button>}
                <Button type="button" variant="secondary" className={`min-h-11 ${adding ? "border-primary" : ""}`} aria-expanded={adding} disabled={busy} onClick={() => setAdding((x) => !x)}>Quotation-only contact{adding ? "" : "…"}</Button>
              </div>
            )}
          </div>
          {s.chosenContact
            ? <div aria-live="polite">
                <DetailList rows={[{ label: "Contact", value: s.chosenContact.name, testId: "selected-contact" }, { label: "Email", value: s.chosenContact.email, testId: "send-to-line" }]} />
                {(s.chosenContact.source === "ENTERED" || s.chosenContact.emailCorrection) && <p className="mt-1 text-xs text-slate-600">{s.chosenContact.source === "ENTERED" ? "Quotation-only contact: this quotation only, not written to Cin7." : "Email corrected for this quotation; Cin7 is unchanged."}</p>}
                {notice && <p className="mt-1 text-sm text-slate-800">{notice}</p>}
              </div>
            : <p className="text-sm text-amber-900" data-testid="selected-contact" aria-live="polite">No contact selected.</p>}
          {v.editable && editable && (<>
          {(choosing || !s.chosenContact) && s.contacts.length > 0 && (
            <ul className="divide-y divide-slate-200 rounded-md border border-slate-200 text-sm" aria-label="Contacts held in Cin7 for this customer">
              {s.contacts.map((c, i) => {
                if (s.chosenContact?.source === "CIN7_CONTACT" && v.selectedContactIndex === i) return null;
                const em = fieldValue(c.email);
                const bad = !em || !isValidEmail(em);
                return (
                  <li key={i} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span className="min-w-0"><span className="block font-medium text-slate-900">{show(c.name)}</span><span className="block text-slate-700">{show(c.email)}</span></span>
                    {bad
                      ? <Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => setFix({ index: i, email: em ?? "", reason: "" })}>Correct email to use</Button>
                      : <Button type="button" variant="secondary" className="min-h-11" disabled={busy} loading={picking === `contact-${i}`} onClick={() => { chooseContact({ source: "CIN7_CONTACT", contactIndex: i }, show(c.name), () => { setNotice(`Contact set to ${show(c.name)}.`); setChoosing(false); }, `contact-${i}`); }}>Use this contact</Button>}
                  </li>
                );
              })}
            </ul>
          )}
          {s.contacts.length === 0 && <p className="text-sm text-slate-600">Cin7 holds no contacts for this customer; add a quotation-only contact.</p>}
          {pendingContact && (
            <Alert tone="warning">
              <p className="font-medium" data-testid="contact-withdraw-warning">Changing the contact withdraws the customer&apos;s confirmation (and returns the quotation to you if the Estimator is reviewing it)</p>
              <p className="mt-1 text-sm">The new contact ({pendingContact.label}) must confirm the amount again before you submit.</p>
              <div className="mt-2 flex gap-2">
                <Button type="button" className="min-h-11" disabled={busy} onClick={() => { const pc = pendingContact; setPendingContact(null); doChoose(pc.choice, () => { setFix(null); setAdding(false); }, true); }}>Change contact</Button>
                <Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => setPendingContact(null)}>Cancel</Button>
              </div>
            </Alert>
          )}
          {effectNote && <p role="status" className="text-sm font-medium text-amber-900" data-testid="confirmation-effect">{effectNote}</p>}
          {fix && (
            <div className="flex flex-wrap items-end gap-2 rounded-md border border-amber-300 bg-amber-50 p-2" data-testid="email-fix">
              <input className={inputCls} aria-label="Corrected email" placeholder="Corrected email" value={fix.email} onChange={(e) => setFix({ ...fix, email: e.target.value })} />
              <input className={inputCls} aria-label="Reason for the correction" placeholder="Reason (e.g. typo in Cin7)" value={fix.reason} onChange={(e) => setFix({ ...fix, reason: e.target.value })} />
              <Button type="button" className="min-h-11" disabled={busy} onClick={() => chooseContact({ source: "CIN7_CONTACT", contactIndex: fix.index, email: fix.email, correctionReason: fix.reason }, fix.email, () => setFix(null))}>Use corrected email</Button>
              <Button type="button" className="min-h-11" variant="secondary" disabled={busy} onClick={() => setFix(null)}>Cancel</Button>
              <p className="w-full text-xs text-slate-600">This quotation only. Cin7 is not changed.</p>
            </div>
          )}
          {adding && (
            <fieldset className="space-y-2 rounded-md border border-slate-200 p-2">
              <legend className="px-1 text-sm font-medium text-slate-700">Quotation-only contact</legend>
              <div className="flex flex-wrap items-end gap-2">
              <input className={inputCls} aria-label="Contact name" placeholder="Contact name" value={entered.name} onChange={(e) => setEntered({ ...entered, name: e.target.value })} />
              <input className={inputCls} aria-label="Delivery email" placeholder="Delivery email" value={entered.email} onChange={(e) => setEntered({ ...entered, email: e.target.value })} />
              <input className={inputCls} aria-label="Phone (optional)" placeholder="Phone (optional)" value={entered.phone} onChange={(e) => setEntered({ ...entered, phone: e.target.value })} />
              <Button type="button" className="min-h-11" disabled={busy} onClick={() => chooseContact({ source: "ENTERED", ...entered }, entered.name || "the quotation-only contact", () => { setAdding(false); setEntered({ name: "", email: "", phone: "" }); })}>Use this contact</Button>
              </div>
              <p className="text-xs text-slate-600">This quotation only; not written to Cin7.</p>
            </fieldset>
          )}
          </>)}
        </div>
      )}
      {s && (
        <details className="rounded-md border border-slate-200 p-2 text-sm" data-testid="customer-details">
          <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium text-slate-700">Details (Cin7 reference, history)</summary>
          <dl className="mt-2 grid gap-x-6 gap-y-1 md:grid-cols-2">
            <dt className="text-slate-600">Cin7 customer ID</dt><dd className="break-all">{s.cin7CustomerId}</dd>
            <dt className="text-slate-600">Customer snapshot</dt><dd>#{v.seq}</dd>
          </dl>
          {v.history.length > 0 && <p className="mt-2 text-xs text-slate-600">History: {v.history.map((h) => `#${h.seq}${h.cleared ? " cleared" : ""} ${h.by} ${formatSast(h.at)}`).join(" · ")}</p>}
          {((v.editable && editable) || v.addressRefreshable) && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button type="button" className="min-h-11" variant="secondary" disabled={busy} loading={label === "Checking Cin7 for changes…"} onClick={() => void preview(false)}>{v.addressRefreshable ? "Check Cin7 for a new billing address" : "Check Cin7 for changes"}</Button>
              {diff && diff.changes.length > 0 && !diff.applied && <Button type="button" className="min-h-11" disabled={busy} onClick={() => void preview(true)}>Apply {diff.changes.length} change{diff.changes.length === 1 ? "" : "s"}</Button>}
            </div>
          )}
          {diff && diff.withdrawsConfirmation && !diff.applied && <p className="mt-2 text-sm font-medium text-amber-900" data-testid="refresh-withdraws">Applying these changes withdraws the customer&apos;s confirmation (and returns the quotation to you if the Estimator is reviewing it).</p>}
          {diff && (diff.changes.length === 0
            ? <p className="mt-2 text-sm text-emerald-700">The snapshot matches Cin7.</p>
            : <ul className="mt-2 list-disc pl-5 text-sm">{diff.changes.map((c) => <li key={c.field}><b>{c.field}</b>: {c.before} → {c.after}{diff.applied ? " (applied)" : ""}</li>)}</ul>)}
        </details>
      )}
    </div>
  );
}
