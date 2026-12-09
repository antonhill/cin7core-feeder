import type { GrowerRuleDef } from "@/newquip/grower/rules";
import type { GrowerConfigurationInput, GrowerItemKey, Hypothesis, OptionalItemKey } from "@/newquip/grower/types";
import type { HypothesisSpec, QuantityExpr, RuleDef, TypedInput } from "./rule-schema";

// THE generic evaluator: interprets rules-as-data. Pure and deterministic (no I/O, no clock, no randomness, no code evaluation). It reproduces the Grower rule contract exactly:
// a RuleDef is turned into the same GrowerRuleDef shape calculate.ts has always consumed, so the existing, proven evaluation loop runs unchanged over data.

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
type Cfg = GrowerConfigurationInput;

const numeric = (input: Cfg, field: string): number | null => {
  const v = (input as unknown as Record<string, unknown>)[field];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};

/** Evaluates a quantity expression against the configuration. null = "cannot be evaluated yet" (an input is absent): never a guessed number. */
export function evalExpr(q: QuantityExpr, input: Cfg): number | null {
  const v = evalRaw(q, input);
  return v != null && Number.isFinite(v) ? v : null; // a non-finite result is "cannot be evaluated", never a quantity
}

function evalRaw(q: QuantityExpr, input: Cfg): number | null {
  switch (q.kind) {
    case "fixed": return q.qty;
    case "input": return numeric(input, q.field);
    case "area": {
      const a = numeric(input, q.fields[0]); const b = numeric(input, q.fields[1]);
      return a == null || b == null ? null : round2(a * b);
    }
    case "per_unit": { const v = evalExpr(q.of, input); return v == null ? null : v * q.factor; }
    case "ceil_ratio": { const v = evalExpr(q.of, input); return v == null ? null : Math.ceil(v / q.divisor); }
    case "ratio": { const v = evalExpr(q.of, input); if (v == null) return null; const r = v / q.divisor; return q.round2 ? round2(r) : r; }
    case "quantity_of": {
      for (const src of q.from) {
        const v = (src === "estimator" ? input.estimatorQuantities : input.quantityOverrides)?.[q.item as GrowerItemKey];
        if (v !== undefined && v !== null) return v;
      }
      return null;
    }
  }
}

function hypothesisOf(spec: HypothesisSpec, i: Cfg): Hypothesis {
  if (spec.kind === "capacity_per_unit") {
    const perPen = i.totalPens > 0 ? i.pigsPerRoom / i.totalPens : null;
    return {
      expression: `${spec.basisLabel} ${spec.capacity} pigs per ${spec.unitLabel}; average ${perPen == null ? "—" : round2(perPen)} pigs per pen (${i.pigsPerRoom} pigs ÷ ${i.totalPens} pens)`,
      value: null,
      caveat: spec.caveat,
    };
  }
  const raw = i.pigsPerRoom / spec.divisor;
  return { expression: `${i.pigsPerRoom} pigs ÷ ${spec.divisor} pigs per ${spec.unitLabel} = ${round2(raw)} (unrounded)`, value: round2(raw), caveat: spec.caveat };
}

const isMissing = (r: TypedInput["requirements"][number], i: Cfg): boolean => {
  const v = (i as unknown as Record<string, unknown>)[r.field];
  return r.missingWhen === "falsy" ? !v : v == null;
};
const isValid = (r: TypedInput["requirements"][number], i: Cfg): boolean => {
  const v = (i as unknown as Record<string, unknown>)[r.field];
  return r.validWhen === "truthy" ? !!v : typeof v === "number" && v >= 0;
};

/** One data rule -> the rule shape the calculation loop consumes. The functions only call the generic evaluator; the rule body stays data. */
export function ruleDefToGrowerRule(r: RuleDef): GrowerRuleDef {
  const def: GrowerRuleDef = {
    id: r.id,
    itemKey: r.itemKey as GrowerItemKey,
    label: r.label,
    sourceInputs: r.sourceInputs as GrowerRuleDef["sourceInputs"],
    classification: r.classification,
    mode: r.mode,
    treatment: r.treatment,
    overrideAllowed: r.overrideAllowed,
    historic: { quantityPerRoom: r.historic.quantityPerRoom, source: r.historic.source },
    evidence: r.evidence,
    confidence: r.confidence,
    seanQuestion: r.seanQuestion,
  };
  if (r.optionalKey) def.optionalKey = r.optionalKey as OptionalItemKey;
  if (r.estimatorEntry !== undefined) def.estimatorEntry = r.estimatorEntry;
  if (r.unit) def.unit = r.unit;
  if (r.suggested) { const q = r.suggested; def.suggested = (i) => evalExpr(q, i); }
  if (r.verified) { const q = r.verified; def.verifiedCompute = (i) => evalExpr(q, i); }
  if (r.default) { const q = r.default; def.defaultCompute = (i) => evalExpr(q, i); }
  if (r.typedInput) {
    const t = r.typedInput;
    def.estimatorInput = (i) => (t.requirements.every((q) => isValid(q, i)) ? evalExpr(t.value, i) : null);
    def.inputRequiredMessage = (i) => {
      const missing = t.requirements.filter((q) => isMissing(q, i));
      if (missing.length === 0) return null;
      return missing.length === t.requirements.length ? t.allMissingMessage : missing[0].message;
    };
  }
  if (r.hypothesis) { const h = r.hypothesis; def.hypothesis = (i) => hypothesisOf(h, i); }
  return def;
}

export const ruleDefsToGrowerRules = (rules: readonly RuleDef[]): GrowerRuleDef[] => rules.map(ruleDefToGrowerRule);
