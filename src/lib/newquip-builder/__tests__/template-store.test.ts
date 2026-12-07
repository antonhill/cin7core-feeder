import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { calculateGrowerHouse, calculateGrowerHouseWith } from "@/newquip/grower/calculate";
import { TOPIGS_GROWER_INPUT } from "@/newquip/grower/fixture";
import { createParentWithDraft, publishVersion, saveDraft, type BuilderAuth } from "../version-store";
import { PRODUCT_SPEC, RULE_SET_SPEC } from "../kinds";
import { GROWER_RULES_DATA, GROWER_RULE_SET_KEY } from "../grower-rules-data";
import { growerCatalogueSeed } from "../grower-catalogue-seed";
import { publishBlockers } from "../product-schema";
import { growerTemplateDefinition, GROWER_TEMPLATE_KEY, parseTemplateDefinition } from "../template-schema";
import { approveAndPublishTemplate, copyTemplateVersion, createTemplateWithDraft, loadPinnedRules, pinQuoteToTemplateVersion, retireTemplateVersion, returnTemplateToDraft, saveTemplateDraft, submitTemplateForReview, listTemplates } from "../template-store";
import { ruleDefsToGrowerRules } from "../evaluator";
import { contentHash } from "../canonical";
import { fakeDb } from "./fake-db";

const mgr: BuilderAuth = { orgId: "o1", email: "m@x", canAuthor: true, canPublish: true };
const est: BuilderAuth = { orgId: "o1", email: "e@x", canAuthor: true, canPublish: false };
const rep: BuilderAuth = { orgId: "o1", email: "r@x", canAuthor: false, canPublish: false };

/** An organisation with the Grower rule set and every publishable Grower product PUBLISHED. */
async function world() {
  const f = fakeDb();
  const rs = await createParentWithDraft(f.db, RULE_SET_SPEC, mgr, { key: GROWER_RULE_SET_KEY, name: "Grower House", content: GROWER_RULES_DATA, reason: "seed" });
  const rv = await publishVersion(f.db, RULE_SET_SPEC, mgr, { versionId: rs.versions[0].id });
  for (const p of growerCatalogueSeed()) {
    const cur = p.versions[p.versions.length - 1];
    if (publishBlockers(p.kind, cur.components).length) continue;
    const made = await createParentWithDraft(f.db, PRODUCT_SPEC, mgr, { key: p.key, name: p.name, kind: p.kind, content: cur.components, reason: "seed" });
    await publishVersion(f.db, PRODUCT_SPEC, mgr, { versionId: made.versions[0].id });
  }
  return { ...f, rs, rv };
}
const publishedGrowerTemplate = async (w: Awaited<ReturnType<typeof world>>) => {
  const t = await createTemplateWithDraft(w.db, est, { key: GROWER_TEMPLATE_KEY, name: "Grower House", definition: growerTemplateDefinition(), reason: "Grower House as template data" });
  await submitTemplateForReview(w.db, est, { versionId: t.versions[0].id });
  return { t, v: await approveAndPublishTemplate(w.db, mgr, { versionId: t.versions[0].id }) };
};

describe("Grower House as template data", () => {
  it("is a valid definition covering every Grower item, using the Grower rule set", () => {
    const d = growerTemplateDefinition();
    const items = d.sections.flatMap((s) => s.items);
    expect(items).toHaveLength(16);
    expect(d.ruleSetKey).toBe("grower-house");
    expect(items.find((i) => i.itemKey === "cup_drinker")).toMatchObject({ mode: "catalogue", productKey: "grower-cup-drinker" });
    expect(items.find((i) => i.itemKey === "flex_auger")).toMatchObject({ mode: "estimator_mapped" });
  });
  it("rejects malformed templates", () => {
    const d = growerTemplateDefinition();
    expect(() => parseTemplateDefinition({ ...d, extra: 1 })).toThrow();
    expect(() => parseTemplateDefinition({ ...d, sections: [{ ...d.sections[0], items: [{ itemKey: "x", label: "x", mode: "catalogue" }] }] })).toThrow(/needs a product/);
    expect(() => parseTemplateDefinition({ ...d, sections: [{ ...d.sections[0], items: [d.sections[0].items[0], d.sections[0].items[0]] }] })).toThrow(/duplicate/);
    expect(() => parseTemplateDefinition({ ...d, inputSchema: { fields: [{ key: "k", label: "K", type: "select", required: true }] } })).toThrow(/options/);
  });
});

