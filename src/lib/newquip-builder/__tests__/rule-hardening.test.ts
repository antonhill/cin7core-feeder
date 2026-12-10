import { describe, expect, it } from "vitest";
import { calculateGrowerHouseWith, calculateGrowerHouse } from "@/newquip/grower/calculate";
import { GROWER_RULES, type GrowerRuleDef } from "@/newquip/grower/rules";
import { TOPIGS_GROWER_INPUT } from "@/newquip/grower/fixture";
import type { GrowerConfigurationInput } from "@/newquip/grower/types";
import { evalExpr, ruleDefsToGrowerRules } from "../evaluator";
import { GROWER_RULES_DATA } from "../grower-rules-data";
import { parseRuleSet, ruleDefSchema, type RuleDef } from "../rule-schema";

const cfg = (): GrowerConfigurationInput => structuredClone(TOPIGS_GROWER_INPUT);

// F2: the Grower constants contain no VERIFIED quantity rule, so parity so far never ran the verified path. Promote one rule to "verified" in BOTH representations and compare.
describe("verified-rule parity (synthetic promotion of the lighting rule)", () => {
  const promotedCode: GrowerRuleDef[] = GROWER_RULES.map((r) => r.itemKey === "led_light"
    ? { ...r, defaultCompute: undefined, classification: "verified" as const, treatment: "auto_calculated" as const, mode: "automatic" as const, verifiedCompute: (i) => Math.ceil(Math.round((i.lengthM * i.widthM + Number.EPSILON) * 100) / 100 / 25) } : r);
  const promotedData: RuleDef[] = GROWER_RULES_DATA.map((r) => r.itemKey === "led_light"
    ? { ...r, classification: "verified" as const, treatment: "auto_calculated" as const, mode: "automatic" as const, verified: r.default, default: undefined } : r);
  it("the promoted data rule parses and computes exactly what the promoted code rule computes", () => {
    const dataRules = ruleDefsToGrowerRules(parseRuleSet(promotedData));
    for (const [l, w] of [[49.5, 14.43], [10, 10], [25, 1], [0.5, 0.5], [12.5, 8.2], [30, 20.01]]) {
      const i = cfg(); i.lengthM = l; i.widthM = w;
      for (const extra of [{}, { quantityOverrides: { led_light: 99 } }, { exclusions: { led_light: "customer" } }] as Partial<GrowerConfigurationInput>[]) {
        const c = { ...structuredClone(i), ...extra };
        expect(JSON.stringify(calculateGrowerHouseWith(dataRules, structuredClone(c)))).toBe(JSON.stringify(calculateGrowerHouseWith(promotedCode, structuredClone(c))));
      }
    }
    const led = calculateGrowerHouseWith(dataRules, cfg()).lines.find((x) => x.itemKey === "led_light")!;
    expect(led.basis).toBe("system_calculated");
  });
  it("a verified expression that cannot be evaluated gives NO quantity (falls through), never a hidden null", () => {
    const rules = parseRuleSet(GROWER_RULES_DATA.map((r) => r.itemKey === "led_light"
      ? { ...r, classification: "verified", treatment: "auto_calculated", mode: "automatic", verified: { kind: "ratio", of: { kind: "input", field: "coolingSystemLengthM" }, divisor: 2 }, default: undefined } : r));
    const i = cfg(); i.coolingSystemLengthM = null;
    const led = calculateGrowerHouseWith(ruleDefsToGrowerRules(rules), i).lines.find((x) => x.itemKey === "led_light")!;
    expect(led.basis).toBe("awaiting_validation"); expect(led.quantityPerRoom).toBeNull();
  });
  it("PINNED BEHAVIOUR: a verified data rule with an absent input falls through the normal order - estimator entry, then default, then typed input - before 'awaiting'", () => {
    const mk = (extra: Record<string, unknown>) => ruleDefsToGrowerRules(parseRuleSet(GROWER_RULES_DATA.map((r) => r.itemKey === "led_light"
      ? { ...r, classification: "verified", treatment: "auto_calculated", mode: "automatic", estimatorEntry: true, verified: { kind: "input", field: "coolingSystemLengthM" }, ...extra } : r)));
    const i = cfg(); i.coolingSystemLengthM = null;
    const lineOf = (rules: ReturnType<typeof mk>, c: GrowerConfigurationInput) => calculateGrowerHouseWith(rules, c).lines.find((x) => x.itemKey === "led_light")!;
    expect(lineOf(mk({ default: undefined }), i).basis).toBe("awaiting_validation");                                   // nothing else supplies it
    expect(lineOf(mk({}), i).basis).toBe("system_default");                                                            // the confirmed default (ceil(area/25)) applies
    const withEstimator = { ...structuredClone(i), estimatorQuantities: { led_light: 7 } };
    expect(lineOf(mk({ default: undefined }), withEstimator)).toMatchObject({ basis: "estimator_input", quantityPerRoom: 7 }); // the estimator's entry applies
    const ok = { ...structuredClone(i), coolingSystemLengthM: 12 };
    expect(lineOf(mk({}), ok)).toMatchObject({ basis: "system_calculated", quantityPerRoom: 12 });                      // once the input exists the verified rule wins
  });
  it("the built-in behaviour is unchanged", () => { expect(calculateGrowerHouse(cfg()).lines.length).toBe(GROWER_RULES.length); });
});

// F5: divisor floor and finite results
describe("rule hardening", () => {
  const base = () => structuredClone(GROWER_RULES_DATA.find((r) => r.itemKey === "led_light")!) as Record<string, unknown>;
  it("a tiny or zero divisor is refused", () => {
    for (const divisor of [0, 1e-9, 0.00001, -1]) {
      expect(ruleDefSchema.safeParse({ ...base(), default: { kind: "ceil_ratio", of: { kind: "fixed", qty: 1 }, divisor } }).success).toBe(false);
      expect(ruleDefSchema.safeParse({ ...base(), suggested: { kind: "ratio", of: { kind: "fixed", qty: 1 }, divisor } }).success).toBe(false);
    }
    expect(ruleDefSchema.safeParse({ ...base(), default: { kind: "ceil_ratio", of: { kind: "fixed", qty: 1 }, divisor: 0.0001 } }).success).toBe(true);
  });
  it("a non-finite result is 'cannot be evaluated', not a quantity", () => {
    const i = cfg();
    expect(evalExpr({ kind: "per_unit", factor: 1_000_000, of: { kind: "per_unit", factor: 1_000_000, of: { kind: "fixed", qty: Number.MAX_VALUE } } }, i)).toBeNull();
    expect(evalExpr({ kind: "ratio", of: { kind: "fixed", qty: Number.MAX_VALUE }, divisor: 0.0001 }, i)).toBeNull();
    expect(evalExpr({ kind: "ceil_ratio", of: { kind: "fixed", qty: 10 }, divisor: 4 }, i)).toBe(3);
  });
  it("an oversized factor is refused", () => {
    expect(ruleDefSchema.safeParse({ ...base(), suggested: { kind: "per_unit", factor: 1e12, of: { kind: "fixed", qty: 1 } } }).success).toBe(false);
  });
});
