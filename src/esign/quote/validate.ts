import { parseSaleQuoteContract, type Cin7SaleQuoteContract } from "./contract";
import { normalizeQuote, type QuoteSnapshot } from "./normalize";

/**
 * Fresh-quote validation run before sending, at signing-page load and before acceptance
 * (decisions 6 and 8). Pure: no I/O, no provider imports.
 *
 * Every check returns PASS, FAIL or UNVERIFIED. ANY non-PASS check blocks. There is no override
 * parameter, flag or "acknowledge" path anywhere in this module, by design (design record §5.1).
 */
export type CheckStatus = "PASS" | "FAIL" | "UNVERIFIED";

export interface Check {
  name: string;
  status: CheckStatus;
  /** Short reason code. Never carries a price, customer name or address. */
  reason?: string;
}

export interface QuoteValidationReport {
  verdict: "PASS" | "BLOCKED";
  checks: Check[];
  /** Present whenever the contract parsed, even if other checks failed (for audit). */
  snapshot: QuoteSnapshot | null;
}

/** Explicit rounding tolerance for a single computed amount (line or charge total, grand total). */
export const AMOUNT_TOLERANCE = 0.01;
/**
 * Tolerance for a SUM of rounded components: each component may carry up to half a cent of
 * rounding, so the tolerance grows by 0.005 per component, never below AMOUNT_TOLERANCE.
 */
export function sumTolerance(components: number): number {
  return Math.max(AMOUNT_TOLERANCE, 0.005 * components);
}

/**
 * Sale-level statuses in which the quote is still only a quote. ESTIMATING is the status Cin7
 * gives a freshly created quote (confirmed live, src/cin7/sale-quote-write.ts). ESTIMATED is
 * Cin7's documented quote-authorised sale status; it is NOT yet observed in this repository and
 * is to be confirmed by the live contract check (scripts/esign-cin7-contract-check.ts).
 */
export const QUOTE_STAGE_SALE_STATUSES: ReadonlySet<string> = new Set(["ESTIMATING", "ESTIMATED"]);

/**
 * Sale-level statuses that mean the quote has moved on (ordered, fulfilled, invoiced, credited,
 * voided or closed). ORDERED, BACKORDERED, PACKED and INVOICED are observed in this repository
 * (docs/projects-poc/P0-cin7-architecture.md); CREDITED is from the e-sign Phase 0 scan; the rest
 * are Cin7's documented progression. Any status in neither set is UNVERIFIED, which also blocks.
 */
export const POST_QUOTE_SALE_STATUSES: ReadonlySet<string> = new Set([
  "ORDERING",
  "ORDERED",
  "BACKORDERED",
  "PICKING",
  "PARTIALLY PICKED",
  "PICKED",
  "PACKING",
  "PARTIALLY PACKED",
  "PACKED",
  "SHIPPING",
  "PARTIALLY SHIPPED",
  "SHIPPED",
  "INVOICED",
  "PARTIALLY INVOICED",
  "CREDITED",
  "PARTIALLY CREDITED",
  "INVOICED / CREDITED",
  "COMPLETED",
  "VOIDED",
  "CLOSED",
]);

const round2 = (n: number) => Math.round(n * 100) / 100;
const within = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol + 1e-9;
/** Cin7's line identity: Total = Quantity x Price x (1 - Discount/100), rounded to cents. */
export const expectedLineTotal = (q: number, price: number, discountPct: number) => round2(q * price * (1 - discountPct / 100));

const pass = (name: string): Check => ({ name, status: "PASS" });
const fail = (name: string, reason: string): Check => ({ name, status: "FAIL", reason });
const unverified = (name: string, reason: string): Check => ({ name, status: "UNVERIFIED", reason });

function statusChecks(sale: Cin7SaleQuoteContract): Check[] {
  const out: Check[] = [];
  out.push(sale.Quote.Status === "AUTHORISED" ? pass("quote_status_authorised") : fail("quote_status_authorised", "quote_not_authorised"));
  const ss = sale.Status.trim().toUpperCase();
  if (QUOTE_STAGE_SALE_STATUSES.has(ss)) out.push(pass("sale_status_quote_stage"));
  else if (POST_QUOTE_SALE_STATUSES.has(ss)) out.push(fail("sale_status_quote_stage", "sale_progressed_beyond_quote"));
  else out.push(unverified("sale_status_quote_stage", "unrecognised_sale_status"));
  return out;
}

