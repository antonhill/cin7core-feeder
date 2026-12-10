import { describe, expect, it } from "vitest";
import { takeOpeningRead, OPENING_MAX_AGE_MS, type OpeningReads } from "../[id]/bundle-seed";

const mk = (over: Partial<OpeningReads> = {}): OpeningReads => ({ key: "k1", at: 1_000, readAt: 900, customer: { ok: true, data: { c: 1 } as never }, budget: { ok: true, data: { b: 1 } as never }, ...over });
const never = () => false;

describe("takeOpeningRead: the opening bundle's customer / Budget reads are used once, only while still trustworthy", () => {
  it("hands the part to every panel (and to a re-mounted panel) while it is valid", () => {
    const o = mk();
    expect(takeOpeningRead(o, "k1", "customer", "CustomerPanel", 2_000, never)?.data).toEqual({ c: 1 });
    expect(takeOpeningRead(o, "k1", "customer", "CustomerPanel", 2_020, never)?.data).toEqual({ c: 1 }); // the page re-mounts its panels a few ms after opening
    expect(takeOpeningRead(o, "k1", "customer", "ConfirmationPanel", 2_020, never)?.data).toEqual({ c: 1 });
  });
  it("never for another quotation version or viewer (key mismatch), or when the key is unknown", () => {
    expect(takeOpeningRead(mk(), "k2", "customer", "A", 2_000, never)).toBeNull();
    expect(takeOpeningRead(mk(), "", "customer", "A", 2_000, never)).toBeNull();
  });
  it("never after 10 s, measured from arrival and from the server's read time", () => {
    expect(takeOpeningRead(mk(), "k1", "budget", "A", 1_000 + OPENING_MAX_AGE_MS, never)).toBeNull();
    expect(takeOpeningRead(mk({ readAt: 1_000 - OPENING_MAX_AGE_MS }), "k1", "budget", "A", 1_500, never)).toBeNull();
  });
  it("never once the person has touched the page since the bundle arrived (e.g. chose another customer)", () => {
    expect(takeOpeningRead(mk(), "k1", "customer", "A", 2_000, (since) => since === 1_000)).toBeNull();
  });
  it("a part that failed or is missing is not seeded: the panel reads for itself", () => {
    expect(takeOpeningRead(mk({ customer: { ok: false, error: "x" } }), "k1", "customer", "A", 2_000, never)).toBeNull();
    expect(takeOpeningRead(mk({ budget: undefined }), "k1", "budget", "A", 2_000, never)).toBeNull();
    expect(takeOpeningRead(null, "k1", "budget", "A", 2_000, never)).toBeNull();
  });
});

describe("takeOpeningRead: Estimator / Manager parts", () => {
  const mk2 = (over: Partial<OpeningReads> = {}): OpeningReads => ({ key: "k1", at: 1_000, readAt: 900, readiness: { ok: true, data: { rows: [] } as never }, pricing: { ok: true, data: { p: 1 } as never }, ...over });
  it("serves readiness and pricing under the same binding rules", () => {
    expect(takeOpeningRead(mk2(), "k1", "readiness", "R", 2_000, never)?.data).toEqual({ rows: [] });
    expect(takeOpeningRead(mk2(), "k1", "pricing", "P", 2_000, never)?.data).toEqual({ p: 1 });
    expect(takeOpeningRead(mk2(), "k2", "pricing", "P", 2_000, never)).toBeNull(); // another quotation version or viewer
    expect(takeOpeningRead(mk2(), "k1", "pricing", "P", 2_000, () => true)).toBeNull(); // the person has touched the page
  });
  it("a Rep's bundle simply has no pricing part: nothing to take", () => {
    expect(takeOpeningRead(mk2({ pricing: undefined }), "k1", "pricing", "P", 2_000, never)).toBeNull();
  });
});
