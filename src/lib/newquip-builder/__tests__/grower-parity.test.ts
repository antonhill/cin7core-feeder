import { describe, expect, it } from "vitest";
import { calculateGrowerHouse, calculateGrowerHouseWith } from "@/newquip/grower/calculate";
import { GROWER_RULES } from "@/newquip/grower/rules";
import { TOPIGS_GROWER_INPUT } from "@/newquip/grower/fixture";
import type { GrowerConfigurationInput, OptionalItemKey } from "@/newquip/grower/types";
import { ruleDefsToGrowerRules } from "../evaluator";
import { GROWER_RULES_DATA } from "../grower-rules-data";
import { parseRuleSet } from "../rule-schema";
import { contentHash } from "../canonical";

// PARITY GATE (design section 4): Grower House expressed as DATA, interpreted by the generic evaluator, must produce results BYTE-IDENTICAL to the original constants.
const dataRules = ruleDefsToGrowerRules(parseRuleSet(GROWER_RULES_DATA));
const base = (): GrowerConfigurationInput => structuredClone(TOPIGS_GROWER_INPUT);
const OPTS: OptionalItemKey[] = ["controller", "silo_weighing", "control_panel", "emergency_windows", "pad_cooling", "cone_fans", "manure_plug"];

function grid(): Array<[string, GrowerConfigurationInput]> {
  const out: Array<[string, GrowerConfigurationInput]> = [["topigs", base()]];
  const add = (n: string, f: (c: GrowerConfigurationInput) => void) => { const c = base(); f(c); out.push([n, c]); };
  for (const [l, w] of [[49.5, 14.43], [10, 10], [12.5, 8.2], [25, 1], [0.5, 0.5], [30, 20.01], [50, 12.5]]) add(`area ${l}x${w}`, (c) => { c.lengthM = l; c.widthM = w; });
  for (const p of [1, 14, 15, 16, 29, 30, 45, 46, 600, 601, 1000]) add(`pigs ${p}`, (c) => { c.pigsPerRoom = p; });
  for (const [t, h] of [[20, 2], [1, 0], [10, 10], [10, 11], [0, 0]]) add(`pens ${t}/${h}`, (c) => { c.totalPens = t; c.hospitalPens = h; });
  for (const o of OPTS) add(`optional ${o}`, (c) => { c.optionalEquipment[o] = true; });
  add("all optional", (c) => { for (const o of OPTS) c.optionalEquipment[o] = true; });
  add("all optional + estimator", (c) => { for (const o of OPTS) { c.optionalEquipment[o] = true; c.estimatorQuantities = { ...(c.estimatorQuantities ?? {}), [o]: 3 }; } });
  add("estimator quantities", (c) => { c.estimatorQuantities = { bulk_tank: 1, flex_auger: 1, feeder: 14, cup_drinker: 40, concrete_slat: 700, pvc_door: 4 }; });
  add("estimator feeder only (mat default follows)", (c) => { c.estimatorQuantities = { feeder: 18 }; });
  add("override feeder only (mat default follows)", (c) => { c.quantityOverrides = { feeder: 12 }; c.quantityOverrideReasons = { feeder: "customer" }; });
  add("estimator and override feeder", (c) => { c.estimatorQuantities = { feeder: 18 }; c.quantityOverrides = { feeder: 12 }; });
  add("light override up", (c) => { c.quantityOverrides = { led_light: 38 }; c.quantityOverrideReasons = { led_light: "more light" }; });
  add("override without reason", (c) => { c.quantityOverrides = { led_light: 38, cup_drinker: 0 }; });
  add("override zero", (c) => { c.quantityOverrides = { led_light: 0 }; });
  add("exclusions", (c) => { c.exclusions = { led_light: "customer supplies", feeder: "  " }; });
  for (const [size, m] of [[null, null], ["SMALL", null], [null, 100], ["MEDIUM", 100], ["LARGE", 0], ["LARGE", 244.87], ["SMALL", -1], ["MEDIUM", undefined]] as const)
    add(`penning ${size}/${m}`, (c) => { c.penningPigSize = size as never; c.penningRunningMetresPerRoom = m as never; });
  add("penning + estimator", (c) => { c.penningPigSize = "MEDIUM"; c.penningRunningMetresPerRoom = 100; c.estimatorQuantities = { penning_package: 5 }; });
  add("penning override", (c) => { c.quantityOverrides = { penning_package: 7 }; });
  add("slat area", (c) => { c.slattedFloorAreaM2 = 500; });
  add("cooling length", (c) => { c.coolingSystemLengthM = 18; });
  add("bad cooling length", (c) => { c.coolingSystemLengthM = 1; });
  add("window feeder", (c) => { c.feederVariant = "WINDOW"; });
  add("door size", (c) => { c.doorSize = "2.1x1.2" as never; c.estimatorQuantities = { pvc_door: 4 }; });
  add("rooms 1", (c) => { c.rooms = 1; });
  add("rooms 7", (c) => { c.rooms = 7; });
  add("unsupported feeder", (c) => { c.selectedFeederType = "CAWI" as never; });
  add("unsupported lighting", (c) => { c.selectedLightingType = "OTHER" as never; });
  add("unsupported drinker+flooring", (c) => { c.selectedDrinkerType = "PIGBITE" as never; c.selectedFlooringType = "PLASTIC_SOW_SLAT" as never; });
  add("invalid length", (c) => { c.lengthM = 0; });
  add("NaN pigs", (c) => { c.pigsPerRoom = Number.NaN; });
  add("negative override", (c) => { c.quantityOverrides = { led_light: -1 }; });
  add("negative estimator", (c) => { c.estimatorQuantities = { feeder: -2 }; });
  add("bad pig size", (c) => { c.penningPigSize = "HUGE" as never; });
  return out;
}

