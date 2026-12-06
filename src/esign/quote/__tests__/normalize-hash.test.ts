import { describe, expect, it } from "vitest";
import { parseSaleQuoteContract } from "../contract";
import { normalizeQuote, type QuoteSnapshot } from "../normalize";
import { canonicalJson, commercialHash, pdfSha256, CanonicalJsonError } from "../canonical-hash";
import { validateQuote } from "../validate";
import { richSale } from "./fixtures/quotes";

type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function snap(raw: Raw): QuoteSnapshot {
  const p = parseSaleQuoteContract(raw);
  if (!p.ok) throw new Error(`fixture does not parse: ${p.issuePaths.join(",")}`);
  return normalizeQuote(p.sale);
}
const hashOf = (raw: Raw) => commercialHash(snap(raw));
const mutate = (f: (s: Raw) => void): Raw => {
  const s = richSale();
  f(s);
  return s;
};

function allKeys(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) v.forEach((x) => allKeys(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
    out.push(k);
    allKeys(x, out);
  }
  return out;
}

describe("normaliser (T17): allow-listed snapshot, internal cost fields dropped", () => {
  it("drops AverageCost, COGSAmount and every other non-allow-listed field", () => {
    const raw = richSale();
    expect(JSON.stringify(raw)).toContain("AverageCost");
    expect(JSON.stringify(raw)).toContain("COGSAmount");
    const s = snap(raw);
    const keys = allKeys(s);
    expect(keys.filter((k) => /cost|cogs/i.test(k))).toEqual([]);
    const text = JSON.stringify(s);
    for (const leaked of ["AverageCost", "COGS", "31.5", "123.45", "internal note", "ACC-SALES-77", "NOT AVAILABLE"]) expect(text).not.toContain(leaked);
  });

  it("the snapshot has exactly the allow-listed shape", () => {
    const s = snap(richSale());
    expect(Object.keys(s).sort()).toEqual(
      ["schemaVersion", "saleId", "orderNumber", "customer", "customerId", "customerReference", "contact", "email", "terms", "taxRule", "taxCalculation", "currency", "currencyRate", "billingAddress", "shippingAddress", "memo", "lines", "additionalCharges", "prepayments", "totalBeforeTax", "tax", "total", "quoteStatus", "saleStatus", "lastModifiedOn"].sort(),
    );
    expect(Object.keys(s.lines[0]).sort()).toEqual(["comment", "discount", "name", "price", "productId", "quantity", "sku", "tax", "taxRule", "total"]);
    expect(Object.keys(s.additionalCharges[0]).sort()).toEqual(["comment", "description", "discount", "price", "quantity", "tax", "taxRule", "total"]);
    expect(s).toMatchObject({ orderNumber: "SO-90001", total: 286, totalBeforeTax: 250, tax: 36, saleStatus: "ESTIMATED", quoteStatus: "AUTHORISED" });
  });

  it("validateQuote's snapshot is the same normalised snapshot", () => {
    expect(validateQuote(richSale()).snapshot).toEqual(snap(richSale()));
  });
});

describe("canonical JSON", () => {
  it("sorts keys at every depth and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1], c: null } })).toBe('{"a":{"c":null,"d":[3,1]},"b":1}');
  });
  it("writes numbers EXACTLY (shortest round-trip, no rounding): -0 -> 0, 250 === 250.0", () => {
    expect(canonicalJson([250, 250.0, -0, 0.1 + 0.2, 1.23456, 50.00001])).toBe("[250,250,0,0.30000000000000004,1.23456,50.00001]");
  });
  it("NFC-normalises strings", () => {
    expect(canonicalJson("Café")).toBe(canonicalJson("Café"));
  });
  it("refuses non-finite numbers and non-plain objects", () => {
    expect(() => canonicalJson(NaN)).toThrow(CanonicalJsonError);
    expect(() => canonicalJson(new Date())).toThrow(CanonicalJsonError);
  });
});