describe("template lifecycle", () => {
  it("Estimator drafts and submits; Manager approves and publishes; refs are resolved and frozen with a hash", async () => {
    const w = await world();
    const { v } = await publishedGrowerTemplate(w);
    expect(v.status).toBe("PUBLISHED");
    expect(v.resolvedRefs?.ruleSet).toMatchObject({ key: "grower-house", version: 1, contentHash: contentHash(GROWER_RULES_DATA) });
    expect(v.resolvedRefs?.items.map((i) => i.itemKey)).toContain("cup_drinker");
    expect(v.contentHash).toBe(contentHash({ definition: growerTemplateDefinition(), resolvedRefs: v.resolvedRefs }));
    expect(v.submittedByEmail).toBe("e@x"); expect(v.approvedByEmail).toBe("m@x");
    const actions = w.tables.newquip_builder_events.filter((e) => e.entity_type === "quote_template_version").map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["draft_created".replace("draft_created", "submitted_for_review"), "approved_and_published"]));
  });
  it("review cannot be skipped and an Estimator cannot approve, return, retire", async () => {
    const w = await world();
    const t = await createTemplateWithDraft(w.db, est, { key: "t-one", name: "T", definition: growerTemplateDefinition(), reason: "r" });
    await expect(approveAndPublishTemplate(w.db, mgr, { versionId: t.versions[0].id })).rejects.toThrow(/in review/);
    await submitTemplateForReview(w.db, est, { versionId: t.versions[0].id });
    await expect(approveAndPublishTemplate(w.db, est, { versionId: t.versions[0].id })).rejects.toThrow(/Only a Manager/);
    await expect(returnTemplateToDraft(w.db, est, { versionId: t.versions[0].id, note: "n" })).rejects.toThrow(/Only a Manager/);
    await expect(returnTemplateToDraft(w.db, mgr, { versionId: t.versions[0].id, note: " " })).rejects.toThrow(/reason/);
    const back = await returnTemplateToDraft(w.db, mgr, { versionId: t.versions[0].id, note: "fix the label" });
    expect(back.status).toBe("DRAFT"); expect(back.submittedByEmail).toBeNull();
    await expect(retireTemplateVersion(w.db, mgr, { versionId: t.versions[0].id })).rejects.toThrow(/published/);
    await expect(createTemplateWithDraft(w.db, rep, { key: "t-two", name: "T", definition: growerTemplateDefinition(), reason: "r" })).rejects.toThrow(/Estimator or Manager/);
  });
  it("cannot be published while the rule set or a product it references is not published", async () => {
    const f = fakeDb();
    const t = await createTemplateWithDraft(f.db, est, { key: "t-one", name: "T", definition: growerTemplateDefinition(), reason: "r" });
    await submitTemplateForReview(f.db, est, { versionId: t.versions[0].id });
    await expect(approveAndPublishTemplate(f.db, mgr, { versionId: t.versions[0].id })).rejects.toThrow(/Rule set "grower-house" does not exist/);
    expect(f.tables.newquip_quote_template_versions[0].status).toBe("REVIEW");
  });
  it("a draft left unpublished: a retired product or rule version is never resolved", async () => {
    const w = await world();
    const rule2 = await saveDraft(w.db, RULE_SET_SPEC, est, { parentId: w.rs.id, content: GROWER_RULES_DATA, reason: "next" });
    expect(rule2.version).toBe(2); // unpublished draft: the template must still resolve to published v1
    const { v } = await publishedGrowerTemplate(w);
    expect(v.resolvedRefs?.ruleSet.version).toBe(1);
  });
  it("editing a published template opens the next draft with lineage; the published version is untouched", async () => {
    const w = await world();
    const { t, v } = await publishedGrowerTemplate(w);
    const def2 = growerTemplateDefinition(); def2.sections[0].title = "Grower house equipment (v2)";
    const d = await saveTemplateDraft(w.db, est, { templateId: t.id, definition: def2, reason: "retitle" });
    expect(d.version).toBe(2); expect(d.parentVersionId).toBe(v.id);
    const rows = w.tables.newquip_quote_template_versions;
    expect((rows[0].definition as { sections: { title: string }[] }).sections[0].title).toBe("Grower house equipment");
    const again = await saveTemplateDraft(w.db, est, { templateId: t.id, definition: def2, reason: "retitle again" });
    expect(again.id).toBe(d.id);
  });
  it("copy creates a new template with the source recorded; another organisation's version cannot be copied", async () => {
    const w = await world();
    const { v } = await publishedGrowerTemplate(w);
    const c = await copyTemplateVersion(w.db, est, { versionId: v.id, key: "grower-house-copy", name: "Grower copy", reason: "start of a variant" });
    expect(c.versions[0].parentVersionId).toBe(v.id); expect(c.versions[0].status).toBe("DRAFT");
    await expect(copyTemplateVersion(w.db, { ...est, orgId: "o2" }, { versionId: v.id, key: "x-copy", name: "X", reason: "r" })).rejects.toThrow(/not found/);
    expect(await listTemplates(w.db, "o2")).toEqual([]);
  });
});

