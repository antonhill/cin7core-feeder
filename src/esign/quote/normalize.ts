import type { Cin7SaleQuoteContract } from "./contract";

/**
 * The normalised quote snapshot frozen at send (decision 7). Built from an EXPLICIT allow-list:
 * every field below is copied by name, so a field Cin7 adds later, or one the contract happens to
 * carry, never reaches the snapshot, the hash, the PDF matcher or the signing provider (T17).
 * In particular `AverageCost`, `COGSAmount` and every other internal cost field are never copied.
 *
 * Exception, by reviewer request: the billing/shipping addresses and the quote's prepayments have
 * UNVERIFIED sub-shapes. They are kept as flat objects of their primitive fields only (strings
 * NFC-normalised and trimmed; nested objects dropped), so that any change to them changes the
 * commercial hash. The live contract check must confirm their real shape.
 *
 * Pure: no I/O, no provider imports.
 */
export type FlatValue = string | number | boolean | null;
export type FlatRecord = Record<string, FlatValue>;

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
  terms: string | null;
  taxRule: string | null;
  taxCalculation: string | null;
  currency: string | null;
  currencyRate: number | null;
  billingAddress: FlatRecord | string | null;
  shippingAddress: FlatRecord | string | null;
  memo: string | null;
  lines: QuoteSnapshotLine[];
  additionalCharges: QuoteSnapshotCharge[];
  prepayments: FlatRecord[];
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

/** Primitive fields only; strings NFC-normalised and trimmed; non-finite numbers and nested values dropped. */
export function flatRecord(o: Record<string, unknown>): FlatRecord {
  const out: FlatRecord = {};
  for (const [k, v] of Object.entries(o)) {
    if (typeof v === "string") out[k] = v.normalize("NFC").trim();
    else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "boolean" || v === null) out[k] = v;
  }
  return out;
}

function address(a: Record<string, unknown> | string | null | undefined): FlatRecord | string | null {
  if (a === undefined || a === null) return null;
  return typeof a === "string" ? a.normalize("NFC").trim() : flatRecord(a);
}

export function normalizeQuote(sale: Cin7SaleQuoteContract): QuoteSnapshot {
  return {
    schemaVersion: 1,
    saleId: sale.ID,
    orderNumber: s(sale.Order?.SaleOrderNumber),
    customer: sale.Customer,
    customerId: s(sale.CustomerID),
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
    prepayments: (sale.Quote.Prepayments ?? []).map(flatRecord),
    totalBeforeTax: sale.Quote.TotalBeforeTax,
    tax: sale.Quote.Tax,
    total: sale.Quote.Total,
    quoteStatus: sale.Quote.Status,
    saleStatus: sale.Status,
    lastModifiedOn: s(sale.LastModifiedOn),
  };
}
