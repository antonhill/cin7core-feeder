import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Source contract: the on-screen summary must not present internal notes as part of the customer document (the issued PDF carries neither).
describe("on-screen customer summary", () => {
  const src = readFileSync(join(process.cwd(), "src/app/newquip-grower/[id]/page.tsx"), "utf8");
  it("labels assumptions and exclusions as internal, not on the customer document", () => {
    expect(src).toContain("Internal notes below: they are not on the customer document.");
    expect(src).toContain("Assumptions (internal):");
    expect(src).toContain("Excluded items (internal):");
    expect(src).not.toContain("Excluded at your request");
  });
});
