import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { evaluateDraft } from "../../grower/evaluate";
import { readyDraft } from "../../grower/__tests__/golden";
import { testPriceSource } from "../../grower/__tests__/test-snapshot";
import { GOLDEN_LIBRARY } from "@/newquip/grower/__tests__/golden-catalogue";
import { calculateGrowerHouseWith } from "@/newquip/grower/calculate";
import { buildAcceptedBaseline, baselineMatchesHash, type TemplatePin } from "../baseline";
import { quoteToProjectBaseline } from "../to-project";
import { fakeDb } from "@/lib/newquip-builder/__tests__/fake-db";
import { createParentWithDraft, publishVersion, saveDraft, type BuilderAuth } from "@/lib/newquip-builder/version-store";
import { PRODUCT_SPEC, RULE_SET_SPEC } from "@/lib/newquip-builder/kinds";
import { GROWER_RULES_DATA, GROWER_RULE_SET_KEY } from "@/lib/newquip-builder/grower-rules-data";
import { growerCatalogueSeed } from "@/lib/newquip-builder/grower-catalogue-seed";
import { publishBlockers } from "@/lib/newquip-builder/product-schema";
import { growerTemplateDefinition, GROWER_TEMPLATE_KEY } from "@/lib/newquip-builder/template-schema";
import { approveAndPublishTemplate, createTemplateWithDraft, loadPinnedRules, retireTemplateVersion, saveTemplateDraft, submitTemplateForReview } from "@/lib/newquip-builder/template-store";
import { ruleDefsToGrowerRules } from "@/lib/newquip-builder/evaluator";

// B6 FREEZE REGRESSION. Once a quotation is approved its AcceptedBaseline (and the project baseline built from it) must be byte-for-byte unchanged by anything that happens to the world
// afterwards: a new template version, a retired template version, a changed product/mapping, a new rule version, new prices.

const mgr: BuilderAuth = { orgId: "o1", email: "m@x", canAuthor: true, canPublish: true };
const est: BuilderAuth = { orgId: "o1", email: "e@x", canAuthor: true, canPublish: false };
const approvals = { customerConfirmedAt: "t", customerConfirmedCents: 1, customerConfirmedBy: "r", handoffBy: "r", estimatorSignoffBy: "e", estimatorSignoffAt: "t", managerApprovedBy: "m", managerApprovedAt: "t" };

async function world() {
  const f = fakeDb();
  const rs = await createParentWithDraft(f.db, RULE_SET_SPEC, mgr, { key: GROWER_RULE_SET_KEY, name: "Grower House", content: GROWER_RULES_DATA, reason: "seed" });
  await publishVersion(f.db, RULE_SET_SPEC, mgr, { versionId: rs.versions[0].id });
  const products: Record<string, string> = {};
  for (const p of growerCatalogueSeed()) {
    const cur = p.versions[p.versions.length - 1];
    if (publishBlockers(p.kind, cur.components).length) continue;
    const made = await createParentWithDraft(f.db, PRODUCT_SPEC, mgr, { key: p.key, name: p.name, kind: p.kind, content: cur.components, reason: "seed" });
    await publishVersion(f.db, PRODUCT_SPEC, mgr, { versionId: made.versions[0].id });
    products[p.key] = made.id;
  }
  const t = await createTemplateWithDraft(f.db, est, { key: GROWER_TEMPLATE_KEY, name: "Grower House", definition: growerTemplateDefinition(), reason: "v1" });
  await submitTemplateForReview(f.db, est, { versionId: t.versions[0].id });
  const v1 = await approveAndPublishTemplate(f.db, mgr, { versionId: t.versions[0].id });
  return { ...f, rs, t, v1, products };
}
const pinOf = (v: Awaited<ReturnType<typeof world>>["v1"], key = GROWER_TEMPLATE_KEY): TemplatePin => ({ templateVersionId: v.id, templateKey: key, version: v.version, contentHash: v.contentHash!, ruleSetVersionId: v.resolvedRefs!.ruleSet.versionId, ruleSetContentHash: v.resolvedRefs!.ruleSet.contentHash });
const seal = (templatePin?: TemplatePin, tweak?: (d: ReturnType<typeof readyDraft>) => void, library: unknown = GOLDEN_LIBRARY) => {
  const draft = readyDraft(); tweak?.(draft);
  return buildAcceptedBaseline({ mappingLibrary: library as never, quoteRef: "NQ-Q-0100", revision: 1, draft, evaluation: evaluateDraft(draft, { priceSource: testPriceSource(), withholdCost: false }), approvals, ...(templatePin ? { templatePin } : {}) });
};

