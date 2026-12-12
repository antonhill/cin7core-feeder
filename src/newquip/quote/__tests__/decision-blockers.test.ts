import { describe, expect, it } from "vitest";
import { distinctDecisionBlockers } from "../decision-blockers";
import { firstCommercialBlocker } from "../handover-status";

describe("distinctDecisionBlockers", () => {
  it("says each fact once: the sign-off line and the restated commercial line drop out next to the real blocker", () => {
    expect(distinctDecisionBlockers(["The Estimator sign-off is missing", "Costing is incomplete: 30 SKU(s) have no supplier cost selected", "Not commercially ready: costing incomplete (amounts are indicative)"]))
      .toEqual(["Costing is incomplete: 30 SKU(s) have no supplier cost selected"]);
  });
  it("keeps the sign-off line when it is the only thing open, and never hides an unrelated blocker", () => {
    expect(distinctDecisionBlockers(["The Estimator sign-off is missing"])).toEqual(["The Estimator sign-off is missing"]);
    expect(distinctDecisionBlockers(["The Estimator sign-off is missing", "A company detail is missing", "A company detail is missing"])).toEqual(["A company detail is missing"]);
  });
});
describe("firstCommercialBlocker", () => {
  it("ignores the customer-snapshot blockers the Rep fixes in Configure", () => {
    const b = (id: string, owner: "Rep" | "Manager") => ({ id, severity: "blocker" as const, text: id, owner, next: "", where: null });
    expect(firstCommercialBlocker({ blockers: [b("customer:address", "Rep"), b("company", "Manager")] })).toEqual({ owner: "Manager", text: "company" });
    expect(firstCommercialBlocker({ blockers: [b("customer:address", "Rep")] })).toBeNull();
  });
});
