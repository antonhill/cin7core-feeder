"use server";

// NewQuip Product and Rules builder (Phase 1A). Authorisation is re-established inside EVERY action (NewQuip org, Quotes access, effective roles): reads need NewQuip access; authoring needs an
// Estimator or Manager; publishing and retiring need a Manager; a Demo Mode identity can never write. Tenant scope comes from the server-side actor, never from client input.
// Only async functions and erased types are exported (a "use server" module must not export anything else).
import { createServiceRoleClient } from "@/supabase/server";
import { calculateGrowerHouseWith } from "@/newquip/grower/calculate";
import type { GrowerConfigurationInput } from "@/newquip/grower/types";
import { ruleDefsToGrowerRules } from "@/lib/newquip-builder/evaluator";
import { PRODUCT_SPEC, RULE_SET_SPEC } from "@/lib/newquip-builder/kinds";
import { GROWER_RULES_DATA, GROWER_RULE_SET_KEY, GROWER_RULE_SET_NAME } from "@/lib/newquip-builder/grower-rules-data";
import { growerCatalogueSeed } from "@/lib/newquip-builder/grower-catalogue-seed";
import { parseRuleSet } from "@/lib/newquip-builder/rule-schema";
import { PRODUCT_KINDS } from "@/lib/newquip-builder/product-schema";
import { createParentWithDraft, discardDraft, listParents, publishVersion, retireVersion, saveDraft, type BuilderAuth, type ParentOut, type VersionRowOut } from "@/lib/newquip-builder/version-store";
import { growerTemplateDefinition, GROWER_TEMPLATE_KEY } from "@/lib/newquip-builder/template-schema";
import {
  approveAndPublishTemplate, copyTemplateVersion, createTemplateWithDraft, listTemplates, retireTemplateVersion, returnTemplateToDraft, saveTemplateDraft, submitTemplateForReview, type TemplateOut, type TemplateVersionOut,
} from "@/lib/newquip-builder/template-store";
import { authoriseActor, errText } from "../actor";

export interface BuilderResult<T> { ok: boolean; error?: string; data?: T }
export interface BuilderView { canAuthor: boolean; canPublish: boolean; products: ParentOut[] | null; ruleSets: ParentOut[] | null; templates: TemplateOut[] | null }

async function auth(write: boolean): Promise<BuilderAuth> {
  const a = await authoriseActor();
  if (write && a.demo) throw new Error("Demo Mode cannot change the catalogue or rules.");
  const canAuthor = !a.demo && (a.roles.has("estimator") || a.roles.has("manager"));
  const canPublish = !a.demo && a.roles.has("manager");
  if (!write && !canAuthor) throw new Error("Only an Estimator or Manager can view the catalogue and rules.");
  // Separation of duties on template approval is ENFORCED by default; a single-Manager organisation must opt in explicitly (and every self-approval then records a reason in the audit trail).
  return { orgId: a.orgId, email: a.email, canAuthor, canPublish, allowSelfApproval: process.env.NEWQUIP_BUILDER_ALLOW_SELF_APPROVAL === "true" };
}

const wrap = async <T,>(write: boolean, f: (a: BuilderAuth, db: ReturnType<typeof createServiceRoleClient>) => Promise<T>): Promise<BuilderResult<T>> => {
  try { const a = await auth(write); return { ok: true, data: await f(a, createServiceRoleClient()) }; } catch (e) { return { ok: false, error: errText(e) }; }
};

export async function loadBuilderAction(): Promise<BuilderResult<BuilderView>> {
  return wrap(false, async (a, db) => ({ canAuthor: a.canAuthor, canPublish: a.canPublish, products: await listParents(db, PRODUCT_SPEC as never, a.orgId), ruleSets: await listParents(db, RULE_SET_SPEC as never, a.orgId), templates: await listTemplates(db, a.orgId) }));
}

