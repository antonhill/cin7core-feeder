import type { Cin7SaleQuoteContract } from "./contract";

/**
 * The normalised quote snapshot frozen at send (decision 7). Built from an EXPLICIT allow-list:
 * every field below is copied by name, so a field Cin7 adds later, or one the contract happens to
 * carry, never reaches the snapshot, the hash, the PDF matcher or the signing provider (T17).
 * In particular `AverageCost`, `COGSAmount` and every other internal cost field are never copied.
 *
 * Exception, by reviewer request: the billing/shipping addresses have UNVERIFIED sub-shapes. They
 * are kept as canonical trees of their primitive values (strings NFC-normalised and trimmed,
 * nested objects and arrays kept recursively, anything else dropped), so that any change to them
 * changes the commercial hash. Prepayments keep ONLY the allow-listed commercial fields in
 * PREPAYMENT_FIELDS (amount, date, reference, method); a GL account or any other field is never
 * copied. The live contract check must confirm both real shapes.
 *
 * Pure: no I/O, no provider imports.
 */
export type CanonicalValue = string | number | boolean | null | CanonicalValue[] | { [k: string]: CanonicalValue };
export type CanonicalRecord = { [k: string]: CanonicalValue };

/** Prepayment fields that are commercial. Anything else (GL account, IDs, ...) is dropped. Unverified names. */
export const PREPAYMENT_FIELDS = ["Amount", "DatePaid", "Date", "Reference", "Method", "PaymentMethod"] as const;

export interface QuoteSnapshotLine {
  productId: string | null;
  sku: string | null;
  name: string | null;
  comment: string | null;
  quantity: number;
  price: number;
  /** Percent. */
  discount: number;
  tax: number;
  taxRule: string | null;
  total: number;
}

export interface QuoteSnapshotCharge {
  description: string | null;
  comment: string | null;
  quantity: number;
  price: number;
  discount: number;
  tax: number;
  taxRule: string | null;
  total: number;
}

export interface QuoteSnapshot {
  schemaVersion: 1;
  saleId: string;
  /** Order.SaleOrderNumber: the quote's identity (there are no top-level *Number fields). */
  orderNumber: string | null;
  customer: string;
  customerId: string | null;
  customerReference: string | null;
  contact: string | null;
  email: string | null;
  terms: string | null;
  taxRule: string | null;
  taxCalculation: string | null;
  currency: string | null;
  currencyRate: number | null;
  billingAddress: CanonicalRecord | string | null;
  shippingAddress: CanonicalRecord | string | null;
  memo: string | null;
  lines: QuoteSnapshotLine[];
  additionalCharges: QuoteSnapshotCharge[];
  prepayments: CanonicalRecord[];
  totalBeforeTax: number;
  tax: number;
  total: number;
  /** Status fields are recorded for audit; the status POLICY (validate.ts) governs them, not the hash. */
  quoteStatus: string;
  saleStatus: string;
  /** Audit only. Excluded from the commercial hash. */
  lastModifiedOn: string | null;
}

const s = (v: string | null | undefined): string | null => (v === undefined || v === null ? null : v);

/**
 * Canonical tree of primitive values: strings NFC-normalised and trimmed, finite numbers,
 * booleans and null kept; arrays and plain objects recursed (depth-limited); anything else dropped.
 */
export function canonicalTree(v: unknown, depth = 0): CanonicalValue | undefined {
  if (depth > 16) return undefined;
  if (typeof v === "string") return v.normalize("NFC").trim();
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "boolean" || v === null) return v;
  if (Array.isArray(v)) return v.map((x) => canonicalTree(x, depth + 1)).filter((x): x is CanonicalValue => x !== undefined);
  if (typeof v === "object" && v !== null && Object.getPrototypeOf(v) === Object.prototype) {
    const out: CanonicalRecord = {};
    for (const [k, x] of Object.entries(v)) {
      const c = canonicalTree(x, depth + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return undefined;
}

function address(a: Record<string, unknown> | string | null | undefined): CanonicalRecord | string | null {
  if (a === undefined || a === null) return null;
  return typeof a === "string" ? a.normalize("NFC").trim() : (canonicalTree(a) as CanonicalRecord);
}

function prepayment(p: Record<string, unknown>): CanonicalRecord {
  const out: CanonicalRecord = {};
  for (const k of PREPAYMENT_FIELDS) {
    const c = canonicalTree(p[k]);
    if (c !== undefined) out[k] = c;
  }
  return out;
}

export function normalizeQuote(sale: Cin7SaleQuoteContract): QuoteSnapshot {
  return {
    schemaVersion: 1,
    saleId: sale.ID,
    orderNumber: s(sale.Order?.SaleOrderNumber),
    customer: sale.Customer,
    customerId: s(sale.CustomerID),
    customerReference: s(sale.CustomerReference),
    contact: s(sale.Contact),
    email: s(sale.Email),
    terms: s(sale.Terms),
    taxRule: s(sale.TaxRule),
    taxCalculation: s(sale.TaxCalculation),
    currency: s(sale.CustomerCurrency),
    currencyRate: sale.CurrencyRate ?? null,
    billingAddress: address(sale.BillingAddress),
    shippingAddress: address(sale.ShippingAddress),
    memo: s(sale.Quote.Memo),
    lines: sale.Quote.Lines.map((l) => ({
      productId: s(l.ProductID),
      sku: s(l.SKU),
      name: s(l.Name),
      comment: s(l.Comment),
      quantity: l.Quantity,
      price: l.Price,
      discount: l.Discount,
      tax: l.Tax,
      taxRule: s(l.TaxRule),
      total: l.Total,
    })),
    additionalCharges: (sale.Quote.AdditionalCharges ?? []).map((c) => ({
      description: s(c.Description),
      comment: s(c.Comment),
      quantity: c.Quantity,
      price: c.Price,
      discount: c.Discount,
      tax: c.Tax,
      taxRule: s(c.TaxRule),
      total: c.Total,
    })),
    prepayments: (sale.Quote.Prepayments ?? []).map(prepayment),
    totalBeforeTax: sale.Quote.TotalBeforeTax,
    tax: sale.Quote.Tax,
    total: sale.Quote.Total,
    quoteStatus: sale.Quote.Status,
    saleStatus: sale.Status,
    lastModifiedOn: s(sale.LastModifiedOn),
  };
}
