// The exact Production write a Manager confirms for a Toolbox quotation: ONE canonical projection used both when the Manager confirms and when the quotation is submitted, so the two
// hash identically and any change between them (a line edited, a price moved, another customer) makes the confirmation unusable. Pure.
export const TOOLBOX_QUOTE_SUBMIT_ACTION = "toolbox.quote.submit";

export interface QuoteLineRow { line_number: unknown; line_type: unknown; cin7_product_id?: unknown; product_sku?: unknown; quantity: unknown; unit_price: unknown; discount_pct: unknown; tax_rate_pct: unknown }
const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));
const str = (v: unknown): string | null => (v == null ? null : String(v));

export function toolboxQuoteSubmitPayload(q: { quoteId: string; instanceId: string; customer: string | null; location: string | null }, lines: readonly QuoteLineRow[]) {
  return {
    quoteId: q.quoteId, instanceId: q.instanceId, customer: q.customer, location: q.location,
    lines: [...lines].sort((a, b) => num(a.line_number) - num(b.line_number)).map((l) => ({
      n: num(l.line_number), type: str(l.line_type), productId: str(l.cin7_product_id), sku: str(l.product_sku), qty: num(l.quantity), price: num(l.unit_price), discountPct: num(l.discount_pct), taxPct: num(l.tax_rate_pct),
    })),
  };
}

/** What the Manager sees before confirming: counts and the money, derived from the same payload. */
export function summariseToolboxQuotePayload(p: ReturnType<typeof toolboxQuoteSubmitPayload>): { customer: string | null; location: string | null; lineCount: number; totalExTax: number } {
  const totalExTax = p.lines.reduce((n, l) => n + l.qty * l.price * (1 - l.discountPct / 100), 0);
  return { customer: p.customer, location: p.location, lineCount: p.lines.length, totalExTax: Math.round(totalExTax * 100) / 100 };
}
