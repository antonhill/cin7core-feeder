import "server-only";
import { testPdfEmailEnabled } from "@/lib/newquip-quotes/test-pdf-email";
// NewQuip quote page: the READ-ONLY views the page loads on open, kept out of the "use server" action files so that they can be shared by the individual actions AND the one-call
// page bundle (getQuotePageBundleAction) without ever becoming callable from the browser themselves. Every caller passes the database client and an Actor it has just authorised: nothing in here
// authorises, writes, or reaches Cin7.
import type { Actor, Db } from "./actor";
import { assertQuoteAccess, loadQuote } from "@/lib/newquip-quotes/quote-store";
import { customerFeaturesAvailable, isClearedRow, snapshotHistory } from "@/lib/newquip-quotes/customer-store";
import { canEditDraft } from "@/newquip/quote/workflow";
import { budgetSendRefusal, prepareBudget } from "@/lib/newquip-quotes/budget-quotation";
import { documentsAvailable, latestGovernance, latestProfile, listDocuments } from "@/lib/newquip-quotes/document-store";
import { readinessFor } from "@/lib/newquip-quotes/governance";
import { readinessRefusal } from "@/lib/newquip-quotes/commercial-readiness";
import { readinessToBlockers, type HandoverBlocker } from "@/newquip/quote/handover-status";
import { currentDocumentOf, effectiveValidUntil, expiredOn, sastDate } from "@/lib/newquip-portal/validity";
import { latestSnapshot } from "@/lib/newquip-quotes/customer-store";
import { currencyStatus, selectedContactIndex, snapshotIssues } from "@/lib/newquip-quotes/customer-snapshot";
import { describeProfileProblems, profileProblems } from "@/lib/newquip-quotes/company-profile";
import { listSends } from "@/lib/newquip-quotes/send-store";
import { COMMERCIAL_STATUS_LABEL, commercialStatus, evidenceCounts, listResponses, listReviews, portalAvailable, requiresAcceptance, standingOf } from "@/lib/newquip-quotes/acceptance";
import { listEvidence } from "@/lib/newquip-quotes/response-evidence";
import { listLinks } from "@/lib/newquip-quotes/response-links";
import { fieldValue } from "@/lib/newquip-quotes/customer-snapshot";
import { PREVIEW_EMAIL_ALLOWLIST, isRestricted, productionEmailBlocked } from "@/lib/approvals/email-policy";
import { emailConfigStatus } from "@/lib/email/resend";
import type { DeliveryView } from "./delivery-actions";
import type { QuoteDocumentsView } from "./document-actions";

const canRecordRole = (a: Actor) => a.roles.has("rep") || a.roles.has("manager");