describe("commercial hash stability", () => {
  const base = hashOf(richSale());

  it("is lower-case hex SHA-256 and deterministic", () => {
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(hashOf(richSale())).toBe(base);
  });

  it("does not depend on key order in Cin7's JSON", () => {
    const reversed = (v: unknown): unknown =>
      Array.isArray(v) ? v.map(reversed) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)])) : v;
    expect(hashOf(reversed(richSale()) as Raw)).toBe(base);
  });

  it.each([
    ["LastModifiedOn", (s: Raw) => (s.LastModifiedOn = "2026-12-03T09:00:00Z")],
    ["sale Status (governed by the status policy)", (s: Raw) => (s.Status = "ORDERED")],
    ["Quote.Status (governed by the status policy)", (s: Raw) => (s.Quote.Status = "DRAFT")],
    ["AverageCost", (s: Raw) => (s.Quote.Lines[0].AverageCost = 999)],
    ["COGSAmount", (s: Raw) => (s.COGSAmount = 1)],
    ["Fulfilments", (s: Raw) => (s.Fulfilments = [{ TaskID: "t" }])],
    ["internal Note", (s: Raw) => (s.Note = "changed")],
    ["Order.Status", (s: Raw) => (s.Order.Status = "AUTHORISED")],
    ["a numerically equal re-encoding (100 vs 100.0)", (s: Raw) => (s.Quote.Lines[0].Total = 100.0)],
  ])("ignores a change to %s", (_, f) => {
    expect(hashOf(mutate(f))).toBe(base);
  });

  it.each([
    ["line price", (s: Raw) => (s.Quote.Lines[0].Price = 51)],
    ["line quantity", (s: Raw) => (s.Quote.Lines[0].Quantity = 3)],
    ["line discount", (s: Raw) => (s.Quote.Lines[1].Discount = 11)],
    ["line tax", (s: Raw) => (s.Quote.Lines[0].Tax = 15.01)],
    ["line tax rule", (s: Raw) => (s.Quote.Lines[2].TaxRule = "Standard Rate Sales")],
    ["line total", (s: Raw) => (s.Quote.Lines[0].Total = 100.01)],
    ["line SKU", (s: Raw) => (s.Quote.Lines[0].SKU = "TEST-SKU-Z")],
    ["line name", (s: Raw) => (s.Quote.Lines[0].Name = "Widget A2")],
    ["a line added", (s: Raw) => s.Quote.Lines.push({ ...s.Quote.Lines[0] })],
    ["a line removed", (s: Raw) => s.Quote.Lines.pop()],
    ["lines re-ordered", (s: Raw) => s.Quote.Lines.reverse()],
    ["charge price", (s: Raw) => (s.Quote.AdditionalCharges[0].Price = 60)],
    ["charge description", (s: Raw) => (s.Quote.AdditionalCharges[0].Description = "Courier")],
    ["charge removed", (s: Raw) => (s.Quote.AdditionalCharges = [])],
    ["TotalBeforeTax", (s: Raw) => (s.Quote.TotalBeforeTax = 250.01)],
    ["Tax", (s: Raw) => (s.Quote.Tax = 36.01)],
    ["Total", (s: Raw) => (s.Quote.Total = 286.01)],
    ["Memo", (s: Raw) => (s.Quote.Memo = "Valid for 7 days")],
    ["Terms", (s: Raw) => (s.Terms = "COD")],
    ["Customer", (s: Raw) => (s.Customer = "Another Fictitious Ltd")],
    ["CustomerID", (s: Raw) => (s.CustomerID = "x")],
    ["TaxRule", (s: Raw) => (s.TaxRule = "Zero Rated")],
    ["TaxCalculation", (s: Raw) => (s.TaxCalculation = "Inclusive")],
    ["currency", (s: Raw) => (s.CustomerCurrency = "USD")],
    ["currency rate", (s: Raw) => (s.CurrencyRate = 1.5)],
    ["order number", (s: Raw) => (s.Order.SaleOrderNumber = "SO-90009")],
    ["sale ID", (s: Raw) => (s.ID = "00000000-0000-4000-8000-000000000009")],
    // review SF5: hash coverage
    ["line ProductID", (s: Raw) => (s.Quote.Lines[0].ProductID = "other")],
    ["line Comment added", (s: Raw) => (s.Quote.Lines[0].Comment = "incl. installation")],
    ["charge Comment added", (s: Raw) => (s.Quote.AdditionalCharges[0].Comment = "by courier")],
    ["a prepayment added", (s: Raw) => (s.Quote.Prepayments = [{ Amount: 100, Reference: "PP-1" }])],
    ["a prepayment amount", (s: Raw) => (s.Quote.Prepayments = [{ Amount: 100.01, Reference: "PP-1" }])],
    ["billing address line", (s: Raw) => (s.BillingAddress = { Line1: "2 Fictitious Road" })],
    ["billing address new field", (s: Raw) => (s.BillingAddress = { Line1: "1 Fictitious Road", City: "Nowhere" })],
    ["shipping address added", (s: Raw) => (s.ShippingAddress = { Line1: "9 Depot Lane" })],
    ["unit price in the 5th decimal", (s: Raw) => (s.Quote.Lines[0].Price = 50.00001)],
  ])("changes on any commercial change: %s", (_, f) => {
    expect(hashOf(mutate(f))).not.toBe(base);
  });
});

