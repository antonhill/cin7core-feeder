import { createHash } from "node:crypto";
import type { QuoteSnapshot } from "./normalize";

/**
 * Commercial SHA-256 of a quote snapshot (decision 7) and the original-PDF SHA-256.
 *
 * The commercial hash binds what the customer is agreeing to: identity, customer (with their
 * reference, contact and email), addresses,
 * terms, tax treatment, currency, memo, every line (including ProductID and comment) and charge,
 * the prepayments, and the totals. It deliberately EXCLUDES:
 *   - `lastModifiedOn`: Cin7 bumps it on non-commercial events, so it is not a revision;
 *   - `quoteStatus` / `saleStatus`: governed by the status policy (validate.ts), re-checked in
 *     full at page load and at acceptance; a status change alone is not a commercial change;
 *   - `schemaVersion` is folded into the domain prefix instead.
 *
 * Canonical form: object keys sorted (code-point order) at every depth, arrays kept in Cin7's
 * order (a re-ordered quote hashes differently, which fails safe), strings NFC-normalised, numbers
 * written as their EXACT shortest round-trip decimal (no rounding, so a change in the 5th decimal
 * of a unit price still supersedes; -0 is folded to 0; 100 and 100.0 are the same JSON number),
 * and no insignificant whitespace.
 * Pure: no I/O, no provider imports.
 */
export const COMMERCIAL_HASH_DOMAIN = "toolbox-esign-quote-commercial-v1";

export type CommercialView = Omit<QuoteSnapshot, "lastModifiedOn" | "quoteStatus" | "saleStatus" | "schemaVersion">;

/** Explicit allow-list projection: a new snapshot field is excluded until it is added here. */
export function commercialView(s: QuoteSnapshot): CommercialView {
  return {
    saleId: s.saleId,
    orderNumber: s.orderNumber,
    customer: s.customer,
    customerId: s.customerId,
    customerReference: s.customerReference,
    contact: s.contact,
    email: s.email,
    terms: s.terms,
    taxRule: s.taxRule,
    taxCalculation: s.taxCalculation,
    currency: s.currency,
    currencyRate: s.currencyRate,
    billingAddress: s.billingAddress,
    shippingAddress: s.shippingAddress,
    memo: s.memo,
    lines: s.lines.map((l) => ({ productId: l.productId, sku: l.sku, name: l.name, comment: l.comment, quantity: l.quantity, price: l.price, discount: l.discount, tax: l.tax, taxRule: l.taxRule, total: l.total })),
    additionalCharges: s.additionalCharges.map((c) => ({ description: c.description, comment: c.comment, quantity: c.quantity, price: c.price, discount: c.discount, tax: c.tax, taxRule: c.taxRule, total: c.total })),
    prepayments: s.prepayments,
    totalBeforeTax: s.totalBeforeTax,
    tax: s.tax,
    total: s.total,
  };
}

export class CanonicalJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CanonicalJsonError";
  }
}

function canonicalNumber(n: number): string {
  if (!Number.isFinite(n)) throw new CanonicalJsonError("non-finite number in commercial data");
  return JSON.stringify(Object.is(n, -0) ? 0 : n);
}

/** Deterministic JSON for plain data (null, boolean, finite number, string, array, plain object). */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      return canonicalNumber(value);
    case "string":
      return JSON.stringify(value.normalize("NFC"));
    case "object": {
      if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) throw new CanonicalJsonError("only plain objects are allowed");
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return `{${entries.map(([k, v]) => `${JSON.stringify(k.normalize("NFC"))}:${canonicalJson(v)}`).join(",")}}`;
    }
    default:
      throw new CanonicalJsonError(`unsupported type in commercial data: ${typeof value}`);
  }
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Lower-case hex SHA-256 over `domain + "\n" + canonical JSON of the commercial view`. */
export function commercialHash(snapshot: QuoteSnapshot): string {
  return sha256Hex(`${COMMERCIAL_HASH_DOMAIN}\n${canonicalJson(commercialView(snapshot))}`);
}

/** Lower-case hex SHA-256 of the original PDF bytes exactly as received. */
export function pdfSha256(bytes: Uint8Array): string {
  return sha256Hex(bytes);
}