describe("Grower House as data: parity with the proven constants", () => {
  it("the seed data is a valid rule set with one rule per original rule, in the same order", () => {
    const parsed = parseRuleSet(GROWER_RULES_DATA);
    expect(parsed.map((r) => r.id)).toEqual(GROWER_RULES.map((r) => r.id));
    expect(parsed.map((r) => r.itemKey)).toEqual(GROWER_RULES.map((r) => r.itemKey));
  });

  it("every static field of every rule is identical to the original", () => {
    const pick = (r: (typeof GROWER_RULES)[number]) => ({
      id: r.id, itemKey: r.itemKey, label: r.label, optionalKey: r.optionalKey, sourceInputs: r.sourceInputs, classification: r.classification, mode: r.mode, treatment: r.treatment,
      overrideAllowed: r.overrideAllowed, estimatorEntry: r.estimatorEntry, unit: r.unit, historic: r.historic, evidence: r.evidence, confidence: r.confidence, seanQuestion: r.seanQuestion,
      has: [!!r.suggested, !!r.verifiedCompute, !!r.defaultCompute, !!r.estimatorInput, !!r.inputRequiredMessage, !!r.hypothesis],
    });
    expect(JSON.stringify(dataRules.map(pick))).toBe(JSON.stringify(GROWER_RULES.map(pick)));
  });

  const cases = grid();
  it(`calculation results are byte-identical over ${cases.length} input scenarios`, () => {
    for (const [name, input] of cases) {
      const a = JSON.stringify(calculateGrowerHouse(structuredClone(input)));
      const b = JSON.stringify(calculateGrowerHouseWith(dataRules, structuredClone(input)));
      if (a !== b) throw new Error(`parity break: ${name}`);
    }
  });

  it("the grid actually exercises every basis and the hypotheses/suggestions", () => {
    const bases = new Set<string>(); let hyp = 0; let sug = 0; let req = 0; let def = 0;
    for (const [, input] of cases) {
      for (const l of calculateGrowerHouseWith(dataRules, input).lines) { bases.add(l.basis); if (l.hypothesis) hyp++; if (l.suggestedQuantityPerRoom != null) sug++; if (l.inputRequired) req++; if (l.defaultQuantityPerRoom != null) def++; }
    }
    expect([...bases].sort()).toEqual(["awaiting_validation", "estimator_input", "manual_override", "not_selected", "system_default"]);
    expect(hyp).toBeGreaterThan(20); expect(sug).toBeGreaterThan(20); expect(req).toBeGreaterThan(3); expect(def).toBeGreaterThan(20);
  });

  it("does not mutate its input", () => {
    const i = base(); const snap = JSON.stringify(i);
    calculateGrowerHouseWith(dataRules, i);
    expect(JSON.stringify(i)).toBe(snap);
  });

  it("the rule set hashes deterministically and independent of key order", () => {
    const h = contentHash(GROWER_RULES_DATA);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(contentHash(JSON.parse(JSON.stringify(GROWER_RULES_DATA)))).toBe(h);
    const reordered = GROWER_RULES_DATA.map((r) => Object.fromEntries(Object.entries(r).reverse()));
    expect(contentHash(reordered)).toBe(h);
    const changed = structuredClone(GROWER_RULES_DATA); (changed.find((r) => r.itemKey === "led_light")!.default as { divisor: number }).divisor = 24;
    expect(contentHash(changed)).not.toBe(h);
  });
});
