import { describe, expect, it } from "vitest";
import { managerVerifyCounts, managerVerifyText } from "../verify-wording";

const rows = [
  { sku: "A", usedBy: ["Bulk feed tank"] },
  { sku: "B", usedBy: ["Feeder"] },
  { sku: "OLD", usedBy: [] },
];

describe("managerVerifyCounts", () => {
  it("counts only costs a current line uses as required; older record entries are optional and separate", () => {
    expect(managerVerifyCounts(true, ["A", "B", "OLD"], rows)).toEqual({ required: 2, optional: 1 });
  });
  it("is zero for someone who cannot review", () => {
    expect(managerVerifyCounts(false, ["A", "B", "OLD"], rows)).toEqual({ required: 0, optional: 0 });
  });
});

describe("managerVerifyText", () => {
  it("says the required number, and names the optional ones without adding them", () => {
    const t = managerVerifyText({ required: 25, optional: 6 }) as string;
    expect(t).toMatch(/^Verify 25 supplier costs below\./);
    expect(t).toMatch(/6 older entries are on the record that no current line prices from; they are not counted here, but the costing check can still list them before sign-off\./);
  });
  it("gives no instruction when nothing required remains", () => {
    expect(managerVerifyText({ required: 0, optional: 3 })).toBeNull();
  });
});