function scopeChecks(sale: Cin7SaleQuoteContract): Check[] {
  const out: Check[] = [];
  // Phase 0 saw only tax-Exclusive, ZAR quotes. Anything else is REFUSED until verified: the
  // refusal is a send block, not a guess at how Cin7 computes inclusive or converted totals.
  if (sale.TaxCalculation === "Exclusive") out.push(pass("tax_exclusive"));
  else out.push(unverified("tax_exclusive", sale.TaxCalculation === "Inclusive" ? "tax_inclusive_unverified" : "tax_calculation_unknown"));
  if (sale.CustomerCurrency === "ZAR") out.push(pass("currency_zar"));
  else out.push(unverified("currency_zar", sale.CustomerCurrency ? "currency_not_zar_unverified" : "currency_missing"));
  if (sale.CurrencyRate === 1) out.push(pass("currency_rate_one"));
  else out.push(unverified("currency_rate_one", sale.CurrencyRate === null || sale.CurrencyRate === undefined ? "currency_rate_missing" : "currency_rate_not_one"));
  return out;
}

function arithmeticChecks(sale: Cin7SaleQuoteContract): Check[] {
  const q = sale.Quote;
  const lines = q.Lines;
  const charges = q.AdditionalCharges ?? [];
  const out: Check[] = [];

  out.push(lines.length + charges.length > 0 ? pass("quote_has_content") : fail("quote_has_content", "no_lines_or_charges"));
  out.push(sale.Order?.SaleOrderNumber && sale.Order.SaleOrderNumber.trim() !== "" ? pass("order_number_present") : fail("order_number_present", "missing_order_number"));

  const all = [...lines, ...charges];
  out.push(all.every((x) => x.Discount >= 0 && x.Discount <= 100) ? pass("discount_in_range") : fail("discount_in_range", "discount_outside_0_100"));

  const lineOk = lines.every((l) => within(l.Total, expectedLineTotal(l.Quantity, l.Price, l.Discount), AMOUNT_TOLERANCE));
  out.push(lineOk ? pass("line_totals") : fail("line_totals", "line_total_mismatch"));
  const chargeOk = charges.every((c) => within(c.Total, expectedLineTotal(c.Quantity, c.Price, c.Discount), AMOUNT_TOLERANCE));
  out.push(chargeOk ? pass("charge_totals") : fail("charge_totals", "charge_total_mismatch"));

  const taxSum = all.reduce((acc, x) => acc + x.Tax, 0);
  out.push(within(taxSum, q.Tax, sumTolerance(all.length)) ? pass("tax_sum") : fail("tax_sum", "tax_sum_mismatch"));
  const netSum = all.reduce((acc, x) => acc + x.Total, 0);
  out.push(within(netSum, q.TotalBeforeTax, sumTolerance(all.length)) ? pass("total_before_tax_sum") : fail("total_before_tax_sum", "total_before_tax_mismatch"));
  out.push(within(q.TotalBeforeTax + q.Tax, q.Total, AMOUNT_TOLERANCE) ? pass("grand_total") : fail("grand_total", "total_mismatch"));
  return out;
}

/**
 * Validates an untrusted `GET /sale` body: contract shape, status policy (quote AND sale), scope
 * (tax-Exclusive, ZAR, rate 1) and arithmetic identities. The verdict is PASS only if every
 * check is PASS.
 */
export function validateQuote(raw: unknown): QuoteValidationReport {
  const parsed = parseSaleQuoteContract(raw);
  if (!parsed.ok) {
    return { verdict: "BLOCKED", checks: [fail("contract_shape", "contract_mismatch")], snapshot: null };
  }
  const sale = parsed.sale;
  const checks: Check[] = [pass("contract_shape"), ...statusChecks(sale), ...scopeChecks(sale), ...arithmeticChecks(sale)];
  return { verdict: checks.every((c) => c.status === "PASS") ? "PASS" : "BLOCKED", checks, snapshot: normalizeQuote(sale) };
}
