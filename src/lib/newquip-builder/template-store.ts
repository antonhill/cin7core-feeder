import "server-only";
// Lifecycle store for quote templates (migration 0137): create, draft, submit for review, return to draft, approve + publish (resolving and freezing the rule-set and product references),
// retire, copy into a new template (lineage), and the pin on a quotation. Org-scoped on every query, role-checked, audited; the database trigger is the last line of defence.
import type { createServiceRoleClient } from "@/supabase/server";
import { contentHash } from "./canonical";
import { parseTemplateDefinition, type ResolvedRefs, type TemplateDefinition } from "./template-schema";
import { parseRuleSet, type RuleDef } from "./rule-schema";
import type { BuilderAuth } from "./version-store";
import type { PinnedTemplate } from "@/newquip/grower/draft";
import { pinnedTemplateEnabled } from "./pinned-template";
import { GROWER_TEMPLATE_KEY } from "./template-schema";

type Db = ReturnType<typeof createServiceRoleClient>;
function fail(m: string): never { throw new Error(m); }
const missingTable = (m: string) => /does not exist|schema cache|relation/i.test(m);
const PENDING = "Templates are not available yet (database migration pending).";
const T = "newquip_quote_templates"; const V = "newquip_quote_template_versions";
type Row = Record<string, unknown>;
export type TemplateStatus = "DRAFT" | "REVIEW" | "PUBLISHED" | "RETIRED";

export interface TemplateVersionOut {
  id: string; templateId: string; version: number; status: TemplateStatus; definition: unknown; resolvedRefs: ResolvedRefs | null; contentHash: string | null; reason: string; parentVersionId: string | null;
  createdByEmail: string; submittedByEmail: string | null; approvedByEmail: string | null; publishedByEmail: string | null; publishedAt: string | null; retiredAt: string | null;
}
export interface TemplateOut { id: string; key: string; name: string; createdByEmail: string; versions: TemplateVersionOut[] }

const toVersion = (r: Row): TemplateVersionOut => ({
  id: r.id as string, templateId: r.template_id as string, version: r.version as number, status: r.status as TemplateStatus, definition: r.definition, resolvedRefs: (r.resolved_refs as ResolvedRefs | null) ?? null,
  contentHash: (r.content_hash as string | null) ?? null, reason: r.reason as string, parentVersionId: (r.parent_version_id as string | null) ?? null, createdByEmail: r.created_by_email as string,
  submittedByEmail: (r.submitted_by_email as string | null) ?? null, approvedByEmail: (r.approved_by_email as string | null) ?? null, publishedByEmail: (r.published_by_email as string | null) ?? null,
  publishedAt: (r.published_at as string | null) ?? null, retiredAt: (r.retired_at as string | null) ?? null,
});

async function audit(db: Db, a: BuilderAuth, entity: "quote_template" | "quote_template_version", id: string, action: string, detail: Row): Promise<void> {
  const r = await db.from("newquip_builder_events").insert({ org_id: a.orgId, entity_type: entity, entity_id: id, action, actor_email: a.email, detail });
  if (r.error) fail("The change was saved but its audit record failed: " + r.error.message);
}
const needAuthor = (a: BuilderAuth) => { if (!a.canAuthor) fail("Only an Estimator or Manager can change templates."); };
const needManager = (a: BuilderAuth) => { if (!a.canPublish) fail("Only a Manager can approve, publish or retire a template."); };
const clean = (s: string, what: string, max: number) => { const t = (s ?? "").trim(); if (!t) fail(`${what} is required.`); if (t.length > max) fail(`${what} is too long.`); return t; };

export async function listTemplates(db: Db, orgId: string): Promise<TemplateOut[] | null> {
  const t = await db.from(T).select("*").eq("org_id", orgId).order("name", { ascending: true });
  if (t.error) { if (missingTable(t.error.message)) return null; fail(t.error.message); }
  const v = await db.from(V).select("*").eq("org_id", orgId).order("version", { ascending: false });
  if (v.error) fail(v.error.message);
  const by = new Map<string, TemplateVersionOut[]>();
  for (const r of (v.data ?? []) as Row[]) { const o = toVersion(r); (by.get(o.templateId) ?? by.set(o.templateId, []).get(o.templateId)!).push(o); }
  return ((t.data ?? []) as Row[]).map((r) => ({ id: r.id as string, key: r.key as string, name: r.name as string, createdByEmail: r.created_by_email as string, versions: by.get(r.id as string) ?? [] }));
}

