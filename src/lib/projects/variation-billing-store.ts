import "server-only";
// Projects - variation BILLING persistence. LOCAL ONLY: no Cin7, no fetch (pinned by no-cin7-write.test.ts). Every query is org-scoped.
//
// An APPROVED variation is billed through its own BILLING PROJECT (a child of the BASE project, migration 0105). That project reuses the
// unmodified claim engine, progress, approvals and Cin7 posting machinery, and carries exactly one VARIATION Cin7 Sale. Consolidated
// reporting is a read over the parent and its billing projects. Nothing here creates or changes a Cin7 document.
import type { createServiceRoleClient } from "@/supabase/server";
import { checkSchedule } from "./claim-engine";
import { NEGATIVE_VARIATION_UNSUPPORTED } from "./variations";
import { variationScope } from "./product-scope";
import { loadProjectView } from "./project-store";
import { listPostings } from "./cin7-posting-store";
import { isStalePending } from "./cin7-posting";
import { loadCreation } from "./cin7-sale-creation-store";
import type { ProjectView } from "./project-view";
import { assertNotPendingApproval } from "@/lib/approvals/pending-guard";
import { buildConsolidatedCommercial, type ConsolidatedCommercial, type ReportScopeInput } from "./consolidated-report";
import { scheduleToStages, validateVariationSchedule, type ScheduleStageInput } from "./variation-schedule";

type Db = ReturnType<typeof createServiceRoleClient>;
function fail(message: string): never {
  throw new Error(message);
}

export interface VariationStageRow { id: string; variation_id: string; sort_order: number; name: string; bps: number }

export async function listVariationStages(db: Db, orgId: string, variationId: string): Promise<VariationStageRow[]> {
  const r = await db.from("project_variation_stages").select("*").eq("org_id", orgId).eq("variation_id", variationId);
  if (r.error) {
    if (/does not exist|schema cache/i.test(r.error.message)) return []; // deploy-order safety (migration 0105 not applied yet)
    fail(`load variation schedule: ${r.error.message}`);
  }
  return ((r.data ?? []) as VariationStageRow[]).sort((a, b) => a.sort_order - b.sort_order);
}

async function loadVariation(db: Db, orgId: string, projectId: string, variationId: string) {
  const v = await db.from("project_variations").select("id, code, title, amount_cents, status, project_id").eq("org_id", orgId).eq("project_id", projectId).eq("id", variationId).maybeSingle();
  if (v.error) fail(v.error.message);
  if (!v.data) fail("Variation not found in this project.");
  return v.data as { id: string; code: string; title: string; amount_cents: number; status: string; project_id: string };
}

/** Writes a variation's billing schedule while it is DRAFT (default: one 100% stage). Replaces any earlier draft schedule. */
export async function saveDraftSchedule(db: Db, orgId: string, projectId: string, variationId: string, stages: readonly ScheduleStageInput[]): Promise<void> {
  const check = validateVariationSchedule(stages);
  if (!check.ok) fail(check.error);
  const v = await loadVariation(db, orgId, projectId, variationId);
  if (v.status !== "DRAFT") fail(`A ${v.status} variation's schedule is frozen. Use a controlled amendment.`);
  await assertNotPendingApproval(db, orgId, "VARIATION", variationId);
  const del = await db.from("project_variation_stages").delete().eq("org_id", orgId).eq("variation_id", variationId);
  if (del.error) fail(`replace schedule: ${del.error.message}`);
  const ins = await db.from("project_variation_stages").insert(stages.map((s, i) => ({ org_id: orgId, variation_id: variationId, sort_order: i + 1, name: s.name.trim(), bps: s.bps }))).select("id");
  if (ins.error) fail(`save schedule: ${ins.error.message}`);
}

/**
 * The CONTROLLED amendment of an APPROVED variation's schedule (also how a variation approved before schedules existed, such as V001,
 * first receives one - always an explicit manager action, never automatic). The database function audits it, rebalances the billing
 * project's stages in the same transaction, and refuses once the billing project has any claim or progress.
 */
