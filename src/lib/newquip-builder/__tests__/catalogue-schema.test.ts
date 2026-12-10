import { describe, expect, it } from "vitest";
import { growerCatalogueSeed } from "../grower-catalogue-seed";
import { parseComponents, productComponentsSchema, publishBlockers } from "../product-schema";
import { ruleDefSchema, parseRuleSet } from "../rule-schema";
import { GROWER_RULES_DATA } from "../grower-rules-data";
import { canonicalJson, contentHash } from "../canonical";

describe("product catalogue schema", () => {
  const good = { id: "a", sku: "NQ1", description: "d", identity: "source_backed", quantityStatus: "source_fixed", qtyPerUnit: 2, unit: "each", evidence: "e" };
  it("accepts a valid component and rejects unknown keys, bad quantities and inconsistent identity", () => {
    expect(parseComponents([good])).toHaveLength(1);
    expect(() => parseComponents([{ ...good, extra: 1 }])).toThrow();
    expect(() => parseComponents([{ ...good, qtyPerUnit: 0 }])).toThrow();
    expect(() => parseComponents([{ ...good, qtyPerUnit: null }])).toThrow();
    expect(() => parseComponents([{ ...good, sku: null }])).toThrow();
    expect(() => parseComponents([{ ...good, quantityStatus: "requires_validation" }])).toThrow(); // carries a quantity
    expect(() => parseComponents([good, good])).toThrow(/duplicate/);
    expect(productComponentsSchema.safeParse("x").success).toBe(false);
  });
  it("blocks publishing until every SKU and quantity is confirmed", () => {
    expect(publishBlockers("PACKAGE", parseComponents([good]))).toEqual([]);
    expect(publishBlockers("PACKAGE", [])).toContain("add at least one component");
    expect(publishBlockers("ITEM", parseComponents([good, { ...good, id: "b" }]))).toHaveLength(1);
    const open = parseComponents([{ ...good, id: "u", sku: null, identity: "unidentified", quantityStatus: "requires_validation", qtyPerUnit: null }]);
    expect(publishBlockers("PACKAGE", open).length).toBe(2);
  });
});

describe("Grower catalogue seed (existing compositions, unchanged)", () => {
  const seed = growerCatalogueSeed();
  it("covers the Grower items and every version is a valid component list", () => {
    expect(seed.length).toBeGreaterThanOrEqual(9);
    for (const p of seed) for (const v of p.versions) expect(() => parseComponents(v.components)).not.toThrow();
  });
  it("the LED light has the 2026-10 (SKU unmapped) and 2026-11 (confirmed) compositions as separate versions; the cup drinker's seven components are one publishable version", () => {
    const led = seed.find((p) => p.key === "grower-led-light")!;
    expect(led.versions).toHaveLength(2);
    expect(led.versions[0].revisions).toEqual(["grower-2026-10"]);
    expect(led.versions[1].revisions).toEqual(["grower-2026-11"]);
    expect(publishBlockers("PACKAGE", led.versions[0].components).length).toBeGreaterThan(0);
    expect(publishBlockers("PACKAGE", led.versions[1].components)).toEqual([]);
    const cup = seed.find((p) => p.key === "grower-cup-drinker")!;
    expect(cup.versions).toHaveLength(1);
    expect(cup.versions[0].components.map((c) => c.sku)).toEqual(["QCA00003", "NQ1380", "NQ2784", "NQ2886", "NQ1386", "NYNUT", "NQ1017"]);
    expect(publishBlockers("PACKAGE", cup.versions[0].components)).toEqual([]);
  });
  it("an unchanged item has ONE version shared by both revisions; the manure plug exists only from 2026-11", () => {
    const tank = seed.find((p) => p.key === "grower-bulk-tank")!;
    expect(tank.versions).toHaveLength(1);
    expect(tank.versions[0].revisions).toEqual(["grower-2026-10", "grower-2026-11"]);
    expect(seed.find((p) => p.key === "grower-manure-plug")!.versions[0].revisions).toEqual(["grower-2026-11"]);
  });
  it("unconfirmed components stay unpublishable drafts (no gap is filled)", () => {
    const aug = seed.find((p) => p.key === "grower-flex-auger");
    expect(aug && publishBlockers(aug.kind, aug.versions[0].components).length).toBeGreaterThan(0);
  });
});

describe("rule schema safety", () => {
  const one = () => structuredClone(GROWER_RULES_DATA[0]) as Record<string, unknown>;
  it("rejects unknown expression kinds, code-like strings and unknown fields", () => {
    expect(ruleDefSchema.safeParse({ ...one(), suggested: { kind: "eval", code: "process.exit()" } }).success).toBe(false);
    expect(ruleDefSchema.safeParse({ ...one(), suggested: { kind: "input", field: "constructor" } }).success).toBe(false);
    expect(ruleDefSchema.safeParse({ ...one(), script: "x" }).success).toBe(false);
    expect(ruleDefSchema.safeParse({ ...one(), suggested: { kind: "ceil_ratio", of: { kind: "fixed", qty: 1 }, divisor: 0 } }).success).toBe(false);
    expect(ruleDefSchema.safeParse({ ...one(), suggested: { kind: "fixed", qty: -1 } }).success).toBe(false);
  });
  it("bounds expression nesting", () => {
    let e: unknown = { kind: "fixed", qty: 1 };
    for (let i = 0; i < 12; i++) e = { kind: "per_unit", factor: 2, of: e };
    expect(ruleDefSchema.safeParse({ ...one(), suggested: e }).success).toBe(false);
  });
  it("a rule cannot claim verified without an expression, and duplicate ids/items are refused", () => {
    expect(ruleDefSchema.safeParse({ ...one(), classification: "verified", treatment: "auto_calculated" }).success).toBe(false);
    expect(() => parseRuleSet([GROWER_RULES_DATA[0], GROWER_RULES_DATA[0]])).toThrow(/duplicate/);
    expect(() => parseRuleSet([])).toThrow();
  });
});

describe("canonical hashing", () => {
  it("is stable under key order and distinguishes content", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(canonicalJson({ a: [2, { c: 2, d: 1 }], b: 1 }));
    expect(contentHash({ a: 1 })).not.toBe(contentHash({ a: 2 }));
    expect(() => canonicalJson({ a: Number.NaN })).toThrow();
  });
});