async function loadVersion(db: Db, orgId: string, id: string): Promise<Row> {
  const v = await db.from(V).select("*").eq("org_id", orgId).eq("id", id).maybeSingle();
  if (v.error) { if (missingTable(v.error.message)) fail(PENDING); fail(v.error.message); }
  return (v.data as Row | null) ?? fail("That template version was not found.");
}

export async function createTemplateWithDraft(db: Db, a: BuilderAuth, input: { key: string; name: string; definition: unknown; reason: string; parentVersionId?: string }): Promise<TemplateOut> {
  needAuthor(a);
  const name = clean(input.name, "A name", 120); const reason = clean(input.reason, "A reason", 500);
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(input.key)) fail("The key must be 2-64 lowercase letters, digits, hyphens or underscores.");
  const definition = parseTemplateDefinition(input.definition);
  if (input.parentVersionId) await loadVersion(db, a.orgId, input.parentVersionId); // the source must be this organisation's
  const t = await db.from(T).insert({ org_id: a.orgId, key: input.key, name, created_by_email: a.email }).select("*").single();
  if (t.error) { if (missingTable(t.error.message)) fail(PENDING); fail(/duplicate key|unique/i.test(t.error.message) ? "That key already exists." : t.error.message); }
  const tr = t.data as Row;
  const v = await db.from(V).insert({ org_id: a.orgId, template_id: tr.id, version: 1, definition, reason, created_by_email: a.email, ...(input.parentVersionId ? { parent_version_id: input.parentVersionId } : {}) }).select("*").single();
  if (v.error) {
    await db.from(T).delete().eq("org_id", a.orgId).eq("id", tr.id as string); // no orphan template without a version
    fail(v.error.message);
  }
  await audit(db, a, "quote_template", tr.id as string, "created", { key: input.key, copiedFrom: input.parentVersionId ?? null });
  return { id: tr.id as string, key: input.key, name, createdByEmail: a.email, versions: [toVersion(v.data as Row)] };
}

/** Copy a version (any status) into a NEW template as its first draft; the lineage is recorded. */
export async function copyTemplateVersion(db: Db, a: BuilderAuth, input: { versionId: string; key: string; name: string; reason: string }): Promise<TemplateOut> {
  needAuthor(a);
  const src = await loadVersion(db, a.orgId, input.versionId);
  return createTemplateWithDraft(db, a, { key: input.key, name: input.name, definition: src.definition, reason: input.reason, parentVersionId: src.id as string });
}

/** Saves the definition as the working DRAFT, or opens the next draft version when the newest version is in review, published or retired. */
export async function saveTemplateDraft(db: Db, a: BuilderAuth, input: { templateId: string; definition: unknown; reason: string }): Promise<TemplateVersionOut> {
  needAuthor(a);
  const reason = clean(input.reason, "A reason", 500); const definition = parseTemplateDefinition(input.definition);
  const t = await db.from(T).select("id").eq("org_id", a.orgId).eq("id", input.templateId).maybeSingle();
  if (t.error) { if (missingTable(t.error.message)) fail(PENDING); fail(t.error.message); }
  if (!t.data) fail("That template was not found.");
  const l = await db.from(V).select("*").eq("org_id", a.orgId).eq("template_id", input.templateId).order("version", { ascending: false }).limit(1);
  if (l.error) fail(l.error.message);
  const top = ((l.data ?? []) as Row[])[0];
  if (top && top.status === "DRAFT") {
    const u = await db.from(V).update({ definition, reason }).eq("org_id", a.orgId).eq("id", top.id as string).eq("status", "DRAFT").select("*").single();
    if (u.error) fail(u.error.message);
    await audit(db, a, "quote_template_version", top.id as string, "draft_saved", { version: top.version });
    return toVersion(u.data as Row);
  }
  const next = ((top?.version as number | undefined) ?? 0) + 1;
  const i = await db.from(V).insert({ org_id: a.orgId, template_id: input.templateId, version: next, definition, reason, created_by_email: a.email, ...(top ? { parent_version_id: top.id } : {}) }).select("*").single();
  if (i.error) fail(/duplicate key|unique|next version/i.test(i.error.message) ? "Someone else changed this at the same time. Reload and try again." : i.error.message);
  await audit(db, a, "quote_template_version", (i.data as Row).id as string, "draft_created", { version: next });
  return toVersion(i.data as Row);
}

