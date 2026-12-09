import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = join(__dirname, "..");
const fn = (file: string) => {
  const sql = readFileSync(join(dir, file), "utf8");
  const start = sql.indexOf("create or replace function project_claims_guard()");
  const end = sql.indexOf("\n$$;", start);
  return sql.slice(start, end);
};
const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("--"));

describe("0144 claim approval serialisation", () => {
  const old = fn("0103_project_opening_commitments.sql"), next = fn("0144_claim_approval_serialisation.sql");
  it("is the 0103 guard plus exactly one advisory-lock statement", () => {
    const added = lines(next).filter((l) => !lines(old).includes(l));
    expect(added).toHaveLength(1);
    expect(added[0]).toMatch(/^perform pg_advisory_xact_lock\(hashtextextended\('project_claim_approval:' \|\| new\.project_id::text, 0\)\);$/);
    expect(lines(old).filter((l) => !lines(next).includes(l))).toEqual([]);
  });
  it("takes the lock before the staleness check, inside the APPROVED branch", () => {
    const iApproved = next.indexOf("if new.status = 'APPROVED' then"), iLock = next.indexOf("pg_advisory_xact_lock"), iCheck = next.indexOf("previously-committed amounts are stale");
    expect(iApproved).toBeGreaterThan(0); expect(iLock).toBeGreaterThan(iApproved); expect(iCheck).toBeGreaterThan(iLock);
  });
  it("no later migration redefines the guard (so 0144 is the current definition)", () => {
    const { readdirSync } = require("node:fs") as typeof import("node:fs");
    const later = readdirSync(dir).filter((f) => f.endsWith(".sql") && f > "0144_" && readFileSync(join(dir, f), "utf8").includes("function project_claims_guard"));
    expect(later).toEqual([]);
  });
});