export async function amendVariationSchedule(
  db: Db, gates: { isManager: boolean }, email: string,
  input: { orgId: string; projectId: string; variationId: string; stages: readonly ScheduleStageInput[]; reason: string },
): Promise<void> {
  if (!gates.isManager) fail("Only a manager (the NewQuip Manager role; elsewhere an org owner/admin) can amend a variation's billing schedule.");
  if (!input.reason.trim()) fail("A reason is required to amend a billing schedule.");
  const check = validateVariationSchedule(input.stages);
  if (!check.ok) fail(check.error);
  const v = await loadVariation(db, input.orgId, input.projectId, input.variationId);
  if (v.status !== "APPROVED") fail("Only an APPROVED variation's schedule is amended; a DRAFT is simply edited.");
  const r = await db.rpc("amend_variation_schedule", {
    p_org: input.orgId, p_variation: input.variationId, p_stages: input.stages.map((s) => ({ name: s.name.trim(), bps: s.bps })), p_reason: input.reason.trim(), p_email: email,
  });
  if (r.error) fail(r.error.message);
}

/**
 * Creates the BILLING PROJECT for ONE approved variation: its own stages (the schedule's percentages split into cents, summing exactly to
 * the approved amount), the parent's customer/tax/instance, then ACTIVE. Idempotent by the database's one-per-variation unique index:
 * a second call returns the existing project rather than creating another. Never touches the variation or the parent.
 */
export async function createVariationBillingProject(
  db: Db, gates: { isManager: boolean }, email: string,
  input: { orgId: string; projectId: string; variationId: string; /** The variation's physical products, entered ONCE here (controlled scope addition); every later step inherits them. */ products?: Array<{ sku: string; description: string; quantity: number }> },
): Promise<{ billingProjectId: string; created: boolean }> {
  if (!gates.isManager) fail("Only a manager (the NewQuip Manager role; elsewhere an org owner/admin) can start variation billing.");
  const v = await loadVariation(db, input.orgId, input.projectId, input.variationId);
  if (v.status !== "APPROVED") fail(`Only an APPROVED variation can be billed (this one is ${v.status}).`);
  if (v.amount_cents < 0) fail(NEGATIVE_VARIATION_UNSUPPORTED);
  if (!(v.amount_cents > 0)) fail("A variation must have a positive value to be billed.");
  const existing = await db.from("projects").select("id").eq("org_id", input.orgId).eq("variation_id", input.variationId).maybeSingle();
  if (existing.error) fail(existing.error.message);
  if (existing.data) return { billingProjectId: (existing.data as { id: string }).id, created: false };

  const parentQ = await db.from("projects").select("*").eq("org_id", input.orgId).eq("id", input.projectId).maybeSingle();
  if (parentQ.error) fail(parentQ.error.message);
  const parent = parentQ.data as Record<string, unknown> | null;
  if (!parent) fail("Project not found.");
  const p = parent as Record<string, unknown>;
  if (p.status !== "ACTIVE") fail("The project must be ACTIVE to bill a variation.");
  if (p.billing_scope && p.billing_scope !== "BASE") fail("A variation billing project cannot itself carry variations.");

  const scope = variationScope(v.code, input.products ?? []);
  if (!scope.ok) fail(scope.error);
  const schedule = await listVariationStages(db, input.orgId, input.variationId);
  if (schedule.length === 0) fail("This variation has no billing schedule yet. A manager must set one (controlled amendment) before billing can start.");
  const stages = scheduleToStages(v.amount_cents, schedule.map((s) => ({ name: s.name, bps: s.bps })));
  checkSchedule(v.amount_cents, stages.map((s, i) => ({ id: String(i), name: s.name, valueCents: s.valueCents })));

  const ins = await db.from("projects").insert({
    org_id: input.orgId, instance_id: p.instance_id, project_reference: `${p.project_reference as string}-${v.code}`, name: `${p.name as string} - ${v.code} ${v.title}`,
    cin7_customer_id: p.cin7_customer_id, customer_name: p.customer_name, originating_quote_ref: p.originating_quote_ref, originating_quote_id: p.originating_quote_id,
    original_contract_cents: v.amount_cents, currency: p.currency, tax_rule: p.tax_rule, tax_rate_bps: p.tax_rate_bps, tax_inclusive: p.tax_inclusive,
    salesperson: p.salesperson, project_manager: p.project_manager, status: "DRAFT",
    billing_scope: "VARIATION", parent_project_id: input.projectId, variation_id: input.variationId,
    baseline_snapshot: { kind: "VARIATION_BILLING", variationId: v.id, variationCode: v.code, parentProjectId: input.projectId, schedule: stages, physicalScope: scope.items },
    created_by_email: email,
  }).select("id").single();
  if (ins.error || !ins.data) fail(`create variation billing project: ${ins.error?.message ?? "no row"}`);
  const billingProjectId = (ins.data as { id: string }).id;
  const st = await db.from("project_stages").insert(stages.map((s, i) => ({ org_id: input.orgId, project_id: billingProjectId, sort_order: i + 1, name: s.name, description: null, value_cents: s.valueCents }))).select("id");
  if (st.error) fail(`create variation stages: ${st.error.message}`);
  const act = await db.from("projects").update({ status: "ACTIVE" }).eq("org_id", input.orgId).eq("id", billingProjectId);
  if (act.error) fail(`activate variation billing project: ${act.error.message}`);
  return { billingProjectId, created: true };
}