export async function submitTemplateForReview(db: Db, a: BuilderAuth, input: { versionId: string }): Promise<TemplateVersionOut> {
  needAuthor(a);
  const row = await loadVersion(db, a.orgId, input.versionId);
  if (row.status !== "DRAFT") fail("Only a draft can be submitted for review.");
  parseTemplateDefinition(row.definition);
  const u = await db.from(V).update({ status: "REVIEW", submitted_by_email: a.email, submitted_at: new Date().toISOString() }).eq("org_id", a.orgId).eq("id", input.versionId).eq("status", "DRAFT").eq("rev", row.rev as number).select("*").single();
  if (u.error || !u.data) fail("The draft was changed while it was being submitted. Review it and submit again.");
  await audit(db, a, "quote_template_version", input.versionId, "submitted_for_review", { version: row.version });
  return toVersion(u.data as Row);
}

export async function returnTemplateToDraft(db: Db, a: BuilderAuth, input: { versionId: string; note: string }): Promise<TemplateVersionOut> {
  needManager(a);
  const note = clean(input.note, "A reason for returning it", 500);
  const row = await loadVersion(db, a.orgId, input.versionId);
  if (row.status !== "REVIEW") fail("Only a version in review can be returned to draft.");
  const u = await db.from(V).update({ status: "DRAFT", submitted_by_email: null, submitted_at: null }).eq("org_id", a.orgId).eq("id", input.versionId).eq("status", "REVIEW").select("*").single();
  if (u.error) fail(u.error.message);
  await audit(db, a, "quote_template_version", input.versionId, "returned_to_draft", { version: row.version, note });
  return toVersion(u.data as Row);
}

/** Resolves the definition's key references to EXACT published versions and their content hashes (never a retired or draft one). Returns the refs and why it cannot be resolved. */
export async function resolveTemplateRefs(db: Db, orgId: string, def: TemplateDefinition): Promise<{ refs: ResolvedRefs | null; blockers: string[] }> {
  const blockers: string[] = [];
  const pick = async (parentTable: string, versionTable: string, fk: string, key: string, version: number | undefined, label: string) => {
    const p = await db.from(parentTable).select("id").eq("org_id", orgId).eq("key", key).maybeSingle();
    if (p.error) fail(p.error.message);
    if (!p.data) { blockers.push(`${label} "${key}" does not exist`); return null; }
    const vs = await db.from(versionTable).select("*").eq("org_id", orgId).eq(fk, (p.data as Row).id as string).eq("status", "PUBLISHED").order("version", { ascending: false });
    if (vs.error) fail(vs.error.message);
    const list = (vs.data ?? []) as Row[];
    const hit = version ? list.find((r) => r.version === version) : list[0];
    if (!hit) { blockers.push(`${label} "${key}" has no published ${version ? `version ${version}` : "version"}`); return null; }
    return hit;
  };
  const rs = await pick("newquip_rule_sets", "newquip_rule_versions", "rule_set_id", def.ruleSetKey, def.ruleSetVersion, "Rule set");
  const items: ResolvedRefs["items"] = [];
  for (const s of def.sections) for (const it of s.items) {
    if (it.mode !== "catalogue") continue;
    const pv = await pick("newquip_products", "newquip_product_versions", "product_id", it.productKey!, it.productVersion, "Product");
    if (pv) items.push({ itemKey: it.itemKey, productKey: it.productKey!, versionId: pv.id as string, version: pv.version as number, contentHash: pv.content_hash as string });
  }
  if (blockers.length || !rs) return { refs: null, blockers };
  return { refs: { ruleSet: { key: def.ruleSetKey, versionId: rs.id as string, version: rs.version as number, contentHash: rs.content_hash as string }, items }, blockers };
}