export async function createProductAction(input: { key: string; name: string; kind: string; components: unknown; reason: string }): Promise<BuilderResult<ParentOut>> {
  return wrap(true, (a, db) => {
    if (!(PRODUCT_KINDS as readonly string[]).includes(input.kind)) throw new Error("Choose item or package.");
    return createParentWithDraft(db, PRODUCT_SPEC, a, { key: input.key, name: input.name, kind: input.kind, content: input.components, reason: input.reason });
  });
}
export async function saveProductDraftAction(input: { productId: string; components: unknown; reason: string }): Promise<BuilderResult<VersionRowOut>> {
  return wrap(true, (a, db) => saveDraft(db, PRODUCT_SPEC, a, { parentId: input.productId, content: input.components, reason: input.reason }));
}
export async function publishProductVersionAction(versionId: string): Promise<BuilderResult<VersionRowOut>> { return wrap(true, (a, db) => publishVersion(db, PRODUCT_SPEC, a, { versionId })); }
export async function retireProductVersionAction(versionId: string): Promise<BuilderResult<VersionRowOut>> { return wrap(true, (a, db) => retireVersion(db, PRODUCT_SPEC, a, { versionId })); }
export async function discardProductDraftAction(versionId: string): Promise<BuilderResult<null>> { return wrap(true, async (a, db) => { await discardDraft(db, PRODUCT_SPEC, a, { versionId }); return null; }); }

export async function createRuleSetAction(input: { key: string; name: string; rules: unknown; reason: string }): Promise<BuilderResult<ParentOut>> {
  return wrap(true, (a, db) => createParentWithDraft(db, RULE_SET_SPEC, a, { key: input.key, name: input.name, content: input.rules, reason: input.reason }));
}
export async function saveRuleSetDraftAction(input: { ruleSetId: string; rules: unknown; reason: string }): Promise<BuilderResult<VersionRowOut>> {
  return wrap(true, (a, db) => saveDraft(db, RULE_SET_SPEC, a, { parentId: input.ruleSetId, content: input.rules, reason: input.reason }));
}
export async function publishRuleVersionAction(versionId: string): Promise<BuilderResult<VersionRowOut>> { return wrap(true, (a, db) => publishVersion(db, RULE_SET_SPEC, a, { versionId })); }
export async function retireRuleVersionAction(versionId: string): Promise<BuilderResult<VersionRowOut>> { return wrap(true, (a, db) => retireVersion(db, RULE_SET_SPEC, a, { versionId })); }
export async function discardRuleDraftAction(versionId: string): Promise<BuilderResult<null>> { return wrap(true, async (a, db) => { await discardDraft(db, RULE_SET_SPEC, a, { versionId }); return null; }); }

export async function createTemplateAction(input: { key: string; name: string; definition: unknown; reason: string }): Promise<BuilderResult<TemplateOut>> { return wrap(true, (a, db) => createTemplateWithDraft(db, a, input)); }
export async function saveTemplateDraftAction(input: { templateId: string; definition: unknown; reason: string }): Promise<BuilderResult<TemplateVersionOut>> { return wrap(true, (a, db) => saveTemplateDraft(db, a, input)); }
export async function copyTemplateVersionAction(input: { versionId: string; key: string; name: string; reason: string }): Promise<BuilderResult<TemplateOut>> { return wrap(true, (a, db) => copyTemplateVersion(db, a, input)); }
export async function submitTemplateForReviewAction(versionId: string): Promise<BuilderResult<TemplateVersionOut>> { return wrap(true, (a, db) => submitTemplateForReview(db, a, { versionId })); }
export async function returnTemplateToDraftAction(versionId: string, note: string): Promise<BuilderResult<TemplateVersionOut>> { return wrap(true, (a, db) => returnTemplateToDraft(db, a, { versionId, note })); }
export async function approveAndPublishTemplateAction(versionId: string, selfApprovalReason?: string): Promise<BuilderResult<TemplateVersionOut>> { return wrap(true, (a, db) => approveAndPublishTemplate(db, a, { versionId, selfApprovalReason })); }
export async function retireTemplateVersionAction(versionId: string): Promise<BuilderResult<TemplateVersionOut>> { return wrap(true, (a, db) => retireTemplateVersion(db, a, { versionId })); }

