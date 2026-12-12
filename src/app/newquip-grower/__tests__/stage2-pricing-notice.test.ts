import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The unpriced-lines and demo-quantity notice must reach the Estimator workspace as well as the other stages.
describe("Stage 2 pricing notice", () => {
  const page = readFileSync("src/app/newquip-grower/[id]/page.tsx", "utf8");
  it("is rendered both on and off the workspace", () => {
    expect(page).toContain("{!wsStage2 && !startUx && !(phaseUx && stage === 3) && !readOnlyP1 && pricingNotice}");
    expect(page).toContain("{pricingNotice}"); // inside the workspace's one Supporting details
  });
});