// ── consolidation (READ-ONLY) ───────────────────────────────────────────────

export interface ScopeSummary {
  scope: "BASE" | "VARIATION";
  projectId: string;
  projectReference: string;
  variationCode: string | null;
  contractCents: number;
  earnedCents: number;
  committedCents: number;
  claimableCents: number;
  remainingCents: number;
}
export interface ConsolidatedProject {
  /** Why the project cannot be closed yet (see closureBlockers). */
  closureBlockers: string[];
  base: ProjectView;
  scopes: ScopeSummary[];
  /** Approved variations that have no billing project yet (not yet billable). */
  unbilledApprovedVariations: Array<{ id: string; code: string; amountCents: number }>;
  totals: { contractCents: number; earnedCents: number; committedCents: number; claimableCents: number; remainingCents: number };
}

/**
 * BASE project plus its variation billing projects, summed. `contractCents` for the whole project is the BASE original contract plus the
 * variations that HAVE a billing project; an approved variation with no billing project is listed separately, never silently included
 * in billable figures and never lost from the revised contract shown on the BASE view.
 */
export async function loadConsolidatedProject(db: Db, orgId: string, projectId: string): Promise<ConsolidatedProject | null> {
  const base = await loadProjectView(db, orgId, projectId);
  if (!base) return null;
  if ((base.project as { billing_scope?: string }).billing_scope === "VARIATION") fail("Load the BASE project; this is a variation billing project.");
  const kids = await db.from("projects").select("id").eq("org_id", orgId).eq("parent_project_id", projectId);
  if (kids.error) {
    if (!/does not exist|schema cache|column/i.test(kids.error.message)) fail(`load variation billing projects: ${kids.error.message}`);
  }
  const childIds = ((kids.data ?? []) as Array<{ id: string }>).map((k) => k.id);
  const children: ProjectView[] = [];
  for (const id of childIds) { const v = await loadProjectView(db, orgId, id); if (v) children.push(v); }

  const summary = (view: ProjectView, scope: "BASE" | "VARIATION", code: string | null): ScopeSummary => ({
    scope, projectId: view.project.id, projectReference: view.project.project_reference, variationCode: code,
    contractCents: view.commercial.originalContractCents,
    earnedCents: view.commercial.earnedCents, committedCents: view.commercial.committedCents,
    claimableCents: view.commercial.claimableCents, remainingCents: view.commercial.remainingCents,
  });
  const byVar = new Map(base.variations.map((v) => [v.id, v]));
  const scopes: ScopeSummary[] = [
    summary(base, "BASE", null),
    ...children.map((c) => summary(c, "VARIATION", byVar.get((c.project as { variation_id?: string }).variation_id ?? "")?.code ?? null)),
  ];
  const billed = new Set(children.map((c) => (c.project as { variation_id?: string }).variation_id));
  const unbilledApprovedVariations = base.variations.filter((v) => v.status === "APPROVED" && !billed.has(v.id)).map((v) => ({ id: v.id, code: v.code, amountCents: v.amount_cents }));
  const sum = (f: (s: ScopeSummary) => number) => scopes.reduce((n, s) => n + f(s), 0);
  return {
    base, scopes, unbilledApprovedVariations, closureBlockers: await closureBlockers(db, orgId, projectId),
    totals: { contractCents: sum((s) => s.contractCents), earnedCents: sum((s) => s.earnedCents), committedCents: sum((s) => s.committedCents), claimableCents: sum((s) => s.claimableCents), remainingCents: sum((s) => s.remainingCents) },
  };
}

