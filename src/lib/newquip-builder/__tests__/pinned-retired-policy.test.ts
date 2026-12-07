import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { evaluateDraft } from "@/newquip/grower/evaluate";
import { readyDraft } from "@/newquip/grower/__tests__/golden";
import { testPriceSource } from "@/newquip/grower/__tests__/test-snapshot";
import { GOLDEN_LIBRARY } from "@/newquip/grower/__tests__/golden-catalogue";
import type { QuoteDraft } from "@/newquip/grower/draft";
import { buildAcceptedBaseline, baselineMatchesHash } from "@/newquip/quote/baseline";
import { createQuote, estimatorSignOff, managerApprove, verifySealedQuotePin } from "@/lib/newquip-quotes/quote-store";
import { evaluationContext } from "@/lib/newquip-quotes/context";
import { approveAndPublishTemplate, createTemplateWithDraft, pinForNewQuote, resolveCurrentPinnedTemplate, submitTemplateForReview, verifyStoredPin } from "../template-store";
import { GROWER_TEMPLATE_KEY, growerTemplateDefinition } from "../template-schema";
import { retireVersion } from "../version-store";
import { PRODUCT_SPEC, RULE_SET_SPEC } from "../kinds";
import { builderWorld, est, mgr } from "./builder-world";

// OWNER POLICY on RETIRED inputs: (1) already-created pins stay reproducible (verify, evaluate, sign off, seal); (2) a NEW quotation is refused if the current template references a retired rule set or
// product version; (3) publishing a template that references a retired version is refused.
const ON = { NEWQUIP_PINNED_TEMPLATE_ENABLED: "true" };
const ctx = { priceSource: testPriceSource(), withholdCost: false };
const approvals = { customerConfirmedAt: "t", customerConfirmedCents: 1, customerConfirmedBy: "r", handoffBy: "r", estimatorSignoffBy: "e", estimatorSignoffAt: "t", managerApprovedBy: "m", managerApprovedAt: "t" };
const retireProduct = async (w: Awaited<ReturnType<typeof builderWorld>>, key: string) => {
  const parent = w.tables.newquip_products.find((p) => p.key === key)!;
  const v = w.tables.newquip_product_versions.find((r) => r.product_id === parent.id)!;
  await retireVersion(w.db, PRODUCT_SPEC, mgr, { versionId: v.id as string });
};
const retireRules = async (w: Awaited<ReturnType<typeof builderWorld>>) => retireVersion(w.db, RULE_SET_SPEC, mgr, { versionId: w.tables.newquip_rule_versions[0].id as string });

describe("(2) NEW quotations are refused when the current template references retired inputs", () => {
  it("a retired PRODUCT: no pin is resolved, nothing is created, never unpinned", async () => {
    const w = await builderWorld(); await retireProduct(w, "grower-cup-drinker");
    await expect(resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY)).rejects.toThrow(/New quotations cannot be started.*retired product grower-cup-drinker v1/);
    const inserts: unknown[] = [];
    const real = w.db as unknown as { from: (t: string) => Record<string, unknown> };
    const db = { from: (t: string) => { const c = real.from(t); if (t === "newquip_quotes") { const ins = c.insert as (p: unknown) => unknown; c.insert = (p: unknown) => { inserts.push(p); return ins(p); }; } return c; } } as never;
    await expect((async () => { const pin = await pinForNewQuote(db, "o1", { poc: false, env: ON }); return createQuote(db, "o1", "rep@x", readyDraft(), { pinnedTemplate: pin }); })()).rejects.toThrow(/retired product/);
    expect(inserts).toEqual([]); // nothing created, and not created unpinned
  });
  it("a retired RULE SET is refused the same way", async () => {
    const w = await builderWorld(); await retireRules(w);
    await expect(pinForNewQuote(w.db, "o1", { poc: false, env: ON })).rejects.toThrow(/retired rule set grower-house v1/);
  });
  it("every retired input is named; the setting off or a POC demonstration is untouched (no check, no refusal)", async () => {
    const w = await builderWorld(); await retireProduct(w, "grower-cup-drinker"); await retireProduct(w, "grower-bulk-tank"); await retireRules(w);
    await expect(resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY)).rejects.toThrow(/rule set grower-house v1, product grower-bulk-tank v1|product grower-cup-drinker v1/);
    expect(await pinForNewQuote(w.db, "o1", { poc: false, env: {} })).toBeUndefined();
    expect(await pinForNewQuote(w.db, "o1", { poc: true, env: ON })).toBeUndefined();
  });
  it("a template whose inputs are all current is unaffected", async () => {
    const w = await builderWorld();
    expect((await resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY)).version).toBe(1);
  });
});