describe("a pin is optional and changes nothing for legacy quotations", () => {
  it("a baseline without a pin is exactly what it was before pinning existed (same hash, no field)", () => {
    const a = seal(); const b = seal();
    expect(a.hash).toBe(b.hash); expect("templatePin" in a.baseline).toBe(false);
  });
});

describe("freeze regression: the sealed baseline does not move", () => {
  it("publishing a new template version, a new rule version and retiring the old template version leave the baseline, its hash and the project baseline unchanged", async () => {
    const w = await world();
    const { baseline, hash } = seal(pinOf(w.v1));
    const json = JSON.stringify(baseline);
    const project = JSON.stringify(quoteToProjectBaseline(baseline, hash, "q1"));

    // the world moves on: new lighting rule version, new template version adopting it, old template version retired
    const changed = structuredClone(GROWER_RULES_DATA); (changed.find((r) => r.itemKey === "led_light")!.default as { divisor: number }).divisor = 20;
    const r2 = await saveDraft(w.db, RULE_SET_SPEC, est, { parentId: w.rs.id, content: changed, reason: "new lighting basis" });
    await publishVersion(w.db, RULE_SET_SPEC, mgr, { versionId: r2.id });
    const d = await saveTemplateDraft(w.db, est, { templateId: w.t.id, definition: growerTemplateDefinition(), reason: "adopt rule v2" });
    await submitTemplateForReview(w.db, est, { versionId: d.id });
    const v2 = await approveAndPublishTemplate(w.db, mgr, { versionId: d.id });
    await retireTemplateVersion(w.db, mgr, { versionId: w.v1.id });

    expect(JSON.stringify(baseline)).toBe(json);
    expect(baselineMatchesHash(baseline, hash)).toBe(true);
    expect(JSON.stringify(quoteToProjectBaseline(baseline, hash, "q1"))).toBe(project);
    expect(baseline.templatePin).toMatchObject({ templateVersionId: w.v1.id, version: 1 });
    expect(v2.version).toBe(2);
    // the pin still reproduces the ORIGINAL calculation, and equals what the baseline recorded
    const pinned = ruleDefsToGrowerRules(await loadPinnedRules(w.db, "o1", baseline.templatePin!.templateVersionId));
    const again = calculateGrowerHouseWith(pinned, structuredClone(baseline.configuration));
    expect(again.lines.map((l) => ({ itemKey: l.itemKey, ruleId: l.ruleId, basis: l.basis, quantityPerRoom: l.quantityPerRoom, projectQuantity: l.projectQuantity }))).toEqual(
      baseline.calculatedOutputs.lines.map((l) => ({ itemKey: l.itemKey, ruleId: l.ruleId, basis: l.basis, quantityPerRoom: l.quantityPerRoom, projectQuantity: l.projectQuantity })));
    // while a quotation made NOW under v2 would size the lights differently: the world really did change
    const now = calculateGrowerHouseWith(ruleDefsToGrowerRules(await loadPinnedRules(w.db, "o1", v2.id)), structuredClone(baseline.configuration));
    expect(now.lines.find((l) => l.itemKey === "led_light")!.defaultQuantityPerRoom).not.toBe(again.lines.find((l) => l.itemKey === "led_light")!.defaultQuantityPerRoom);
  });

  it("changing a product (new catalogue version) does not reach the baseline; the old pin still resolves the old product hashes", async () => {
    const w = await world();
    const { baseline, hash } = seal(pinOf(w.v1)); const json = JSON.stringify(baseline);
    const cupId = w.products["grower-cup-drinker"];
    const comps = structuredClone(growerCatalogueSeed().find((p) => p.key === "grower-cup-drinker")!.versions[0].components); comps[0].sku = "NEW-CUP-SKU";
    const d = await saveDraft(w.db, PRODUCT_SPEC, est, { parentId: cupId, content: comps, reason: "swap the cup" });
    await publishVersion(w.db, PRODUCT_SPEC, mgr, { versionId: d.id });
    expect(JSON.stringify(baseline)).toBe(json); expect(baselineMatchesHash(baseline, hash)).toBe(true);
    const cupRef = w.v1.resolvedRefs!.items.find((i) => i.itemKey === "cup_drinker")!;
    expect(cupRef.version).toBe(1); // the frozen template version still points at product version 1
    expect(w.tables.newquip_product_versions.find((r) => r.id === cupRef.versionId)!.content_hash).toBe(cupRef.contentHash);
  });

  it("changed prices, mappings and configuration produce a DIFFERENT baseline when re-frozen, never a change to the stored one", () => {
    const { baseline, hash } = seal(); const json = JSON.stringify(baseline);
    const dearer = seal(undefined, (d) => { d.estimator.charges = { ...d.estimator.charges, delivery: 999_000 }; });
    expect(dearer.hash).not.toBe(hash); expect(dearer.baseline.contractCents).not.toBe(baseline.contractCents);
    const repriced = seal(undefined, (d) => { d.estimator.unitPrices = { ...d.estimator.unitPrices, flex_auger: 175_000 }; });
    expect(repriced.hash).not.toBe(hash);
    // a changed saved package mapping (new library version, new SKU) is frozen only when a quotation is approved AFTER it; the stored baseline keeps the mapping version it was sealed with
    const lib = new Map(GOLDEN_LIBRARY); lib.set("led_light", { packageKey: "led_light", version: 2, lines: [{ sku: "FIXTURE-LED-V2", factor: 1, unit: "each", role: "FINISHED_GOOD" as const }] });
    const remapped = seal(undefined, (d) => { d.estimator.physicalCosts = { ...d.estimator.physicalCosts, "FIXTURE-LED-V2": { unitCostCents: 1000, source: "MANUAL_ESTIMATE", retrievedAt: "t", reason: "r" } as never }; }, lib);
    expect(remapped.hash).not.toBe(hash);
    expect(JSON.stringify(baseline.physicalScope)).toContain("FIXTURE-LED"); expect(JSON.stringify(baseline.physicalScope)).not.toContain("FIXTURE-LED-V2");
    const reconfigured = seal(undefined, (d) => { d.config.estimatorQuantities = { ...d.config.estimatorQuantities, feeder: 15 }; });
    expect(reconfigured.hash).not.toBe(hash);
    expect(JSON.stringify(baseline)).toBe(json); expect(baselineMatchesHash(baseline, hash)).toBe(true);
  });

  it("is deep-frozen: no field, nested field, array element or pin can be altered; a tampered copy fails the hash", async () => {
    const w = await world();
    const { baseline, hash } = seal(pinOf(w.v1));
    expect(() => { (baseline as { contractCents: number }).contractCents = 1; }).toThrow(TypeError);
    expect(() => { (baseline.templatePin as { version: number }).version = 9; }).toThrow(TypeError);
    expect(() => { baseline.commercial.lines[0].quantity = 99; }).toThrow(TypeError);
    expect(() => { baseline.rules.push({ ruleId: "x", itemKey: "x", classification: "x", treatment: "x" }); }).toThrow(TypeError);
    const tampered = JSON.parse(JSON.stringify(baseline)); tampered.templatePin.contentHash = "0".repeat(64);
    expect(baselineMatchesHash(tampered, hash)).toBe(false);
    const swapped = JSON.parse(JSON.stringify(baseline)); swapped.templatePin.version = 2;
    expect(baselineMatchesHash(swapped, hash)).toBe(false);
  });

  it("the pin is part of the sealed hash: the same quotation pinned to a different version hashes differently", async () => {
    const w = await world();
    const a = seal(pinOf(w.v1)); const b = seal({ ...pinOf(w.v1), version: 2, templateVersionId: "other" });
    expect(a.hash).not.toBe(b.hash);
  });
});
