import { describe, expect, it } from "vitest";
import { handoverReadiness } from "../handover-readiness";

describe("handoverReadiness: the first unmet prerequisite, same words for every login", () => {
  it("Rep has not submitted", () => {
    expect(handoverReadiness({ state: "REP_DRAFT", signedOff: false, final: false })).toEqual({ ready: false, step: "submit", message: "Waiting for the Rep to submit the quotation", goPhase: 1, goLabel: "Go to Configure & Submit" });
  });
  it("with the Estimator, not signed off", () => {
    expect(handoverReadiness({ state: "ESTIMATOR_REVIEW", signedOff: false, final: false })).toMatchObject({ ready: false, step: "review", message: "Waiting for Estimator review and sign-off", goPhase: 2, goLabel: "Go to Cost & Verify" });
  });
  it("signed off, awaiting the Manager", () => {
    expect(handoverReadiness({ state: "ESTIMATOR_REVIEW", signedOff: true, final: false })).toMatchObject({ ready: false, step: "approve", message: "Waiting for Manager approval", goPhase: 3, goLabel: "Go to Approve or Return" });
  });
  it("a draft wins over a stale sign-off flag (the earliest unmet step is named)", () => {
    expect(handoverReadiness({ state: "REP_DRAFT", signedOff: true, final: false }).step).toBe("submit");
  });
  it("approved: ready, nothing to wait for", () => {
    expect(handoverReadiness({ state: "MANAGER_APPROVED_FINAL", signedOff: true, final: true })).toEqual({ ready: true, step: null, message: "", goPhase: null, goLabel: null });
  });
});