// ── closure blockers (READ-ONLY mirror of the database rule in migration 0106) ───────────────

const TERMINAL = new Set(["COMPLETED", "CLOSED", "CANCELLED"]);

/** What is still unresolved on ONE project: unfinished claims, approved claims without a Cin7 invoice, unreconciled/uncertain/mismatched postings, an unfinished Sale creation. */
export async function unresolvedItems(db: Db, orgId: string, projectId: string): Promise<string[]> {
  const out: string[] = [];
  const view = await loadProjectView(db, orgId, projectId);
  const postings = await listPostings(db, orgId, projectId);
  const invoiced = new Set(postings.filter((p) => p.posting_state === "CREATED" || p.posting_state === "RECONCILED").map((p) => p.claim_id));
  for (const c of view?.claims ?? []) {
    if (["DRAFT", "READY_FOR_APPROVAL", "CIN7_PENDING", "FAILED_UNCERTAIN"].includes(c.status)) out.push(`claim ${c.claim_number} is ${c.status}`);
    if (c.status === "APPROVED" && !invoiced.has(c.id)) out.push(`approved claim ${c.claim_number} has no Cin7 invoice`);
  }
  for (const p of postings) {
    if (["PENDING", "FAILED_UNCERTAIN", "CREATED"].includes(p.posting_state) || p.last_error_code === "AMOUNT_MISMATCH") {
      out.push(`Cin7 posting ${p.cin7_invoice_number ?? p.memo} is ${p.posting_state}${p.last_error_code === "AMOUNT_MISMATCH" ? " with an amount mismatch" : ""}`);
    }
  }
  const cr = await loadCreation(db, orgId, projectId);
  if (cr && ["PENDING", "CREATED", "FAILED_UNCERTAIN"].includes(cr.creation_state)) out.push(`Cin7 Sale creation is ${cr.creation_state}`);
  return out.sort();
}

/**
 * Why a project cannot be completed/closed/cancelled yet, because of its variation billing scopes (a parent) or its own unresolved items
 * (a variation scope). Empty = nothing blocks. The database enforces the same rule on the status change itself.
 */
export async function closureBlockers(db: Db, orgId: string, projectId: string): Promise<string[]> {
  const me = await db.from("projects").select("*").eq("org_id", orgId).eq("id", projectId).maybeSingle();
  if (me.error) fail(me.error.message);
  const self = me.data as { billing_scope?: string; project_reference: string } | null;
  if (!self) fail("Project not found.");
  const out: string[] = [];
  const kids = await db.from("projects").select("*").eq("org_id", orgId).eq("parent_project_id", projectId);
  if (kids.error && !/does not exist|schema cache|column/i.test(kids.error.message)) fail(kids.error.message);
  for (const k of (kids.data ?? []) as Array<{ id: string; project_reference: string; status: string }>) {
    if (!TERMINAL.has(k.status)) out.push(`variation scope ${k.project_reference} is still ${k.status}`);
    for (const u of await unresolvedItems(db, orgId, k.id)) out.push(`${k.project_reference}: ${u}`);
  }
  if (self.billing_scope === "VARIATION") out.push(...(await unresolvedItems(db, orgId, projectId)));
  return out;
}

