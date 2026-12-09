import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { evaluateDraft } from "@/newquip/grower/evaluate";
import { readyDraft } from "@/newquip/grower/__tests__/golden";
import { testPriceSource } from "@/newquip/grower/__tests__/test-snapshot";
import { GOLDEN_LIBRARY } from "@/newquip/grower/__tests__/golden-catalogue";
import type { QuoteDraft } from "@/newquip/grower/draft";
import { buildAcceptedBaseline } from "@/newquip/quote/baseline";
import { estimatorSignOff, managerApprove } from "@/lib/newquip-quotes/quote-store";
import { evaluationContext } from "@/lib/newquip-quotes/context";
import { resolveCurrentPinnedTemplate, saveTemplateDraft, submitTemplateForReview, approveAndPublishTemplate } from "../template-store";
import { GROWER_TEMPLATE_KEY, growerTemplateDefinition } from "../template-schema";
import { GROWER_RULES_DATA } from "../grower-rules-data";
import { RULE_SET_SPEC } from "../kinds";
import { publishVersion, saveDraft } from "../version-store";
import type { RuleDef } from "../rule-schema";
import { builderWorld, est, mgr } from "./builder-world";

// A pinned rule set (genuinely PUBLISHED, so the pin verifies) that ADDS an item with a quantity and NO approved mapping or price: the quotation must not become READY, so it can be neither
// signed off nor approved, and no baseline can be sealed. Nothing is priced from a guess.
const EXTRA: RuleDef = {
  id: "GROWER-EXTRA-001", itemKey: "extra_widget", label: "Extra widget", sourceInputs: [], classification: "manual", mode: "manual", treatment: "estimator_input", overrideAllowed: true, estimatorEntry: true,
  historic: { quantityPerRoom: null, source: "n/a" }, evidence: "Added by a template version.", confidence: "none", seanQuestion: "n/a",
};
async function worldWithExtra() {
  const w = await builderWorld();
  const r2 = await saveDraft(w.db, RULE_SET_SPEC, est, { parentId: w.rs.id, content: [...GROWER_RULES_DATA, EXTRA], reason: "add an extra item" });
  await publishVersion(w.db, RULE_SET_SPEC, mgr, { versionId: r2.id });
  const d = await saveTemplateDraft(w.db, est, { templateId: w.t.id, definition: growerTemplateDefinition(), reason: "adopt rule v2" });
  await submitTemplateForReview(w.db, est, { versionId: d.id });
  await approveAndPublishTemplate(w.db, mgr, { versionId: d.id });
  const pin = await resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY);
  expect(pin.version).toBe(2);
  expect(pin.rules.map((r) => r.itemKey as string)).toContain("extra_widget");
  const draft: QuoteDraft = readyDraft(); draft.config.estimatorQuantities = { ...draft.config.estimatorQuantities, extra_widget: 5 } as never;
  draft.estimator.pinnedTemplate = structuredClone(pin);
  return { w, pin, draft };
}
const ctx = { priceSource: testPriceSource(), withholdCost: false };
const approvals = { customerConfirmedAt: "t", customerConfirmedCents: 1, customerConfirmedBy: "r", handoffBy: "r", estimatorSignoffBy: "e", estimatorSignoffAt: "t", managerApprovedBy: "m", managerApprovedAt: "t" };

describe("an added item with a quantity and no approved mapping or price", () => {
  it("is calculated (quantity > 0) but unmapped and unpriced: the quotation is BLOCKED, not READY", async () => {
    const { draft } = await worldWithExtra();
    const ev = evaluateDraft(draft, ctx);
    const line = ev.budget!.lines.find((l) => (l.itemKey as string) === "extra_widget")!;
    expect(line.quantity).toBe(60); expect(line.status).toBe("unmapped"); expect(line.sku).toBeNull(); expect(line.unitPrice).toBeNull(); expect(line.revenueExTax).toBeNull();
    expect(ev.budget!.incomplete).toBe(true);
    expect(ev.readiness.state).toBe("BLOCKED"); expect(ev.readiness.reasons.join(" ")).toMatch(/Extra widget: product mapping not confirmed/);
    expect(evaluateDraft(readyDraft(), ctx).readiness.state).toBe("READY"); // the same quotation without the added item is READY
  });
  it("no baseline can be sealed for it", async () => {
    const { draft } = await worldWithExtra();
    expect(() => buildAcceptedBaseline({ mappingLibrary: GOLDEN_LIBRARY as never, quoteRef: "Q", revision: 1, draft, evaluation: evaluateDraft(draft, ctx), approvals })).toThrow(/not READY/);
  });
  it("Estimator sign-off and Manager approval refuse it (the pin itself verifies; readiness is what blocks)", async () => {
    const { w, pin, draft } = await worldWithExtra();
    w.tables.newquip_quotes = [{ id: "q1", org_id: "o1", quote_ref: "NQ-Q-0001", revision: 1, state: "ESTIMATOR_REVIEW", draft, draft_hash: "h", template_version_id: pin.templateVersionId, estimator_signoff_hash: null, customer_confirmed_cents: 1 }];
    await expect(estimatorSignOff(w.db, "o1", new Set(["estimator"]), "e@x", "q1", evaluationContext(false))).rejects.toThrow(/mapping|ready|READY|blocked|resolve|cannot/i);
    expect(w.tables.newquip_quotes[0].estimator_signoff_hash).toBeNull();
    (w.tables.newquip_quotes[0] as Record<string, unknown>).estimator_signoff_hash = "h";
    await expect(managerApprove(w.db, "o1", new Set(["manager"]), "m@x", "q1", evaluationContext(false))).rejects.toThrow(/mapping|ready|READY|blocked|resolve|cannot/i);
    expect(w.tables.newquip_quotes[0].state).toBe("ESTIMATOR_REVIEW"); expect(w.tables.newquip_quotes[0].accepted_baseline).toBeUndefined();
  });
  it("FINDING (pinned in a test): the existing mapping mechanism does not know an added item, so mapping it does not make it priceable - it stays BLOCKED (fails closed) until Phase 1B adds per-item mapping for template-added items", async () => {
    const { draft } = await worldWithExtra();
    const mapped = { ...draft, estimator: { ...draft.estimator, confirmedMappings: { ...draft.estimator.confirmedMappings, extra_widget: "NQ1161" } as never } };
    const ev = evaluateDraft(mapped, ctx);
    const l = ev.budget!.lines.find((x) => (x.itemKey as string) === "extra_widget")!;
    expect(l.sku).toBeNull(); expect(l.status).toBe("unmapped"); expect(ev.readiness.state).toBe("BLOCKED");
  });
});
