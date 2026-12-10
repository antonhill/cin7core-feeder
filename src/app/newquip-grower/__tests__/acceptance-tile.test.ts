import { describe, expect, it } from "vitest";
import { acceptanceTile } from "../[id]/HandoverOverview";

const base = { final: true, requires: true, accepted: false, status: "ACCEPTANCE_PENDING_VERIFICATION" };
describe("customer acceptance tile", () => {
  it("a recorded acceptance without evidence asks for the evidence, not for verification", () => {
    const t = acceptanceTile({ ...base, evidenceNeeded: true });
    expect(t).toMatchObject({ status: "Evidence needed", detail: "Attach the evidence of the acceptance first." });
  });
  it("an emailed acceptance still asks for verification", () => {
    expect(acceptanceTile(base).detail).toMatch(/must verify/);
  });
});
