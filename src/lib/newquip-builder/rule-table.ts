import { GROWER_RULES, type GrowerRuleDef } from "@/newquip/grower/rules";
import { ruleDefsToGrowerRules } from "./evaluator";
import type { PinnedTemplate } from "@/newquip/grower/draft";

// CLIENT-SAFE (no hashing, no server-only import): the rule table a quotation's screens should describe. A pinned quotation uses ITS frozen rule set; every other quotation the built-in Grower rules.
// Display only: the calculation itself verifies the pin (calculatePinned). An unreadable pin yields an empty table (the calculation is then empty too), never the built-in rules.

export function ruleTableFor(draft: { estimator: { pinnedTemplate?: PinnedTemplate } }): readonly GrowerRuleDef[] {
  const pin = draft.estimator.pinnedTemplate;
  if (!pin) return GROWER_RULES;
  try { return ruleDefsToGrowerRules(pin.rules); } catch { return []; }
}

/** What a screen assumes about a line whose item has no rule in the table: an Estimator-entered quantity, nothing automatic. */
export const NO_RULE_FALLBACK: Pick<GrowerRuleDef, "treatment" | "estimatorEntry" | "defaultCompute" | "optionalKey" | "label"> = {
  treatment: "estimator_input", estimatorEntry: true, defaultCompute: undefined, optionalKey: undefined, label: "",
};

/** The rule for an item, or the neutral fallback. NEVER throws (a pinned rule set may add or drop items relative to the built-in table). */
export function ruleFor(rules: readonly GrowerRuleDef[], itemKey: string): Pick<GrowerRuleDef, "treatment" | "estimatorEntry" | "defaultCompute" | "optionalKey" | "label"> {
  return rules.find((r) => r.itemKey === itemKey) ?? NO_RULE_FALLBACK;
}