export async function deliveryViewOf(db: Db, a: Actor, quoteId: string): Promise<DeliveryView> {
  const q = await assertQuoteAccess(db, a, quoteId);
  const restricted = isRestricted(process.env);
  const policy = { restricted, production: !restricted, allowlist: restricted ? [...PREVIEW_EMAIL_ALLOWLIST] : [], emailConfigured: emailConfigStatus().configured, productionEmailOff: productionEmailBlocked(process.env) };
  if (!(await documentsAvailable(db))) return { available: false, status: "NOT_APPROVED", statusLabel: "", requiresAcceptance: false, accepted: false, latestDocumentId: null, defaultTo: null, sends: [], responses: [], canSend: false, canRecord: false, portal: false, responseContacts: [], deliveryContact: null, canReview: false, links: { state: "NONE", expiresOn: null }, contactEmails: [], policy };
  const [docs, sends, responses] = await Promise.all([listDocuments(db, a.orgId, quoteId), listSends(db, a.orgId, quoteId), listResponses(db, a.orgId, quoteId)]);
  const latest = currentDocumentOf(docs);
  const snap = await latestSnapshot(db, a.orgId, quoteId);
  const portal = await portalAvailable(db);
  const [reviews, evidence, files, links] = portal ? await Promise.all([listReviews(db, a.orgId, quoteId), evidenceCounts(db, a.orgId, quoteId), listEvidence(db, a.orgId, quoteId), listLinks(db, a.orgId, quoteId)]) : [[], new Map<string, number>(), [], []];
  const status = commercialStatus(q, latest, sends, responses, reviews, evidence);
  const docSnap = latest ? (await db.from("newquip_quote_customers").select("snapshot").eq("org_id", a.orgId).eq("id", latest.customer_snapshot_id).maybeSingle()).data as { snapshot: import("@/lib/newquip-quotes/customer-snapshot").CustomerSnapshot } | null : null;
  const mineLinks = latest ? links.filter((l) => l.document_id === latest.id) : [];
  const liveLink = mineLinks.find((l) => !l.revoked_at && new Date(l.expires_at).getTime() > Date.now());
  const linkState = liveLink ? "ACTIVE" as const : mineLinks.length === 0 ? "NONE" as const : mineLinks.every((l) => l.revoked_at) ? "REVOKED" as const : "EXPIRED" as const;
  const current = !!latest && latest.revision === q.revision && latest.baseline_hash === q.baseline_hash && q.state === "MANAGER_APPROVED_FINAL";
  const extensions = latest ? (await latestGovernance(db, a.orgId)).extensions : [];
  const until = latest ? effectiveValidUntil(latest, extensions) : null;
  const expired = expiredOn(until, sastDate());
  const validity = latest && until ? { until, expired, canExtend: current && a.roles.has("manager") && !a.demo && status !== "CUSTOMER_ACCEPTED", extensions: extensions.filter((x) => x.documentId === latest.id).map((x) => ({ until: x.until, reason: x.reason, by: x.by, at: x.at })) } : null;
  const evidenceNeeded = status === "ACCEPTANCE_PENDING_VERIFICATION" && !!latest && responses.filter((r) => r.document_id === latest.id).slice(0, 1).some((r) => standingOf(r, reviews, evidence) === "EVIDENCE_MISSING");
  return {
    validity,
    available: true, evidenceNeeded, status, statusLabel: evidenceNeeded ? "Acceptance recorded: evidence needed" : COMMERCIAL_STATUS_LABEL[status], requiresAcceptance: requiresAcceptance(q), accepted: status === "CUSTOMER_ACCEPTED",
    latestDocumentId: latest?.id ?? null, defaultTo: latest?.content.customer.contactEmail ?? null,
    sends: sends.map((s) => ({ id: s.id, documentId: s.document_id, status: s.status, to: s.to_emails, cc: s.cc_emails, suppressed: s.suppressed_emails, alternatives: s.alternative_recipients ?? [], alternativeReason: s.alternative_reason, subject: s.subject, sentBy: s.sent_by_email, at: s.attempted_at ?? s.created_at, providerMessageId: s.provider_message_id, error: s.last_error, resendOf: s.resend_of, resendReason: s.resend_reason })),
    responses: responses.map((r) => {
      const rv = reviews.find((x) => x.response_id === r.id);
      return {
        id: r.id, documentId: r.document_id, response: r.response, contact: r.contact_name, respondedOn: r.responded_on, evidence: r.evidence_ref, note: r.note, recordedBy: r.recorded_by_email, at: r.created_at,
        origin: r.origin ?? "STAFF", standing: standingOf(r, reviews, evidence), contactEmail: r.contact_email ?? null, contactSource: r.contact_source ?? null, company: r.contact_company ?? null, exceptionReason: r.exception_reason ?? null, authorityConfirmed: r.authority_confirmed ?? false,
        files: files.filter((f) => f.response_id === r.id).map((f) => ({ id: f.id, fileName: f.file_name, type: f.content_type, bytes: f.byte_size, sha256: f.sha256, uploadedBy: f.uploaded_by_email, at: f.created_at, description: f.description })),
        review: rv ? { decision: rv.decision, note: rv.note, by: rv.reviewed_by_email, at: rv.created_at } : null,
      };
    }),
    portal, deliveryContact: latest ? { name: latest.content.customer.contactName, email: latest.content.customer.contactEmail } : null,
    responseContacts: (docSnap?.snapshot.contacts ?? []).map((c, index) => ({ index, name: fieldValue(c.name) ?? "", email: fieldValue(c.email) })).filter((c) => c.name),
    canReview: current && canRecordRole(a), links: { state: linkState, expiresOn: liveLink?.expires_at.slice(0, 10) ?? null },
    canSend: current && a.roles.has("rep") && status !== "CUSTOMER_ACCEPTED" && !expired, canRecord: current && canRecordRole(a),
    contactEmails: [...new Set([...(snap?.snapshot.contacts ?? []).map((c) => (c.email.state === "present" ? c.email.value : "")), snap?.snapshot.chosenContact?.email ?? ""].filter(Boolean))],
    policy,
  };
}