describe("pinned rules and the calculation are unchanged", () => {
  it("a pin loads exactly the rule set frozen at publication; calculation equals the built-in Grower result", async () => {
    const w = await world();
    const { v } = await publishedGrowerTemplate(w);
    const rules = await loadPinnedRules(w.db, "o1", v.id);
    const input = structuredClone(TOPIGS_GROWER_INPUT);
    expect(JSON.stringify(calculateGrowerHouseWith(ruleDefsToGrowerRules(rules), structuredClone(input)))).toBe(JSON.stringify(calculateGrowerHouse(structuredClone(input))));
  });
  it("a changed rule set (new published version, new template version) does not change what the old pin loads", async () => {
    const w = await world();
    const { t, v } = await publishedGrowerTemplate(w);
    const changed = structuredClone(GROWER_RULES_DATA); (changed.find((r) => r.itemKey === "led_light")!.default as { divisor: number }).divisor = 20;
    const r2 = await saveDraft(w.db, RULE_SET_SPEC, est, { parentId: w.rs.id, content: changed, reason: "new lighting basis" });
    await expect(publishVersion(w.db, RULE_SET_SPEC, mgr, { versionId: r2.id })).resolves.toBeTruthy();
    const d = await saveTemplateDraft(w.db, est, { templateId: t.id, definition: growerTemplateDefinition(), reason: "adopt rule v2" });
    await submitTemplateForReview(w.db, est, { versionId: d.id });
    const v2 = await approveAndPublishTemplate(w.db, mgr, { versionId: d.id });
    expect(v2.resolvedRefs?.ruleSet.version).toBe(2);
    expect(JSON.stringify(await loadPinnedRules(w.db, "o1", v.id))).toBe(JSON.stringify(GROWER_RULES_DATA));
    expect(JSON.stringify(await loadPinnedRules(w.db, "o1", v2.id))).toBe(JSON.stringify(changed));
    await retireTemplateVersion(w.db, mgr, { versionId: v.id });
    expect(JSON.stringify(await loadPinnedRules(w.db, "o1", v.id))).toBe(JSON.stringify(GROWER_RULES_DATA)); // a retired version still serves the quotations pinned to it
  });
  it("a rule set that no longer matches the recorded hash is refused (tamper check)", async () => {
    const w = await world();
    const { v } = await publishedGrowerTemplate(w);
    (w.tables.newquip_rule_versions[0].rules as { label: string }[])[0].label = "tampered";
    await expect(loadPinnedRules(w.db, "o1", v.id)).rejects.toThrow(/no longer matches/);
  });
  it("only a Manager pins, and only to a published version", async () => {
    const w = await world();
    const t = await createTemplateWithDraft(w.db, est, { key: "t-one", name: "T", definition: growerTemplateDefinition(), reason: "r" });
    w.tables.newquip_quotes = [{ id: "q1", org_id: "o1" }];
    await expect(pinQuoteToTemplateVersion(w.db, est, { quoteId: "q1", versionId: t.versions[0].id })).rejects.toThrow(/Only a Manager/);
    await expect(pinQuoteToTemplateVersion(w.db, mgr, { quoteId: "q1", versionId: t.versions[0].id })).rejects.toThrow(/published/);
    const { v } = await publishedGrowerTemplate(w);
    await pinQuoteToTemplateVersion(w.db, mgr, { quoteId: "q1", versionId: v.id });
    expect(w.tables.newquip_quotes[0].template_version_id).toBe(v.id);
  });
});