/**
 * Manager: approves a version in review and publishes it. Resolves and freezes every reference, stamps the content hash.
 * The update is conditional on the revision that was read (an edit, return-to-draft or resubmission in between publishes nothing), the references are re-resolved immediately before it
 * (a rule set or product retired in between is caught), and separation of duties applies: the approver must not be the submitter unless the deployment allows it AND a reason is recorded.
 */
export async function approveAndPublishTemplate(db: Db, a: BuilderAuth, input: { versionId: string; selfApprovalReason?: string }): Promise<TemplateVersionOut> {
  needManager(a);
  const row = await loadVersion(db, a.orgId, input.versionId);
  if (row.status !== "REVIEW") fail("Only a version in review can be approved and published.");
  const self = String(row.submitted_by_email ?? "").trim().toLowerCase() === a.email.trim().toLowerCase();
  let override: string | null = null;
  if (self) {
    if (!a.allowSelfApproval) fail("A different Manager must approve this version: the person who submitted it cannot approve it.");
    override = clean(input.selfApprovalReason ?? "", "A reason for approving your own submission", 500);
  }
  const def = parseTemplateDefinition(row.definition);
  const { refs, blockers } = await resolveTemplateRefs(db, a.orgId, def);
  if (!refs) fail("It cannot be published yet: " + blockers.slice(0, 6).join("; ") + (blockers.length > 6 ? `; and ${blockers.length - 6} more` : ""));
  const again = await resolveTemplateRefs(db, a.orgId, def); // a reference retired between the first resolution and the update must not be frozen
  if (!again.refs || JSON.stringify(again.refs) !== JSON.stringify(refs)) fail("A rule set or product it uses changed while it was being published. Review it and publish again.");
  const hash = contentHash({ definition: def, resolvedRefs: refs });
  const now = new Date().toISOString();
  const u = await db.from(V).update({ status: "PUBLISHED", resolved_refs: refs, content_hash: hash, approved_by_email: a.email, approved_at: now, published_by_email: a.email, published_at: now, ...(override ? { sod_override_reason: override } : {}) })
    .eq("org_id", a.orgId).eq("id", input.versionId).eq("status", "REVIEW").eq("rev", row.rev as number).select("*").single();
  if (u.error || !u.data) fail("The draft was changed while it was being published. Review it and publish again.");
  await audit(db, a, "quote_template_version", input.versionId, "approved_and_published", { version: row.version, contentHash: hash, submittedBy: row.submitted_by_email, ruleVersion: refs.ruleSet.version, ...(override ? { selfApprovalOverride: override } : {}) });
  return toVersion(u.data as Row);
}

export async function retireTemplateVersion(db: Db, a: BuilderAuth, input: { versionId: string }): Promise<TemplateVersionOut> {
  needManager(a);
  const row = await loadVersion(db, a.orgId, input.versionId);
  if (row.status !== "PUBLISHED") fail("Only a published version can be retired.");
  const u = await db.from(V).update({ status: "RETIRED", retired_at: new Date().toISOString() }).eq("org_id", a.orgId).eq("id", input.versionId).eq("status", "PUBLISHED").select("*").single();
  if (u.error) fail(u.error.message);
  await audit(db, a, "quote_template_version", input.versionId, "retired", { version: row.version });
  return toVersion(u.data as Row);
}

/**
 * The rules a quotation pinned to this template version is evaluated with: exactly the rule-set version frozen at publication. Everything frozen is verified first: the template version's own
 * content hash (definition + resolved references), every referenced product version's hash and content, and the rule set's hash and content. Any mismatch refuses (tamper / corruption).
 */