/** The issued documents of a quotation and what blocks issuing another (the body of getQuoteDocumentsAction). */
export async function documentsViewOf(db: Db, a: Actor, quoteId: string): Promise<QuoteDocumentsView> {
  const q = await assertQuoteAccess(db, a, quoteId);
  if (!(await documentsAvailable(db))) return { available: false, documents: [], blockers: [], previewAvailable: false, canIssue: false };
  const docs = await listDocuments(db, a.orgId, quoteId);
  const blockers: string[] = [];
  const items: HandoverBlocker[] = []; // the same blockers as structured, actionable items (the strings above stay for the existing consumers)
  const warnings: HandoverBlocker[] = []; let approvable: Array<{ key: import("@/lib/newquip-quotes/commercial-readiness").ReadinessKey; values: string[] }> = [];
  const internalViewer = a.roles.has("estimator") || a.roles.has("manager");
  let profileBlocked = false; let previewAvailable = false;
  if (q.state !== "MANAGER_APPROVED_FINAL") { blockers.push("The quotation must be approved by a Manager before a customer document can be issued."); items.push({ id: "approval", severity: "blocker", text: "The quotation has not been approved by a Manager yet", owner: "Manager", next: "A Manager approves it in Approve or Return.", where: { kind: "phase", phase: 3, label: "Go to Approve or Return" } }); }
  else {
    const s = await latestSnapshot(db, a.orgId, quoteId);
    const snap = s ? snapshotIssues(s.snapshot) : ["Select the customer from Cin7."];
    blockers.push(...snap);
    for (const t of snap) items.push({ id: `customer:${t}`, severity: "blocker", text: t, owner: "Rep", next: "The Rep fixes this on the customer step of Configure & Submit.", where: { kind: "phase", phase: 1, label: "Go to Configure & Submit" } });
    const prof = (await latestProfile(db, a.orgId))?.profile;
    const problems = profileProblems(prof);
    if (problems.length) { profileBlocked = true; blockers.push(`The company details cannot be used on a customer document: ${describeProfileProblems(problems).join("; ")}.`); }
    const view = await readinessFor(db, a.orgId, quoteId, process.env);
    if (!problems.length) {
      const refusal = view.demonstration ? null : readinessRefusal(view.items);
      if (refusal) blockers.push(`The quotation is ${refusal}`);
    }
    const mapped = readinessToBlockers({ rows: view.items, demonstration: view.demonstration, internalViewer });
    const company = problems.length ? describeProfileProblems(problems).join("; ") : undefined;
    items.push(...mapped.blockers.map((b) => (b.id === "company" && company ? { ...b, detail: company } : b)));
    warnings.push(...mapped.warnings);
    if (a.roles.has("manager") && !a.demo) approvable = view.items.filter((r) => r.status === "provisional").map((r) => ({ key: r.key, values: r.values }));
    const latestDoc = docs.find((d) => d.content.testOnly !== true);
    if (latestDoc && latestDoc.revision === q.revision && latestDoc.baseline_hash === q.baseline_hash) {
      const until = effectiveValidUntil(latestDoc, (await latestGovernance(db, a.orgId)).extensions);
      if (expiredOn(until, sastDate())) { blockers.push(`The quotation expired on ${until}. A Manager can extend its validity.`); items.push({ id: "expired", severity: "blocker", text: `The quotation expired on ${until}`, owner: "Manager", next: "A Manager extends its validity under Customer delivery.", where: null }); }
    }
    // The TEST-ONLY preview needs only a complete, buildable profile (placeholder wording is tolerated); it never issues, stores or sends anything.
    previewAvailable = profileBlocked && s != null && snapshotIssues(s.snapshot).length === 0 && profileProblems(prof, { lenient: true }).length === 0;
  }
  return { available: true, blockers, handover: { blockers: items, warnings, approvable }, previewAvailable, testEmailAvailable: previewAvailable && testPdfEmailEnabled(process.env), canIssue: (a.roles.has("rep") || a.roles.has("manager")) && blockers.length === 0,
    documents: docs.map((d) => ({ id: d.id, version: d.version, revision: d.revision, issuedAt: d.created_at, issuedBy: d.issued_by_email, byteSize: d.byte_size, contentHash: d.content_hash })) };
}