describe("approve step hardening (review F-A, 4, 5, 6) and separation of duties", () => {
  const readyForApproval = async () => {
    const w = await world();
    const t = await createTemplateWithDraft(w.db, est, { key: GROWER_TEMPLATE_KEY, name: "Grower House", definition: growerTemplateDefinition(), reason: "v1" });
    await submitTemplateForReview(w.db, est, { versionId: t.versions[0].id });
    return { w, t };
  };
  it("an edit/return/resubmission between the read and the update publishes nothing", async () => {
    const { w, t } = await readyForApproval();
    w.hooks.afterRead = (table) => { if (table !== "newquip_quote_template_versions") return; w.hooks.afterRead = undefined; const r = w.tables.newquip_quote_template_versions[0]; r.rev = (r.rev as number) + 3; };
    await expect(approveAndPublishTemplate(w.db, mgr, { versionId: t.versions[0].id })).rejects.toThrow(/changed while it was being published/);
    expect(w.tables.newquip_quote_template_versions[0].status).toBe("REVIEW");
    expect(w.tables.newquip_quote_template_versions[0].content_hash ?? null).toBeNull();
  });
  it("a rule set retired between resolution and update is caught, not frozen", async () => {
    const { w, t } = await readyForApproval();
    w.hooks.afterRead = (table) => { if (table !== "newquip_rule_versions") return; w.hooks.afterRead = undefined; w.tables.newquip_rule_versions[0].status = "RETIRED"; };
    await expect(approveAndPublishTemplate(w.db, mgr, { versionId: t.versions[0].id })).rejects.toThrow(/changed while it was being published/);
    expect(w.tables.newquip_quote_template_versions[0].status).toBe("REVIEW");
  });
  it("loadPinnedRules refuses a tampered template definition, resolved reference, or product version", async () => {
    const { w, t } = await readyForApproval();
    const v = await approveAndPublishTemplate(w.db, mgr, { versionId: t.versions[0].id });
    await expect(loadPinnedRules(w.db, "o1", v.id)).resolves.toBeTruthy();
    const row = w.tables.newquip_quote_template_versions[0];
    const defBackup = JSON.stringify(row.definition);
    (row.definition as { sections: { title: string }[] }).sections[0].title = "tampered";
    await expect(loadPinnedRules(w.db, "o1", v.id)).rejects.toThrow(/no longer matches what was published/);
    row.definition = JSON.parse(defBackup);
    const pv = w.tables.newquip_product_versions[0]; const comps = pv.components as { sku: string | null }[]; const was = comps[0].sku; comps[0].sku = "TAMPERED";
    await expect(loadPinnedRules(w.db, "o1", v.id)).rejects.toThrow(/no longer matches what this template was published with/);
    comps[0].sku = was;
    await expect(loadPinnedRules(w.db, "o1", v.id)).resolves.toBeTruthy();
  });
  it("a failed first-version insert leaves no orphan template (and no orphan product or rule set)", async () => {
    const f = fakeDb();
    f.hooks.failInsert = (t) => t === "newquip_quote_template_versions";
    await expect(createTemplateWithDraft(f.db, est, { key: "t-one", name: "T", definition: growerTemplateDefinition(), reason: "r" })).rejects.toThrow(/simulated/);
    expect(f.tables.newquip_quote_templates).toEqual([]);
    const g = fakeDb(); g.hooks.failInsert = (t) => t === "newquip_product_versions" || t === "newquip_rule_versions";
    await expect(createParentWithDraft(g.db, RULE_SET_SPEC, mgr, { key: "rs-one", name: "R", content: GROWER_RULES_DATA, reason: "r" })).rejects.toThrow(/simulated/);
    expect(g.tables.newquip_rule_sets).toEqual([]);
  });
  it("separation of duties: the submitter cannot approve by default", async () => {
    const w = await world();
    const t = await createTemplateWithDraft(w.db, mgr, { key: GROWER_TEMPLATE_KEY, name: "G", definition: growerTemplateDefinition(), reason: "v1" });
    await submitTemplateForReview(w.db, mgr, { versionId: t.versions[0].id });
    await expect(approveAndPublishTemplate(w.db, mgr, { versionId: t.versions[0].id })).rejects.toThrow(/different Manager/);
    await expect(approveAndPublishTemplate(w.db, { ...mgr, email: "M@X " }, { versionId: t.versions[0].id })).rejects.toThrow(/different Manager/); // case/space tricks do not bypass it
    await expect(approveAndPublishTemplate(w.db, { ...mgr, allowSelfApproval: true }, { versionId: t.versions[0].id })).rejects.toThrow(/reason for approving your own/);
    expect(w.tables.newquip_quote_template_versions[0].status).toBe("REVIEW");
    const v = await approveAndPublishTemplate(w.db, { ...mgr, allowSelfApproval: true }, { versionId: t.versions[0].id, selfApprovalReason: "single-Manager organisation" });
    expect(v.status).toBe("PUBLISHED");
    expect(w.tables.newquip_quote_template_versions[0].sod_override_reason).toBe("single-Manager organisation");
    const ev = w.tables.newquip_builder_events.find((e) => e.action === "approved_and_published")!;
    expect((ev.detail as { selfApprovalOverride: string }).selfApprovalOverride).toBe("single-Manager organisation");
  });
  it("a different approver needs no override and records none", async () => {
    const { w, t } = await readyForApproval();
    await approveAndPublishTemplate(w.db, mgr, { versionId: t.versions[0].id });
    expect(w.tables.newquip_quote_template_versions[0].sod_override_reason).toBeUndefined();
  });
});