describe("(1) historical pinned quotations stay reproducible after their inputs are retired", () => {
  it("verifies, evaluates, seals, and passes the sign-off / approval pin checks", async () => {
    const w = await builderWorld();
    const pin = await resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY); // created while everything was current
    const draft: QuoteDraft = { ...readyDraft(), estimator: { ...readyDraft().estimator, pinnedTemplate: structuredClone(pin) } };
    const before = evaluateDraft(draft, ctx);
    await retireProduct(w, "grower-cup-drinker"); await retireRules(w);
    // pin verification (the gate used by sign-off, handoff, budget, pricing writes)
    await expect(verifyStoredPin(w.db, "o1", { templateVersionId: pin.templateVersionId, pin })).resolves.toBeUndefined();
    // evaluation is unchanged and READY
    const after = evaluateDraft(draft, ctx);
    expect(JSON.stringify(after)).toBe(JSON.stringify(before)); expect(after.readiness.state).toBe("READY");
    // sealing works and the sealed pin still verifies
    const { baseline, hash } = buildAcceptedBaseline({ mappingLibrary: GOLDEN_LIBRARY as never, quoteRef: "NQ-Q-0500", revision: 1, draft, evaluation: after, approvals });
    expect(baselineMatchesHash(baseline, hash)).toBe(true);
    w.tables.newquip_quotes = [{ id: "q1", org_id: "o1", accepted_baseline: JSON.parse(JSON.stringify(baseline)), template_version_id: pin.templateVersionId }];
    await expect(verifySealedQuotePin(w.db, "o1", w.tables.newquip_quotes[0] as never)).resolves.toBeUndefined();
    // the real sign-off and approval functions are not stopped by the pin check (any other refusal is theirs, not a pin refusal)
    w.tables.newquip_quotes = [{ id: "q1", org_id: "o1", quote_ref: "NQ-Q-0500", revision: 1, state: "ESTIMATOR_REVIEW", draft, draft_hash: "h", template_version_id: pin.templateVersionId, estimator_signoff_hash: "h", customer_confirmed_cents: 1 }];
    for (const run of [
      () => estimatorSignOff(w.db, "o1", new Set(["estimator"]), "e@x", "q1", evaluationContext(false)),
      () => managerApprove(w.db, "o1", new Set(["manager"]), "m@x", "q1", evaluationContext(false)),
    ]) { const msg = await run().then(() => "", (e: Error) => e.message); expect(msg).not.toMatch(/no longer matches what was published/); }
  });
});

describe("(3) publication rejects retired references", () => {
  const review = async (w: Awaited<ReturnType<typeof builderWorld>>, def: unknown = growerTemplateDefinition()) => {
    const t = await createTemplateWithDraft(w.db, est, { key: "t-two", name: "T2", definition: def, reason: "r" });
    await submitTemplateForReview(w.db, est, { versionId: t.versions[0].id });
    return t.versions[0].id;
  };
  it("approve-and-publish refuses when the only rule set version is retired", async () => {
    const w = await builderWorld({ publishTemplate: false }); await retireRules(w);
    await expect(approveAndPublishTemplate(w.db, mgr, { versionId: w.t.versions[0].id })).rejects.toThrow(/Rule set "grower-house" has no published version/);
    expect(w.tables.newquip_quote_template_versions[0].status).toBe("REVIEW");
  });
  it("approve-and-publish refuses when a referenced product version is retired (latest or explicitly pinned)", async () => {
    const w = await builderWorld({ publishTemplate: false }); await retireProduct(w, "grower-cup-drinker");
    await expect(approveAndPublishTemplate(w.db, mgr, { versionId: w.t.versions[0].id })).rejects.toThrow(/Product "grower-cup-drinker" has no published version/);
    const explicit = growerTemplateDefinition(); explicit.sections.flatMap((s) => s.items).find((i) => i.itemKey === "bulk_tank")!.productVersion = 1;
    const w2 = await builderWorld({ publishTemplate: false }); await retireProduct(w2, "grower-bulk-tank");
    const id = await review(w2, explicit);
    await expect(approveAndPublishTemplate(w2.db, mgr, { versionId: id })).rejects.toThrow(/Product "grower-bulk-tank" has no published version 1/);
  });
  it("an explicit rule set version that has been retired is refused even though a newer one is published", async () => {
    const w = await builderWorld({ publishTemplate: false });
    const { saveDraft, publishVersion } = await import("../version-store");
    const { GROWER_RULES_DATA } = await import("../grower-rules-data");
    const r2 = await saveDraft(w.db, RULE_SET_SPEC, est, { parentId: w.rs.id, content: GROWER_RULES_DATA, reason: "v2" });
    await publishVersion(w.db, RULE_SET_SPEC, mgr, { versionId: r2.id });
    await retireRules(w); // v1 retired, v2 published
    const def = growerTemplateDefinition(); def.ruleSetVersion = 1;
    const id = await review(w, def);
    await expect(approveAndPublishTemplate(w.db, mgr, { versionId: id })).rejects.toThrow(/Rule set "grower-house" has no published version 1/);
  });
  it("rule set and product versions reference nothing else, so publishing them cannot depend on a retired version (stated, and the store has no such reference)", async () => {
    const w = await builderWorld();
    expect(JSON.stringify(w.tables.newquip_rule_versions.map((r) => r.rules))).not.toMatch(/versionId/);
    expect(JSON.stringify(w.tables.newquip_product_versions.map((r) => r.components))).not.toMatch(/versionId/);
  });
});
