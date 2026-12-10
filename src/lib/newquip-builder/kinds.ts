import { parseComponents, publishBlockers, type ProductComponent, type ProductKind } from "./product-schema";
import { parseRuleSet, type RuleDef } from "./rule-schema";
import type { VersionKindSpec } from "./version-store";

export const PRODUCT_SPEC: VersionKindSpec<ProductComponent[]> = {
  entity: "product", parentTable: "newquip_products", versionTable: "newquip_product_versions", fk: "product_id", contentCol: "components",
  parse: parseComponents,
  blockers: (parent, content) => publishBlockers(parent.kind as ProductKind, content),
};

export const RULE_SET_SPEC: VersionKindSpec<RuleDef[]> = {
  entity: "rule_set", parentTable: "newquip_rule_sets", versionTable: "newquip_rule_versions", fk: "rule_set_id", contentCol: "rules",
  parse: parseRuleSet,
  // A rule set that is not internally consistent cannot be published; deeper checks (golden/test cases) run in the test panel before a Manager publishes.
  blockers: (_parent, rules) => rules.flatMap((r) => (r.classification === "verified" && !r.verified && !r.default && !r.typedInput ? [`${r.id}: marked verified but has no quantity expression`] : [])),
};
