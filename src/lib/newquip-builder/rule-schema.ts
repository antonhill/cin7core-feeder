import { z } from "zod";

// RULES AS DATA. A rule set is an array of RuleDef values that the ONE generic evaluator (evaluator.ts) interprets. There is no code, formula text or script in a rule:
// quantities are built only from the CLOSED set of expression kinds below, so a rule can be validated, versioned, hashed and frozen like any other data.

/** Numeric inputs a quantity expression may read. Closed list: a rule can never read an arbitrary field of the configuration. */
export const NUMERIC_INPUT_FIELDS = [
  "lengthM", "widthM", "rooms", "totalPens", "hospitalPens", "pigsPerRoom", "slattedFloorAreaM2", "penningRunningMetresPerRoom", "coolingSystemLengthM",
] as const;
export type NumericInputField = (typeof NUMERIC_INPUT_FIELDS)[number];
const numericField = z.enum(NUMERIC_INPUT_FIELDS);

/** Items whose estimator-entered / overridden quantity an expression may follow (e.g. one mat per feeder). */
const itemKey = z.string().regex(/^[a-z][a-z0-9_]{1,40}$/);

export type QuantityExpr =
  | { kind: "fixed"; qty: number }
  | { kind: "input"; field: NumericInputField }
  | { kind: "area"; fields: [NumericInputField, NumericInputField] } // rounded to 2 decimals, as the Grower floor area is
  | { kind: "per_unit"; factor: number; of: QuantityExpr }
  | { kind: "ceil_ratio"; of: QuantityExpr; divisor: number }
  | { kind: "ratio"; of: QuantityExpr; divisor: number; round2?: boolean }
  | { kind: "quantity_of"; item: string; from: ("estimator" | "override")[] };

/** A divisor this small could only produce absurd or non-finite quantities. */
export const MIN_DIVISOR = 0.0001;
// Depth-limited recursion keeps validation total (no pathological nesting).
const MAX_DEPTH = 6;
const exprAt = (depth: number): z.ZodType<QuantityExpr> => {
  const inner: z.ZodType<QuantityExpr> = depth <= 0 ? z.never() as unknown as z.ZodType<QuantityExpr> : z.lazy(() => exprAt(depth - 1));
  return z.union([
    z.object({ kind: z.literal("fixed"), qty: z.number().finite().min(0) }).strict(),
    z.object({ kind: z.literal("input"), field: numericField }).strict(),
    z.object({ kind: z.literal("area"), fields: z.tuple([numericField, numericField]) }).strict(),
    z.object({ kind: z.literal("per_unit"), factor: z.number().finite().positive().max(1_000_000), of: inner }).strict(),
    z.object({ kind: z.literal("ceil_ratio"), of: inner, divisor: z.number().finite().min(MIN_DIVISOR) }).strict(),
    z.object({ kind: z.literal("ratio"), of: inner, divisor: z.number().finite().min(MIN_DIVISOR), round2: z.boolean().optional() }).strict(),
    z.object({ kind: z.literal("quantity_of"), item: itemKey, from: z.array(z.enum(["estimator", "override"])).min(1).max(2) }).strict(),
  ]) as z.ZodType<QuantityExpr>;
};
export const quantityExprSchema: z.ZodType<QuantityExpr> = exprAt(MAX_DEPTH);

export const RULE_STATUSES = ["verified", "provisional", "manual", "requires_validation"] as const;
export const RULE_MODES = ["automatic", "default", "manual"] as const;
export const RULE_TREATMENTS = ["auto_calculated", "default_with_override", "suggested_estimator_confirm", "estimator_input", "engineering_review"] as const;

/** An estimator-typed quantity carried on dedicated input fields (e.g. penning running metres), with the plain-language prompt while something is missing. */
export const typedInputSchema = z.object({
  value: quantityExprSchema,
  requirements: z.array(z.object({
    field: z.string().min(1).max(60),
    /** valid when: "truthy" (a non-empty selection) or "non_negative_number". */
    validWhen: z.enum(["truthy", "non_negative_number"]),
    /** the prompt names this field only while it is missing: "falsy" or "nullish". */
    missingWhen: z.enum(["falsy", "nullish"]),
    message: z.string().min(1).max(200),
  }).strict()).min(1).max(4),
  allMissingMessage: z.string().min(1).max(200),
}).strict();
export type TypedInput = z.infer<typeof typedInputSchema>;

/** Display-only relationship text (never priced). Closed kinds. */
export const hypothesisSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("capacity_per_unit"), basisLabel: z.string().min(1).max(60), capacity: z.number().positive(), unitLabel: z.string().min(1).max(40), caveat: z.string().min(1).max(400) }).strict(),
  z.object({ kind: z.literal("ratio_unrounded"), divisor: z.number().positive(), unitLabel: z.string().min(1).max(40), caveat: z.string().min(1).max(400) }).strict(),
]);
export type HypothesisSpec = z.infer<typeof hypothesisSchema>;

export const ruleDefSchema = z.object({
  id: z.string().regex(/^[A-Z0-9][A-Z0-9-]{2,40}$/),
  itemKey,
  label: z.string().min(1).max(200),
  optionalKey: itemKey.optional(),
  sourceInputs: z.array(z.string().min(1).max(60)).max(12),
  classification: z.enum(RULE_STATUSES),
  mode: z.enum(RULE_MODES),
  treatment: z.enum(RULE_TREATMENTS),
  overrideAllowed: z.boolean(),
  estimatorEntry: z.boolean().optional(),
  unit: z.enum(["each", "running_metre"]).optional(),
  suggested: quantityExprSchema.optional(),
  verified: quantityExprSchema.optional(),
  default: quantityExprSchema.optional(),
  typedInput: typedInputSchema.optional(),
  hypothesis: hypothesisSchema.optional(),
  historic: z.object({ quantityPerRoom: z.number().nullable(), source: z.string().max(500) }).strict(),
  evidence: z.string().max(2000),
  confidence: z.enum(["high", "medium", "low", "none"]),
  seanQuestion: z.string().max(500),
}).strict().superRefine((r, ctx) => {
  // A rule may only claim "verified" when it actually carries a verified expression, and an expression-less rule cannot claim an automatic treatment.
  if (r.classification === "verified" && r.treatment === "auto_calculated" && !r.verified) ctx.addIssue({ code: "custom", message: "an auto-calculated verified rule needs a verified expression", path: ["verified"] });
  if (r.verified && r.classification !== "verified") ctx.addIssue({ code: "custom", message: "only a verified rule may carry a verified expression", path: ["classification"] });
});
export type RuleDef = z.infer<typeof ruleDefSchema>;

export const ruleSetSchema = z.array(ruleDefSchema).min(1).max(200).superRefine((rules, ctx) => {
  const ids = new Set<string>(); const items = new Set<string>();
  rules.forEach((r, i) => {
    if (ids.has(r.id)) ctx.addIssue({ code: "custom", message: `duplicate rule id ${r.id}`, path: [i, "id"] });
    if (items.has(r.itemKey)) ctx.addIssue({ code: "custom", message: `duplicate rule for item ${r.itemKey}`, path: [i, "itemKey"] });
    ids.add(r.id); items.add(r.itemKey);
  });
});

export function parseRuleSet(raw: unknown): RuleDef[] {
  const r = ruleSetSchema.safeParse(raw);
  if (!r.success) throw new Error("Invalid rule set: " + r.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data;
}