export async function customerViewOf(db: Db, a: Actor, quoteId: string, effect?: import("./customer-actions").ConfirmationEffect): Promise<import("./customer-actions").QuoteCustomerView> {
  const q = await loadQuote(db, a.orgId, quoteId);
  if (!q) throw new Error("Quote not found.");
  if (!(await customerFeaturesAvailable(db))) return { available: false, snapshot: null, snapshotId: null, seq: null, issues: [], currency: null, editable: false, lockedReason: null, changeReturnsToRep: false, confirmationRecorded: false, contactChangeWithdrawsConfirmation: false, selectedContactIndex: null, confirmationContact: null, history: [] };
  const [s, hist] = await Promise.all([latestSnapshot(db, a.orgId, quoteId), snapshotHistory(db, a.orgId, quoteId)]);
  // confirmationContact is exposed only while a pre-approval confirmation is actually on the quotation
  return {
    ...(effect ? { effect } : {}),
    available: true, snapshot: s?.snapshot ?? null, snapshotId: s?.id ?? null, seq: s?.seq ?? null, issues: s ? snapshotIssues(s.snapshot) : ["Select the customer from Cin7."],
    currency: s ? currencyStatus(s.snapshot) : null, selectedContactIndex: s ? selectedContactIndex(s.snapshot) : null, confirmationContact: q.customer_confirmed_cents != null ? s?.snapshot.confirmationContact ?? null : null, editable: a.roles.has("rep") && canEditDraft(a.roles, q.state),
    addressRefreshable: q.state === "MANAGER_APPROVED_FINAL" && (a.roles.has("rep") || a.roles.has("manager")),
    lockedReason: q.state === "MANAGER_APPROVED_FINAL" ? "This quotation is approved, so its customer cannot be changed. Start a new quotation (or a variation) for a different customer." : !a.roles.has("rep") ? "Only a Rep can change the customer." : null,
    changeReturnsToRep: q.state === "ESTIMATOR_REVIEW",
    confirmationRecorded: q.customer_confirmed_cents != null,
    contactChangeWithdrawsConfirmation: q.customer_confirmed_cents != null && s?.snapshot.confirmationContact?.source === "QUOTATION_CONTACT",
    history: hist.map((h) => ({ seq: h.seq, by: h.captured_by_email, at: h.created_at, reason: h.reason, cleared: isClearedRow(h) })),
  };
}

/** The Budget panel's status (READ-ONLY): what getBudgetStatusAction returns, for an Actor the caller has already authorised and checked against the quotation. */
export async function budgetStatusOf(db: Db, a: Actor, quoteId: string): Promise<import("./budget-actions").BudgetStatus> {
    if (!a.roles.has("rep") && !a.roles.has("estimator") && !a.roles.has("manager")) throw new Error("Not authorised.");
    if (!/^[0-9a-f-]{36}$/i.test(quoteId)) throw new Error("Quotation not found.");
    const prep = await prepareBudget(db, a.orgId, quoteId, process.env);
    const prof = await latestProfile(db, a.orgId);
    const problems = prof ? describeProfileProblems(profileProblems(prof.profile)) : ["no company details have been saved"];
    const refusal = a.roles.has("rep") ? budgetSendRefusal(process.env, !!prof && problems.length === 0, problems) : "Only a Rep sends a budget quotation.";
    const testRecipient = isRestricted(process.env) ? (process.env.NEWQUIP_UAT_TEST_CUSTOMER_EMAIL?.trim() || "anton@sparkconsulting.co.za").toLowerCase() : null;
    return { canSend: !refusal, blockedReason: refusal, testMode: prep.testMode, draftHash: prep.draftHash, draftRef: prep.model.quote.draftRef, complete: prep.model.complete, unpricedCount: prep.model.unpriced.count, unpricedItems: prep.model.unpriced.items, provisionalCount: prep.model.provisional.count, testRecipient };
}

/** The commercial-readiness panel (READ-ONLY), for an Actor the caller has already authorised and checked to be an Estimator or Manager. */
export async function readinessPanelOf(db: Db, a: Actor, quoteId: string): Promise<import("./governance-actions").ReadinessPanelView> {
  const v = await readinessFor(db, a.orgId, quoteId, process.env);
  return {
    demonstration: v.demonstration, canApprove: a.roles.has("manager") && !a.demo, // a Manager signed in as themselves (a demonstration identity records no commercial act)
    rows: v.items.map((i) => {
      const record = i.status === "approved" ? [...v.approvals].reverse().find((x) => x.item === i.key && x.values.some((value) => i.values.includes(value))) : undefined;
      return { key: i.key, label: i.label, status: i.status, values: i.values, approvedBy: record?.by ?? null, approvedAt: record?.at ?? null };
    }),
  };
}
