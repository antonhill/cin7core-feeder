import { describe, expect, it } from "vitest";
import { assertNotOwnApproval } from "../own-approval";

describe("direct-path own-approval refusal", () => {
  it("allows a different approver", () => expect(() => assertNotOwnApproval("b@x.test", ["a@x.test", null], "this claim")).not.toThrow());
  it("refuses any preparer, ignoring case and spaces", () => {
    expect(() => assertNotOwnApproval(" A@X.test ", ["c@x.test", "a@x.test"], "this claim")).toThrow(/someone else must approve/);
  });
  it("refuses an unknown or empty approver (fail closed)", () => {
    expect(() => assertNotOwnApproval("unknown", ["a@x.test"], "this claim")).toThrow(/identity/);
    expect(() => assertNotOwnApproval("", [], "this claim")).toThrow(/identity/);
    expect(() => assertNotOwnApproval(null, [], "this claim")).toThrow(/identity/);
  });
});
