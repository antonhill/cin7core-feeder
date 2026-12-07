import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { readyDraft } from "@/newquip/grower/__tests__/golden";
import type { PinnedTemplate, QuoteDraft } from "@/newquip/grower/draft";
import { estimatorSignOff, managerApprove } from "@/lib/newquip-quotes/quote-store";
import { evaluationContext } from "@/lib/newquip-quotes/context";
import { resolveCurrentPinnedTemplate, retireTemplateVersion, verifyStoredPin } from "../template-store";
import { GROWER_TEMPLATE_KEY } from "../template-schema";
import { contentHash } from "../canonical";
import { builderWorld, mgr } from "./builder-world";

// The pin lives in stored quotation data. It is re-verified against the template version row (and the rule set / product versions it froze) before sign-off and before the baseline is sealed.
const pinnedQuote = async () => {
  const w = await builderWorld();
  const pin = await resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY);
  const draft: QuoteDraft = { ...readyDraft(), estimator: { ...readyDraft().estimator, pinnedTemplate: structuredClone(pin) } };
  return { w, pin, draft };
};
const refused = /no longer matches what was published/;

describe("verifyStoredPin", () => {
  it("accepts an intact pin, a pin on a RETIRED template version, and an unpinned (legacy) quotation", async () => {
    const { w, pin } = await pinnedQuote();
    await expect(verifyStoredPin(w.db, "o1", { templateVersionId: pin.templateVersionId, pin })).resolves.toBeUndefined();
    await expect(verifyStoredPin(w.db, "o1", { templateVersionId: null, pin: undefined })).resolves.toBeUndefined();
    await retireTemplateVersion(w.db, mgr, { versionId: pin.templateVersionId });
    await expect(verifyStoredPin(w.db, "o1", { templateVersionId: pin.templateVersionId, pin })).resolves.toBeUndefined(); // retired still serves what was pinned to it
  });
  it("refuses a TAMPERED stored pin: edited rules (with or without a recomputed rule-set hash), swapped ids, wrong hash/version, dropped from either side", async () => {
    const { w, pin } = await pinnedQuote();
    const v = (p: PinnedTemplate, col: string | null = pin.templateVersionId) => verifyStoredPin(w.db, "o1", { templateVersionId: col, pin: p });
    const edited = structuredClone(pin); (edited.rules.find((r) => r.itemKey === "led_light")!.default as { divisor: number }).divisor = 1;
    await expect(v(edited)).rejects.toThrow(refused);                                              // hash no longer matches
    await expect(v({ ...edited, ruleSetContentHash: contentHash(edited.rules) })).rejects.toThrow(refused); // attacker recomputes the pin's own hash: still differs from the template row
    await expect(v({ ...pin, contentHash: "0".repeat(64) })).rejects.toThrow(refused);
    await expect(v({ ...pin, version: 7 })).rejects.toThrow(refused);
    await expect(v({ ...pin, ruleSetVersionId: "someone-else" })).rejects.toThrow(refused);
    await expect(v({ ...pin, templateVersionId: "forged" }, "forged")).rejects.toThrow(/not found/);
    await expect(v(pin, "a-different-version")).rejects.toThrow(refused);                          // column and pin disagree
    await expect(v(pin, null)).rejects.toThrow(refused);                                           // column cleared, pin still in the draft
    await expect(verifyStoredPin(w.db, "o1", { templateVersionId: pin.templateVersionId, pin: undefined })).rejects.toThrow(refused); // pin stripped from the draft, column remains
  });
  it("refuses when the published data it froze has changed underneath it (rule set, product, template definition)", async () => {
    const { w, pin } = await pinnedQuote();
    const v = () => verifyStoredPin(w.db, "o1", { templateVersionId: pin.templateVersionId, pin });
    const ruleRow = w.tables.newquip_rule_versions[0]; const label = (ruleRow.rules as { label: string }[])[0].label;
    (ruleRow.rules as { label: string }[])[0].label = "tampered"; await expect(v()).rejects.toThrow(refused); (ruleRow.rules as { label: string }[])[0].label = label;
    const comp = (w.tables.newquip_product_versions[0].components as { sku: string | null }[])[0]; const sku = comp.sku; comp.sku = "TAMPERED"; await expect(v()).rejects.toThrow(refused); comp.sku = sku;
    const def = w.tables.newquip_quote_template_versions[0].definition as { sections: { title: string }[] }; const title = def.sections[0].title; def.sections[0].title = "tampered"; await expect(v()).rejects.toThrow(refused); def.sections[0].title = title;
    await expect(v()).resolves.toBeUndefined();
  });
  it("another organisation cannot verify (or satisfy) this organisation's pin", async () => {
    const { w, pin } = await pinnedQuote();
    await expect(verifyStoredPin(w.db, "o2", { templateVersionId: pin.templateVersionId, pin })).rejects.toThrow(/not found/);
  });
});

describe("sign-off and sealing refuse a tampered stored pin before anything is written", () => {
  const stage = async (mutate: (d: QuoteDraft) => void) => {
    const { w, pin, draft } = await pinnedQuote(); mutate(draft);
    w.tables.newquip_quotes = [{ id: "q1", org_id: "o1", quote_ref: "NQ-Q-0001", revision: 1, state: "ESTIMATOR_REVIEW", draft, draft_hash: "h", template_version_id: pin.templateVersionId, estimator_signoff_hash: "h", customer_confirmed_cents: 1 }];
    return w;
  };
  const tamper = (d: QuoteDraft) => { const r = d.estimator.pinnedTemplate!.rules.find((x) => x.itemKey === "led_light")!; (r.default as { divisor: number }).divisor = 1; };
  it("managerApprove", async () => {
    const w = await stage(tamper);
    await expect(managerApprove(w.db, "o1", new Set(["manager"]), "m@x", "q1", evaluationContext(false))).rejects.toThrow(refused);
    expect(w.tables.newquip_quotes[0].state).toBe("ESTIMATOR_REVIEW"); expect(w.tables.newquip_quotes[0].accepted_baseline).toBeUndefined();
  });
  it("estimatorSignOff", async () => {
    const w = await stage(tamper);
    w.tables.newquip_quotes[0].estimator_signoff_hash = null;
    await expect(estimatorSignOff(w.db, "o1", new Set(["estimator"]), "e@x", "q1", evaluationContext(false))).rejects.toThrow(refused);
    expect(w.tables.newquip_quotes[0].estimator_signoff_hash).toBeNull();
  });
  it("a pin stripped from the draft while the row stays pinned is refused too", async () => {
    const w = await stage((d) => { delete d.estimator.pinnedTemplate; });
    await expect(managerApprove(w.db, "o1", new Set(["manager"]), "m@x", "q1", evaluationContext(false))).rejects.toThrow(refused);
  });
});
