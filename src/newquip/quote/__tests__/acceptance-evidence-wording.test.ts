import { describe, expect, it } from "vitest";
import { computeStages } from "../stages";
import { deriveAcceptanceBanner } from "../stage5-banner";

const stages = (evidenceNeeded: boolean) => computeStages({
  state: "MANAGER_APPROVED_FINAL", revision: 1, ready: true, customerSelected: true, confirmed: true, signedOff: true,
  commercial: "ACCEPTANCE_PENDING_VERIFICATION", hasDocument: true, requiresAcceptance: true, projectLinked: false, evidenceNeeded,
});

describe("an acceptance recorded without evidence", () => {
  it("asks for the evidence, never for verification", () => {
    const s = stages(true);
    expect(deriveAcceptanceBanner(s[4], "ACCEPTANCE_PENDING_VERIFICATION")!.headline).toBe("Evidence needed");
    expect([s[4].summary, s[4].next, s[5].summary].join(" ")).not.toMatch(/verif/i);
  });
  it("keeps the verification wording once there is something to verify", () => {
    expect(deriveAcceptanceBanner(stages(false)[4], "ACCEPTANCE_PENDING_VERIFICATION")!.headline).toBe("Pending verification");
  });
});