// ── consolidated COMMERCIAL report (READ-ONLY; no Cin7 call) ─────────────────


/** Contract, claims and Cin7 invoices of the BASE scope and every variation, each counted once. Reads only Supabase. */
export async function loadConsolidatedCommercial(db: Db, orgId: string, projectId: string): Promise<ConsolidatedCommercial | null> {
  const c = await loadConsolidatedProject(db, orgId, projectId);
  if (!c) return null;
  const byVar = new Map(c.base.variations.map((v) => [v.code, v]));
  const inputs: ReportScopeInput[] = [];
  for (const s of c.scopes) {
    const view = s.scope === "BASE" ? c.base : await loadProjectView(db, orgId, s.projectId);
    const postings = await listPostings(db, orgId, s.projectId);
    const live = postings.filter((p) => p.posting_state === "CREATED" || p.posting_state === "RECONCILED");
    const numberByClaim = new Map(live.map((p) => [p.claim_id, p.cin7_invoice_number]));
    inputs.push({
      scope: s.scope, label: s.scope === "BASE" ? "Original contract" : `${s.variationCode} variation`, projectId: s.projectId,
      contractCents: s.contractCents, claimableCents: s.claimableCents, billingStarted: true,
      claims: (view?.claims ?? []).map((cl) => ({ claimNumber: cl.claim_number, status: cl.status, subtotalCents: cl.subtotal_cents, totalCents: cl.total_cents, invoiceNumber: numberByClaim.get(cl.id) ?? null, postingState: cl.cin7Status.postingState, reconciled: cl.cin7Status.reconciled, mismatch: cl.cin7Status.mismatch, stalePending: cl.cin7Status.stalePending })),
      invoices: live.map((p) => ({ invoiceNumber: p.cin7_invoice_number, amountExVatCents: p.amount_ex_vat_cents, totalCents: p.total_cents, state: p.posting_state })),
    });
  }
  // Approved variations whose billing has not started are part of the revised contract but have no billing project to report from.
  for (const u of c.unbilledApprovedVariations) {
    inputs.push({ scope: "VARIATION", label: `${u.code} variation`, projectId: `unbilled:${u.id}`, contractCents: byVar.get(u.code)?.amount_cents ?? u.amountCents, claimableCents: 0, claims: [], invoices: [], billingStarted: false });
  }
  return buildConsolidatedCommercial(inputs);
}

/**
 * The Cin7 Sale number already stored against each given billing project (project_cin7_sale_links.cin7_sale_number). READ ONLY: no Cin7 call, no write.
 * Org-scoped, and only the projects asked for are read. A project WITH a link has a key: its value is the stored number, or null when the link carries no number.
 * A project with no link has no key. A number is never inferred.
 */
export async function loadSaleNumbersByProject(db: Db, orgId: string, projectIds: readonly string[]): Promise<Record<string, string | null>> {
  if (projectIds.length === 0) return {};
  const r = await db.from("project_cin7_sale_links").select("project_id, cin7_sale_number").eq("org_id", orgId).in("project_id", [...projectIds]);
  if (r.error) fail(`load Cin7 Sale numbers: ${r.error.message}`);
  const out: Record<string, string | null> = {};
  for (const row of (r.data ?? []) as Array<{ project_id: string; cin7_sale_number: string | null }>) out[row.project_id] = row.cin7_sale_number || null;
  return out;
}

/** variation id -> Sale number (or null: linked, number not recorded), joining each variation's own billing project to that project's link. A variation whose project has no link is absent. */
export function saleNumbersByVariation(billingProjectByVariation: Record<string, string>, numberByProject: Record<string, string | null>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [variationId, projectId] of Object.entries(billingProjectByVariation)) if (projectId in numberByProject) out[variationId] = numberByProject[projectId];
  return out;
}

