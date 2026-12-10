import { calculateGrowerHouseWith } from "@/newquip/grower/calculate";
import type { GrowerCalculationResult, GrowerConfigurationInput } from "@/newquip/grower/types";
import type { PinnedTemplate } from "@/newquip/grower/draft";
import { contentHash } from "./canonical";
import { ruleDefsToGrowerRules } from "./evaluator";
import { parseRuleSet } from "./rule-schema";

// The pinned-template path. SERVER-SIDE setting, DISABLED BY DEFAULT and FAIL CLOSED: only the exact string "true" enables it; anything else (unset, "1", "TRUE", " true") is off.
// Off = createQuote behaves byte-for-byte as it always has. A quotation that was ever pinned keeps being calculated from its frozen rule set whatever the setting says later.
export const PINNED_TEMPLATE_ENV = "NEWQUIP_PINNED_TEMPLATE_ENABLED";
export const pinnedTemplateEnabled = (env: Record<string, string | undefined>): boolean => env[PINNED_TEMPLATE_ENV] === "true";

/** Verifies the frozen rule set against its recorded hash and parses it. Throws (the caller fails closed) on any mismatch. */
export function verifiedPinnedRules(pin: PinnedTemplate) {
  if (!pin || !Array.isArray(pin.rules) || typeof pin.ruleSetContentHash !== "string") throw new Error("malformed pin");
  if (contentHash(pin.rules) !== pin.ruleSetContentHash) throw new Error("the pinned rule set no longer matches its recorded hash");
  return ruleDefsToGrowerRules(parseRuleSet(pin.rules));
}

/** The calculation of a pinned quotation: the proven Grower loop over the frozen rule set. A tampered or unreadable pin yields NO calculation (invalid, nothing priced), never a fallback to the built-in rules. */
export function calculatePinned(pin: PinnedTemplate, input: GrowerConfigurationInput): GrowerCalculationResult {
  try {
    return calculateGrowerHouseWith(verifiedPinnedRules(pin), input);
  } catch {
    return { valid: false, issues: [{ field: "template", code: "not_finite", message: "This quotation's pinned template could not be verified, so nothing has been calculated. Contact support." }], derived: { floorAreaM2: null, rooms: null }, lines: [] };
  }
}
