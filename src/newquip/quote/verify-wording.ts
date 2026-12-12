/**
 * How many supplier costs a Manager still has to verify, and the one sentence that says so. Pure.
 * A cost counts toward approval only when a CURRENT quotation line uses its SKU; the pricing record can also hold older entries
 * that no line uses. A reviewer may verify those too, but they are optional and never gate approval, so they are named separately
 * and never added to the required count (the Estimator's own screen counts the same required costs).
 */
export function managerVerifyCounts(canReview: boolean, verifiableSkus: readonly string[], rows: ReadonlyArray<{ sku: string; usedBy: readonly string[] }>): { required: number; optional: number } {
  if (!canReview) return { required: 0, optional: 0 };
  const used = new Set(rows.filter((r) => r.usedBy.length > 0).map((r) => r.sku));
  const required = verifiableSkus.filter((s) => used.has(s)).length;
  return { required, optional: verifiableSkus.length - required };
}

export function managerVerifyText(c: { required: number; optional: number }): string | null {
  if (c.required === 0) return null;
  const extra = c.optional > 0 ? ` ${c.optional} older ${c.optional === 1 ? "entry is" : "entries are"} on the record but no current line uses ${c.optional === 1 ? "it" : "them"}; verifying ${c.optional === 1 ? "it is" : "them is"} optional and does not affect approval.` : "";
  return `Verify ${c.required} supplier cost${c.required === 1 ? "" : "s"} below. Someone else entered them, so you can check them independently.${extra}`;
}
