import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { evaluateDraft } from "@/newquip/grower/evaluate";
import { readyDraft } from "@/newquip/grower/__tests__/golden";
import { testPriceSource } from "@/newquip/grower/__tests__/test-snapshot";
import { GOLDEN_LIBRARY } from "@/newquip/grower/__tests__/golden-catalogue";
import type { QuoteDraft } from "@/newquip/grower/draft";
import { buildAcceptedBaseline, hashOf, type AcceptedBaseline } from "@/newquip/quote/baseline";
import { createProjectFromAcceptedQuote, sendToEstimator, sendToEstimatorUnpriced, verifySealedQuotePin } from "@/lib/newquip-quotes/quote-store";
import { issueQuotationDocument } from "@/lib/newquip-quotes/document-store";
import { sendQuotationToCustomer } from "@/lib/newquip-quotes/send-store";
import { prepareBudget } from "@/lib/newquip-quotes/budget-quotation";
import { evaluationContext } from "@/lib/newquip-quotes/context";
import { resolveCurrentPinnedTemplate, retireTemplateVersion } from "../template-store";
import { GROWER_TEMPLATE_KEY } from "../template-schema";
import { builderWorld, mgr } from "./builder-world";

// AUDIT of every path that seals, freezes, issues, sends or converts a pinned quotation: each re-verifies the pin and refuses (nothing written) on a mismatch.
const refused = /no longer matches what was published/;
const approvals = { customerConfirmedAt: "t", customerConfirmedCents: 1, customerConfirmedBy: "r", handoffBy: "r", estimatorSignoffBy: "e", estimatorSignoffAt: "t", managerApprovedBy: "m", managerApprovedAt: "t" };
const ctx = { priceSource: testPriceSource(), withholdCost: false };

async function approvedPinnedQuote(tamper?: (b: AcceptedBaseline) => void) {
  const w = await builderWorld();
  const pin = await resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY);
  const draft: QuoteDraft = { ...readyDraft(), estimator: { ...readyDraft().estimator, pinnedTemplate: structuredClone(pin) } };
  const { baseline } = buildAcceptedBaseline({ mappingLibrary: GOLDEN_LIBRARY as never, quoteRef: "NQ-Q-0300", revision: 1, draft, evaluation: evaluateDraft(draft, ctx), approvals });
  const b = JSON.parse(JSON.stringify(baseline)) as AcceptedBaseline; tamper?.(b);
  w.tables.newquip_quotes = [{ id: "q1", org_id: "o1", quote_ref: "NQ-Q-0300", revision: 1, state: "MANAGER_APPROVED_FINAL", draft, draft_hash: "h", accepted_baseline: b, baseline_hash: hashOf(b), template_version_id: pin.templateVersionId, project_id: null }];
  return { w, pin, draft };
}
const tamperedPin = (b: AcceptedBaseline) => { b.templatePin!.contentHash = "0".repeat(64); };   // baseline re-hashed by the helper, so only the pin check can catch it
const rowOf = (w: Awaited<ReturnType<typeof approvedPinnedQuote>>["w"]) => w.tables.newquip_quotes[0];

describe("sealed quotations: conversion, document issue and customer send re-verify the sealed pin", () => {
  it("an intact sealed pin passes (also after the template version is retired); a legacy quotation is not affected and makes no database call", async () => {
    const { w, pin } = await approvedPinnedQuote();
    await expect(verifySealedQuotePin(w.db, "o1", rowOf(w) as never)).resolves.toBeUndefined();
    await retireTemplateVersion(w.db, mgr, { versionId: pin.templateVersionId });
    await expect(verifySealedQuotePin(w.db, "o1", rowOf(w) as never)).resolves.toBeUndefined();
    const spy = { from: vi.fn() } as never;
    await expect(verifySealedQuotePin(spy, "o1", { template_version_id: null, accepted_baseline: { } })).resolves.toBeUndefined();
    expect((spy as unknown as { from: ReturnType<typeof vi.fn> }).from).not.toHaveBeenCalled();
  });
  it("createProjectFromAcceptedQuote refuses a tampered sealed pin and a pin/column mismatch (no project created)", async () => {
    const { w } = await approvedPinnedQuote(tamperedPin);
    await expect(createProjectFromAcceptedQuote(w.db, "o1", "m@x", "q1")).rejects.toThrow(refused);
    expect(w.tables.projects ?? []).toEqual([]); expect(rowOf(w).project_id).toBeNull();
    const w2 = (await approvedPinnedQuote()).w; rowOf(w2).template_version_id = null;
    await expect(createProjectFromAcceptedQuote(w2.db, "o1", "m@x", "q1")).rejects.toThrow(refused);
  });
  it("issueQuotationDocument refuses a tampered sealed pin before reading the customer or issuing anything", async () => {
    const { w } = await approvedPinnedQuote(tamperedPin);
    await expect(issueQuotationDocument(w.db, "o1", "q1", { email: "m@x" }, [], {} as never)).rejects.toThrow(refused);
    expect(w.tables.newquip_quotation_documents ?? []).toEqual([]);
  });
  it("sendQuotationToCustomer refuses a tampered sealed pin before validating or sending anything", async () => {
    const { w } = await approvedPinnedQuote(tamperedPin);
    await expect(sendQuotationToCustomer(w.db, "o1", "q1", { email: "m@x" }, {} as never, {} as never, {} as never, vi.fn() as never)).rejects.toThrow(refused);
  });
});

describe("handoff and budget paths re-verify the draft pin", () => {
  const tamperDraft = (d: QuoteDraft) => { (d.estimator.pinnedTemplate!.rules.find((r) => r.itemKey === "led_light")!.default as { divisor: number }).divisor = 1; };
  const stageDraft = async () => {
    const { w, pin, draft } = await approvedPinnedQuote(); tamperDraft(draft);
    Object.assign(rowOf(w), { state: "REP_DRAFT", accepted_baseline: null, baseline_hash: null, draft });
    return { w, pin };
  };
  it("sendToEstimator and sendToEstimatorUnpriced (the handoff freezes an indicative snapshot)", async () => {
    const { w } = await stageDraft();
    await expect(sendToEstimator(w.db, "o1", new Set(["rep"]), "r@x", "q1", evaluationContext(true), { confirmedAmountCents: 1, confirmedBy: "c" })).rejects.toThrow(refused);
    await expect(sendToEstimatorUnpriced(w.db, "o1", new Set(["rep"]), "r@x", "q1", evaluationContext(true), { acknowledged: true })).rejects.toThrow(refused);
    expect(rowOf(w).state).toBe("REP_DRAFT");
  });
  it("prepareBudget (the customer budget quotation, preview and send)", async () => {
    const { w } = await stageDraft();
    await expect(prepareBudget(w.db, "o1", "q1", {} as never)).rejects.toThrow(refused);
  });
});