export async function loadPinnedRules(db: Db, orgId: string, templateVersionId: string): Promise<RuleDef[]> {
  const row = await loadVersion(db, orgId, templateVersionId);
  if (row.status !== "PUBLISHED" && row.status !== "RETIRED") fail("That template version is not published.");
  const refs = row.resolved_refs as ResolvedRefs;
  if (contentHash({ definition: parseTemplateDefinition(row.definition), resolvedRefs: refs }) !== row.content_hash) fail("This template version no longer matches what was published.");
  for (const it of refs.items) {
    const pv = await db.from("newquip_product_versions").select("components, content_hash").eq("org_id", orgId).eq("id", it.versionId).maybeSingle();
    if (pv.error || !pv.data) fail(`The product ${it.productKey} this template was published with could not be read.`);
    const p = pv.data as Row;
    if (p.content_hash !== it.contentHash || contentHash(p.components) !== it.contentHash) fail(`The product ${it.productKey} no longer matches what this template was published with.`);
  }
  const rv = await db.from("newquip_rule_versions").select("rules, content_hash").eq("org_id", orgId).eq("id", refs.ruleSet.versionId).maybeSingle();
  if (rv.error || !rv.data) fail("The rule set this template was published with could not be read.");
  const d = rv.data as Row;
  if (d.content_hash !== refs.ruleSet.contentHash || contentHash(d.rules) !== refs.ruleSet.contentHash) fail("The rule set no longer matches what this template was published with.");
  return parseRuleSet(d.rules);
}

/** Pins a quotation (not yet pinned) to a published template version. Set once; the database refuses any later change. Existing quotations are left unpinned (legacy). */
export async function pinQuoteToTemplateVersion(db: Db, a: BuilderAuth, input: { quoteId: string; versionId: string }): Promise<void> {
  needManager(a);
  const row = await loadVersion(db, a.orgId, input.versionId);
  if (row.status !== "PUBLISHED") fail("A quotation can only be pinned to a published template version.");
  const u = await db.from("newquip_quotes").update({ template_version_id: input.versionId }).eq("org_id", a.orgId).eq("id", input.quoteId).select("id").single();
  if (u.error) fail(u.error.message);
  await audit(db, a, "quote_template_version", input.versionId, "quote_pinned", { quoteId: input.quoteId });
}

/**
 * The CURRENT published version of a template (highest PUBLISHED version number), as a pin: its frozen rule set, verified against every recorded hash. Throws if the template does not exist, has no published
 * version, or anything it froze no longer matches (fail closed: the caller must refuse to create a quotation rather than create an unpinned one while the pinned path is on).
 */
export async function resolveCurrentPinnedTemplate(db: Db, orgId: string, templateKey: string): Promise<PinnedTemplate> {
  const t = await db.from(T).select("id").eq("org_id", orgId).eq("key", templateKey).maybeSingle();
  if (t.error) { if (missingTable(t.error.message)) fail(PENDING); fail(t.error.message); }
  if (!t.data) fail("The quotation template is not set up for this organisation.");
  const v = await db.from(V).select("*").eq("org_id", orgId).eq("template_id", (t.data as Row).id as string).eq("status", "PUBLISHED").order("version", { ascending: false }).limit(1);
  if (v.error) fail(v.error.message);
  const row = ((v.data ?? []) as Row[])[0];
  if (!row) fail("The quotation template has no published version yet.");
  const out = toVersion(row);
  const rules = await loadPinnedRules(db, orgId, out.id); // verifies the template, product and rule-set hashes (it deliberately still reads RETIRED inputs: historical pins stay reproducible)
  // POLICY (owner): a NEW quotation must never silently start on a retired rule set or product version. Existing pins may keep using them; a new one is refused until a new template version is published.
  const refs = out.resolvedRefs!;
  const retired: string[] = [];
  const rv = await db.from("newquip_rule_versions").select("status").eq("org_id", orgId).eq("id", refs.ruleSet.versionId).maybeSingle();
  if (rv.error || !rv.data) fail("The rule set this template was published with could not be read.");
  if ((rv.data as Row).status !== "PUBLISHED") retired.push(`rule set ${refs.ruleSet.key} v${refs.ruleSet.version}`);
  for (const it of refs.items) {
    const pv = await db.from("newquip_product_versions").select("status").eq("org_id", orgId).eq("id", it.versionId).maybeSingle();
    if (pv.error || !pv.data) fail(`The product ${it.productKey} this template was published with could not be read.`);
    if ((pv.data as Row).status !== "PUBLISHED") retired.push(`product ${it.productKey} v${it.version}`);
  }
  if (retired.length) fail(`New quotations cannot be started: the current template uses retired ${retired.join(", ")}. Publish a new template version that uses current versions first. (Existing quotations are unaffected.)`);
  return { templateVersionId: out.id, templateKey, version: out.version, contentHash: out.contentHash!, ruleSetVersionId: out.resolvedRefs!.ruleSet.versionId, ruleSetContentHash: out.resolvedRefs!.ruleSet.contentHash, rules };
}

