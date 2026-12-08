import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// package.json overrides exceljs's unzipper to a patched release (GHSA-2756-j7rr-9464). ExcelJS's
// streaming READER does not work with that release; the ordinary load/write paths do.
describe("exceljs streaming reader", () => {
  it("is not used anywhere in src", () => {
    // git grep exits 1 when nothing matches.
    const found = spawnSync("git", ["grep", "-l", "WorkbookReader", "--", "src", ":!*__tests__*"], { encoding: "utf8" });
    expect(found.status).toBe(1);
    expect(found.stdout).toBe("");
  });
});