/** What the compact variation summary says about Cin7 reconciliation, counted from the variation's OWN billing project's invoice postings. */
export interface ReconciliationSummary {
  /** Cin7 invoices that exist (posting CREATED or RECONCILED). */
  invoices: number;
  /** Of those, the ones Toolbox has reconciled against Cin7. */
  reconciled: number;
  /** Invoices that exist, have not been reconciled, and have no recorded mismatch (CREATED). */
  awaiting: number;
  /** Invoices whose last reconciliation recorded an amount mismatch (CREATED with AMOUNT_MISMATCH): the evidence is shown, never reduced to "awaiting". */
  mismatched: number;
  /** Postings whose outcome is not known (FAILED_UNCERTAIN, or a PENDING older than the stale window): they may have created an invoice and must be reconciled. */
  uncertain: number;
  /** Postings still within the normal in-flight window (PENDING, not stale): a post is running; nothing to act on yet. */
  inProgress: number;
  /** Postings Cin7 confirmed created nothing (FAILED_CONFIRMED_NO_WRITE): no invoice exists and posting can be retried. */
  retryable: number;
  /** Ex-VAT total of every posting that accounts for committed value (all but a confirmed no-write failure): committed value above this has no posting at all. */
  postingExVatCents: number;
}
export interface PostingStateRow { posting_state: string; last_error_code?: string | null; requested_at?: string | null; amount_ex_vat_cents?: number | null }

/** Pure: counts one project's postings. FAILED_CONFIRMED_NO_WRITE counts for nothing (no invoice exists). A PENDING without a readable time is treated as uncertain, never as in progress. */
export function summariseReconciliation(rows: readonly PostingStateRow[], now: number = Date.now()): ReconciliationSummary {
  const of = (st: string) => rows.filter((r) => r.posting_state === st);
  const created = of("CREATED");
  const mismatched = created.filter((r) => r.last_error_code === "AMOUNT_MISMATCH").length;
  const pending = of("PENDING");
  const fresh = pending.filter((r) => !!r.requested_at && Number.isFinite(Date.parse(r.requested_at)) && !isStalePending(r.requested_at, now)).length;
  const reconciled = of("RECONCILED").length;
  return { invoices: reconciled + created.length, reconciled, awaiting: created.length - mismatched, mismatched, uncertain: of("FAILED_UNCERTAIN").length + pending.length - fresh, inProgress: fresh,
    retryable: of("FAILED_CONFIRMED_NO_WRITE").length, postingExVatCents: rows.filter((r) => r.posting_state !== "FAILED_CONFIRMED_NO_WRITE").reduce((n, r) => n + (r.amount_ex_vat_cents ?? 0), 0) };
}

/**
 * The reconciliation state already recorded against each given billing project's invoice postings (project_claim_cin7_postings). READ ONLY: no Cin7 call,
 * no write, no inference. Org-scoped, and only the projects asked for are read (the caller passes VARIATION billing projects, never the BASE project). Every
 * requested project has a key (zero counts when it has no postings). Any read error throws: a status is never guessed.
 */
export async function loadReconciliationByProject(db: Db, orgId: string, projectIds: readonly string[]): Promise<Record<string, ReconciliationSummary>> {
  if (projectIds.length === 0) return {};
  const r = await db.from("project_claim_cin7_postings").select("project_id, posting_state, last_error_code, requested_at, amount_ex_vat_cents").eq("org_id", orgId).in("project_id", [...projectIds]);
  if (r.error) fail(`load invoice reconciliation: ${r.error.message}`);
  const rows: Record<string, PostingStateRow[]> = Object.fromEntries(projectIds.map((id) => [id, []]));
  for (const row of (r.data ?? []) as Array<PostingStateRow & { project_id: string }>) rows[row.project_id]?.push(row);
  return Object.fromEntries(Object.entries(rows).map(([id, st]) => [id, summariseReconciliation(st)]));
}

/** variation id -> its billing project's reconciliation summary. A variation whose billing project was not read is absent. */
export function reconciliationByVariation(billingProjectByVariation: Record<string, string>, byProject: Record<string, ReconciliationSummary>): Record<string, ReconciliationSummary> {
  const out: Record<string, ReconciliationSummary> = {};
  for (const [variationId, projectId] of Object.entries(billingProjectByVariation)) if (projectId in byProject) out[variationId] = byProject[projectId];
  return out;
}
