import { z } from "zod";

/**
 * The verified read-only Cin7 sale/quote contract (e-sign design record §3.3), reduced to the
 * fields the e-sign pilot needs. Verified against the Spark Demo instance in Phase 0 (300 sales
 * scanned, 18 read in detail). Pure: no I/O, no provider imports.
 *
 * `z.object` strips every undeclared key, so anything not named here (AverageCost, COGSAmount,
 * Fulfilments, Invoices, addresses, notes, ...) never leaves this parse. The normaliser
 * (normalize.ts) is a second, explicit allow-list on top of this.
 *
 * Numbers must be finite. Missing required fields are a contract FAIL, never a default: a quote
 * whose shape we do not recognise cannot be validated, so it cannot be sent.
 */
const money = z.number().finite();
const text = z.string();
const optText = z.string().nullish();

/**
 * Address and prepayment SUB-SHAPES are not verified in this repository. They are accepted as a
 * flat object (or, for an address, a plain string) and reduced by normalize.ts to their primitive
 * fields, so that any change to them supersedes the quote. Confirm with the live contract check.
 */
const looseRecord = z.record(z.string(), z.unknown());
const address = z.union([looseRecord, z.string()]).nullish();

export const Cin7QuoteLineSchema = z.object({
  ProductID: optText,
  SKU: optText,
  Name: optText,
  Quantity: money,
  Price: money,
  /** Percentage, 0..100 (range enforced by validate.ts, so it is reported as a named check). */
  Discount: money,
  Tax: money,
  TaxRule: optText,
  Total: money,
  Comment: optText,
});

export const Cin7QuoteChargeSchema = z.object({
  Description: optText,
  Comment: optText,
  Quantity: money,
  Price: money,
  Discount: money,
  Tax: money,
  TaxRule: optText,
  Total: money,
});

export const Cin7QuoteSchema = z.object({
  /** The QUOTE's status. Independent of the sale-level Status (see validate.ts). */
  Status: text,
  Memo: optText,
  Lines: z.array(Cin7QuoteLineSchema),
  AdditionalCharges: z.array(Cin7QuoteChargeSchema).nullish(),
  TotalBeforeTax: money,
  Tax: money,
  Total: money,
  Prepayments: z.array(looseRecord).nullish(),
});

export const Cin7SaleQuoteContractSchema = z.object({
  ID: text.min(1),
  /** Sale-level status. */
  Status: text,
  Customer: text.min(1),
  CustomerID: optText,
  /** The customer's own reference (e.g. their PO number); confirmed on GET /sale in src/cin7/sales.ts. */
  CustomerReference: optText,
  /** Contact and email are writable sale fields (SALE_WRITABLE_FIELDS in src/cin7/sales.ts); their presence on a quote is to be confirmed live. */
  Contact: optText,
  Email: optText,
  Terms: optText,
  TaxRule: optText,
  /** "Exclusive" | "Inclusive" as observed; only "Exclusive" is verified (validate.ts refuses the rest). */
  TaxCalculation: optText,
  CustomerCurrency: optText,
  CurrencyRate: money.nullish(),
  BillingAddress: address,
  ShippingAddress: address,
  /** Kept for audit only. Never part of the commercial hash: it changes on non-commercial events. */
  LastModifiedOn: optText,
  Order: z.object({ SaleOrderNumber: optText }).nullish(),
  Quote: Cin7QuoteSchema,
});

export type Cin7QuoteLine = z.infer<typeof Cin7QuoteLineSchema>;
export type Cin7QuoteCharge = z.infer<typeof Cin7QuoteChargeSchema>;
export type Cin7SaleQuoteContract = z.infer<typeof Cin7SaleQuoteContractSchema>;

export type ContractParseResult =
  | { ok: true; sale: Cin7SaleQuoteContract }
  /** Issue paths only (e.g. "Quote.Lines.0.Price"), never values: a value could be a price or a name. */
  | { ok: false; issuePaths: string[] };

/** Parses an untrusted `GET /sale` body against the contract. */
export function parseSaleQuoteContract(raw: unknown): ContractParseResult {
  const r = Cin7SaleQuoteContractSchema.safeParse(raw);
  if (r.success) return { ok: true, sale: r.data };
  return { ok: false, issuePaths: r.error.issues.map((i) => i.path.map(String).join(".") || "(root)") };
}