describe("original PDF hash", () => {
  it("is the plain SHA-256 of the bytes", () => {
    expect(pdfSha256(new TextEncoder().encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("review SF5: address and prepayment canonicalisation (sub-shapes unverified)", () => {
  it("address whitespace, key order and Unicode form do not change the hash", () => {
    const base = hashOf(mutate((s) => (s.BillingAddress = { Line1: "1 Fictitious Road", City: "Caf\u00e9" })));
    expect(hashOf(mutate((s) => (s.BillingAddress = { City: "Cafe\u0301 ", Line1: "  1 Fictitious Road" })))).toBe(base);
  });
  it("review 2 nit 3: NESTED address values are hashed recursively (a nested change supersedes)", () => {
    const a = hashOf(mutate((s) => (s.BillingAddress = { Line1: "1 Fictitious Road", Geo: { lat: 1, parts: ["a", "b"] } })));
    expect(hashOf(mutate((s) => (s.BillingAddress = { Line1: "1 Fictitious Road", Geo: { lat: 2, parts: ["a", "b"] } })))).not.toBe(a);
    expect(hashOf(mutate((s) => (s.BillingAddress = { Line1: "1 Fictitious Road", Geo: { lat: 1, parts: ["a", "c"] } })))).not.toBe(a);
    expect(hashOf(mutate((s) => (s.BillingAddress = { Geo: { parts: [" a", "b "], lat: 1 }, Line1: "1 Fictitious Road" })))).toBe(a);
  });
  it("review 2 nit 3: prepayments keep only amount/date/reference/method; a GL account never enters the hash", () => {
    const a = hashOf(mutate((s) => (s.Quote.Prepayments = [{ Amount: 100, DatePaid: "2026-12-01", Reference: "PP-1", Method: "EFT", Account: "4000" }])));
    expect(hashOf(mutate((s) => (s.Quote.Prepayments = [{ Amount: 100, DatePaid: "2026-12-01", Reference: "PP-1", Method: "EFT", Account: "9999" }])))).toBe(a);
    expect(hashOf(mutate((s) => (s.Quote.Prepayments = [{ Amount: 100, DatePaid: "2026-12-02", Reference: "PP-1", Method: "EFT" }])))).not.toBe(a);
    expect(snap(mutate((s) => (s.Quote.Prepayments = [{ Amount: 1, Account: "4000", ID: "x" }]))).prepayments).toEqual([{ Amount: 1 }]);
  });
  it.each([
    ["CustomerReference", (s: Raw) => (s.CustomerReference = "PO-777")],
    ["Contact", (s: Raw) => (s.Contact = "A. Buyer")],
    ["Email", (s: Raw) => (s.Email = "buyer@example.invalid")],
  ])("review 2 nit 3: %s is in the commercial hash", (_, f) => {
    expect(hashOf(mutate(f))).not.toBe(hashOf(richSale()));
  });
  it("an address given as a plain string is accepted and hashed", () => {
    const a = hashOf(mutate((s) => (s.ShippingAddress = "1 Fictitious Road")));
    expect(hashOf(mutate((s) => (s.ShippingAddress = "2 Fictitious Road")))).not.toBe(a);
  });
  it("an address of an unexpected type is a contract FAIL", () => {
    expect(validateQuote(mutate((s) => (s.BillingAddress = 42))).verdict).toBe("BLOCKED");
  });
  it("the snapshot keeps addresses as canonical trees and prepayments as allow-listed records", () => {
    const s = snap(mutate((x) => (x.Quote.Prepayments = [{ Amount: 10, Nested: { a: 1 }, Reference: " PP " }])));
    expect(s.billingAddress).toEqual({ Line1: "1 Fictitious Road" });
    expect(s.prepayments).toEqual([{ Amount: 10, Reference: "PP" }]);
  });
});
