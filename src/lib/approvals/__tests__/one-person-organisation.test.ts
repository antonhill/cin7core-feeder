// RC-3 gate: who is affected by the independent-approval restrictions, and what a ONE-PERSON organisation experiences.
// The restrictions apply only on the direct (approvals-engine-off) paths and to customer-acceptance verification, which is NewQuip-only.
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { assertNotOwnApproval } from "../own-approval";
import { verificationConflict } from "@/lib/newquip-quotes/verification-independence";

const read = (p: string) => readFileSync(p, "utf8");

describe("one-person organisation, direct approval paths (approvals engine off)", () => {
  const solo = "owner@example.test";
  it("cannot approve a quotation they created, handed off or signed off, and gets an explanation", () => {
    expect(() => assertNotOwnApproval(solo, [solo, solo, solo], "this quotation")).toThrow(/someone else must approve/);
    expect(() => assertNotOwnApproval("OWNER@Example.test ", [solo], "this claim")).toThrow(/someone else must approve/); // case and spacing do not help
  });
  it("is not blocked when a different person prepared it, and an unknown identity fails closed", () => {
    expect(() => assertNotOwnApproval(solo, ["rep@example.test"], "this quotation")).not.toThrow();
    expect(() => assertNotOwnApproval("unknown", [], "this quotation")).toThrow(/identity/);
  });
});

describe("one-person organisation, customer acceptance verification (NewQuip only)", () => {
  const solo = "owner@example.test";
  it("cannot verify an acceptance that the same person created, sent or recorded", () => {
    const sources = { quote: { created_by_email: solo, handoff_by_email: solo } as never, sends: [] as never, links: [] as never, response: {} as never };
    expect(verificationConflict({ email: solo }, sources)).toMatch(/prepared, sent or recorded/);
  });
});

describe("the restriction does not reach other customers", () => {
  it("claim separation is switched on only for the NewQuip organisation; the engine path passes no flag", () => {
    const projects = read("src/app/projects/actions.ts");
    expect(projects).toMatch(/approveClaim\(db, orgId, email \?\? "unknown", projectId, claimId, \{ enforceSeparation: isNewquipPocOrg\(orgId\) \}\)/);
    expect(projects).toMatch(/assertNewquipOrg\(orgId\);\s*await requireBusinessManager\("approve a variation"\)/); // variations: NewQuip-only action
    expect(read("src/lib/projects/project-store.ts")).toMatch(/if \(opts\.enforceSeparation\) assertNotOwnApproval/);
  });
  it("only NewQuip modules import the independence helpers (no Toolbox report, planner, sync or other-customer module does)", () => {
    
    const files = execSync("grep -rlE \"own-approval|verification-independence|enforceSeparation\" src --include=*.ts --include=*.tsx | grep -v __tests__", { encoding: "utf8" }).split("\n").filter(Boolean);
    const allowed = /^src\/(app\/projects|app\/newquip-grower|lib\/projects|lib\/approvals|lib\/newquip-quotes)\//;
    expect(files.filter((f) => !allowed.test(f))).toEqual([]);
  });
});