/**
 * The pin for a NEW quotation, or undefined when the pinned path is not in force: the setting is off (the default, and anything but the exact string "true"), or the quotation is a POC demonstration
 * (which never pins). When it IS in force and no verified published version exists this THROWS: the quotation is refused, never silently created unpinned.
 */
export async function pinForNewQuote(db: Db, orgId: string, ctx: { poc: boolean; env: Record<string, string | undefined> }): Promise<PinnedTemplate | undefined> {
  if (ctx.poc || !pinnedTemplateEnabled(ctx.env)) return undefined;
  return resolveCurrentPinnedTemplate(db, orgId, GROWER_TEMPLATE_KEY);
}

type PinCore = Pick<PinnedTemplate, "templateVersionId" | "version" | "contentHash" | "ruleSetVersionId" | "ruleSetContentHash">;
const pinRefusal = (why: string): never => fail(`This quotation's pinned template no longer matches what was published (${why}). Nothing was signed off, sealed, issued or sent.`);

/** Shared core: the pin against the template version row and everything that row froze (products, rule set). Returns the published rule set. */
async function verifyPinCore(db: Db, orgId: string, p: PinCore): Promise<RuleDef[]> {
  const row = await loadVersion(db, orgId, p.templateVersionId);
  if (row.status !== "PUBLISHED" && row.status !== "RETIRED") pinRefusal("the template version is not published");
  const refs = row.resolved_refs as ResolvedRefs | null;
  if (!refs || row.content_hash !== p.contentHash || row.version !== p.version) pinRefusal("the template version differs");
  if (refs!.ruleSet.versionId !== p.ruleSetVersionId || refs!.ruleSet.contentHash !== p.ruleSetContentHash) pinRefusal("the rule set reference differs");
  let dbRules: RuleDef[];
  try { dbRules = await loadPinnedRules(db, orgId, p.templateVersionId); } catch (e) { return pinRefusal(e instanceof Error ? e.message : "verification failed"); }
  if (contentHash(dbRules) !== p.ruleSetContentHash) pinRefusal("the published rule set differs");
  return dbRules;
}

/**
 * Re-verifies a quotation's stored pin against the database BEFORE anything is signed off, handed off or sealed. The pin lives in the quotation draft (server-owned, but stored data): this proves it is still exactly
 * what was published. Refuses unless the draft pin and the row's `template_version_id` agree (a pin cannot be dropped from either side), the template version row, its hashes, every referenced product and the rule set
 * still match, and the frozen rule set carried in the draft is byte-for-byte the published one. An unpinned quotation (no pin, no column) is not affected.
 */
export async function verifyStoredPin(db: Db, orgId: string, stored: { templateVersionId: string | null | undefined; pin: PinnedTemplate | undefined }): Promise<void> {
  const { pin } = stored; const col = stored.templateVersionId ?? null;
  if (!pin && !col) return; // legacy / unpinned
  if (!pin || !col || col !== pin.templateVersionId) pinRefusal("the pin and the quotation's recorded template version disagree");
  await verifyPinCore(db, orgId, pin as PinnedTemplate);
  if (contentHash((pin as PinnedTemplate).rules) !== (pin as PinnedTemplate).ruleSetContentHash) pinRefusal("the frozen rule set differs from the published one");
}

/**
 * The same check for an APPROVED quotation, from the pin SEALED in its baseline (`templatePin`, which carries no rule blob) and the row's column. Used by every path that issues, sends or converts a sealed quotation.
 * A baseline sealed without a pin (every legacy quotation) with no column is not affected; one side without the other is refused.
 */
export async function verifySealedPin(db: Db, orgId: string, sealed: { templateVersionId: string | null | undefined; pin: PinCore | undefined }): Promise<void> {
  const { pin } = sealed; const col = sealed.templateVersionId ?? null;
  if (!pin && !col) return;
  if (!pin || !col || col !== pin.templateVersionId) pinRefusal("the sealed pin and the quotation's recorded template version disagree");
  await verifyPinCore(db, orgId, pin as PinCore);
}