export interface TestLine { itemKey: string; label: string; basis: string; quantityPerRoom: number | null; projectQuantity: number | null }
export interface RuleTestResult { valid: boolean; issues: string[]; lines: TestLine[] }

/** The TEST PANEL: runs a rule set (a stored version of this organisation, or unsaved rules) against a sample configuration. Pure calculation: nothing is saved, priced or sent anywhere. */
export async function testRuleSetAction(input: { versionId?: string; rules?: unknown; configuration: unknown }): Promise<BuilderResult<RuleTestResult>> {
  return wrap(false, async (a, db) => {
    let raw = input.rules;
    if (input.versionId) {
      const v = await db.from("newquip_rule_versions").select("rules").eq("org_id", a.orgId).eq("id", input.versionId).maybeSingle();
      if (v.error || !v.data) throw new Error("That version was not found.");
      raw = (v.data as { rules: unknown }).rules;
    }
    const rules = ruleDefsToGrowerRules(parseRuleSet(raw));
    const cfg = input.configuration as GrowerConfigurationInput;
    if (!cfg || typeof cfg !== "object" || typeof cfg.optionalEquipment !== "object" || cfg.optionalEquipment === null) throw new Error("The sample configuration is incomplete.");
    const r = calculateGrowerHouseWith(rules, structuredClone(cfg));
    return { valid: r.valid, issues: r.issues.map((i) => i.message), lines: r.lines.map((l) => ({ itemKey: l.itemKey, label: l.label, basis: l.basis, quantityPerRoom: l.quantityPerRoom, projectQuantity: l.projectQuantity })) };
  });
}

/** Manager only: loads the existing Grower House items, packages and rules into the catalogue as DRAFT versions (publishing is a separate, deliberate step). Idempotent: anything already present is skipped. */
export async function seedGrowerBuilderAction(): Promise<BuilderResult<{ created: string[]; skipped: string[] }>> {
  return wrap(true, async (a, db) => {
    if (!a.canPublish) throw new Error("Only a Manager can load the Grower House definitions.");
    const created: string[] = []; const skipped: string[] = [];
    const existingProducts = new Set(((await listParents(db, PRODUCT_SPEC as never, a.orgId)) ?? []).map((p) => p.key));
    for (const p of growerCatalogueSeed()) {
      if (existingProducts.has(p.key)) { skipped.push(p.key); continue; }
      // The catalogue starts at the CURRENT composition (grower-2026-11). Quotations created under grower-2026-10 keep their own frozen definitions (commercial.ts) and are not re-pointed.
      const cur = p.versions[p.versions.length - 1];
      await createParentWithDraft(db, PRODUCT_SPEC, a, { key: p.key, name: p.name, kind: p.kind, content: cur.components, reason: `Loaded from the existing Grower House definition (${cur.revisions.join(", ")})` });
      created.push(p.key);
    }
    const existingRules = new Set(((await listParents(db, RULE_SET_SPEC as never, a.orgId)) ?? []).map((p) => p.key));
    if (existingRules.has(GROWER_RULE_SET_KEY)) skipped.push(GROWER_RULE_SET_KEY);
    else { await createParentWithDraft(db, RULE_SET_SPEC, a, { key: GROWER_RULE_SET_KEY, name: GROWER_RULE_SET_NAME, content: GROWER_RULES_DATA, reason: "Loaded from the proven Grower House rules (parity-tested)" }); created.push(GROWER_RULE_SET_KEY); }
    const existingTemplates = new Set(((await listTemplates(db, a.orgId)) ?? []).map((t) => t.key));
    if (existingTemplates.has(GROWER_TEMPLATE_KEY)) skipped.push(`template:${GROWER_TEMPLATE_KEY}`);
    else { await createTemplateWithDraft(db, a, { key: GROWER_TEMPLATE_KEY, name: GROWER_RULE_SET_NAME, definition: growerTemplateDefinition(), reason: "Grower House as template data (same items, same rule set; calculations unchanged)" }); created.push(`template:${GROWER_TEMPLATE_KEY}`); }
    return { created, skipped };
  });
}
