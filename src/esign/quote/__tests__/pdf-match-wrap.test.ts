import { describe, expect, it } from "vitest";
import { matchQuotePdf } from "../pdf-match";
import { inspectPdf } from "../pdf-hygiene";
import { validateQuote } from "../validate";
import { buildPdf, type PdfText } from "./fixtures/pdf-builder";

// A long product name that the quote template wraps over several baselines (Cin7 prints do this).
// SYNTHETIC layouts, fictitious company, customer, SKU and product.

const LONG = "Synthetic heavy duty galvanised steel widget with extended mounting bracket kit";
type L = { Tax: number; Total: number };
const totals = (lines?: unknown[]) => {
  const ls = (lines ?? [{ Tax: 30, Total: 200 }]) as L[];
  const net = ls.reduce((a, l) => a + l.Total, 0), tax = ls.reduce((a, l) => a + l.Tax, 0);
  return { TotalBeforeTax: net, Tax: tax, Total: net + tax };
};
const sale = (sku: string, lines?: unknown[]) => ({
  ID: "00000000-0000-4000-8000-000000000786", Status: "ESTIMATED", Customer: "Fictitious Test Customer", TaxCalculation: "Exclusive", CustomerCurrency: "ZAR", CurrencyRate: 1,
  Order: { SaleOrderNumber: "SO-90786" },
  Quote: { Status: "AUTHORISED", Memo: null, Lines: lines ?? [{ SKU: sku, Name: LONG, Quantity: 2, Price: 100, Discount: 0, Tax: 30, TaxRule: "Standard Rate Sales", Total: 200 }], AdditionalCharges: [], ...totals(lines) },
});
const t = (x: number, y: number, text: string): PdfText => ({ x, y, text });
function pdf(item: PdfText[], code = true): Buffer {
  return buildPdf([[
    t(40, 800, "Fictitious Trading (Pty) Ltd"), t(40, 780, "Quotation SO-90786"), t(40, 760, "Customer:"), t(120, 760, "Fictitious Test Customer"),
    t(41, 448.5, "#"), ...(code ? [t(68, 448.5, "Code")] : []), t(126, 448.5, "Description"), t(374, 448.5, "Quantity"), t(433, 448.5, "Unit Price"), t(489, 448.5, "Tax"), t(540, 448.5, "Total"),
    ...item,
    t(433, 300, "Sub Total"), t(540, 300, "200.00"), t(433, 284, "VAT"), t(540, 284, "30.00"), t(433, 268, "Total"), t(540, 268, "230.00"),
  ]]);
}
const nums = (y: number) => [t(380, y, "2"), t(440, y, "100.00"), t(495, y, "30.00"), t(540, y, "200.00")];
async function run(item: PdfText[], sku = "FX99LONG", code = true, lines?: unknown[]) {
  const v = validateQuote(sale(sku, lines));
  expect(v.verdict).toBe("PASS");
  const r = await inspectPdf(new Uint8Array(pdf(item, code)));
  const m = matchQuotePdf(r.lines!, v.snapshot!, r.layout);
  return { verdict: m.verdict, failed: m.checks.filter((c) => c.status !== "PASS").map((c) => c.name) };
}
const [L1, L2] = ["Synthetic heavy duty galvanised steel widget with", "extended mounting bracket kit"];

const ok = { verdict: "PASS", failed: [] };

describe("wrapped long product names", () => {
  it("SKU and first name line on the numbers baseline, continuation below", async () => {
    expect(await run([t(49, 421.6, "1"), t(62, 421.6, "FX99LONG"), t(130, 421.6, L1), ...nums(421.6), t(130, 411, L2)])).toEqual(ok);
  });
  it("numbers vertically centred between the two name lines", async () => {
    expect(await run([t(49, 416, "1"), t(62, 421.6, "FX99LONG"), t(130, 421.6, L1), ...nums(416), t(130, 410.4, L2)])).toEqual(ok);
  });
  it("no Code column: the name alone, wrapped, identifies the line", async () => {
    expect(await run([t(49, 421.6, "1"), t(130, 421.6, L1), ...nums(421.6), t(130, 411, L2)], "FX99LONG", false)).toEqual(ok);
  });
  it("numbers on the last name line (bottom aligned)", async () => {
    expect(await run([t(49, 411, "1"), t(62, 411, "FX99LONG"), t(130, 421.6, L1), ...nums(411), t(130, 411, L2)])).toEqual(ok);
  });
  it("two lines, the first wrapped, the second directly below: each owns its own row", async () => {
    const two = [
      { SKU: "FX99LONG", Name: LONG, Quantity: 2, Price: 100, Discount: 0, Tax: 30, TaxRule: "Standard Rate Sales", Total: 200 },
      { SKU: "FX11SHORT", Name: "Synthetic bolt", Quantity: 1, Price: 100, Discount: 0, Tax: 15, TaxRule: "Standard Rate Sales", Total: 100 },
    ];
    const item = [t(49, 421.6, "1"), t(130, 421.6, L1), ...nums(421.6), t(130, 411, L2), t(49, 400, "2"), t(130, 400, "Synthetic bolt"), t(380, 400, "1"), t(440, 400, "100.00"), t(495, 400, "15.00"), t(540, 400, "100.00")];
    const r = await run(item, "FX99LONG", false, two);
    expect(r.failed).not.toContain("line_rows_in_pdf");
    expect(r.failed).not.toContain("item_row_count");
  });
});

describe("wrapped names never loosen the row checks (fail closed)", () => {
  it("a continuation that does not complete THIS name does not identify the line", async () => {
    expect((await run([t(49, 421.6, "1"), t(130, 421.6, L1), ...nums(421.6), t(130, 411, "different fitting set")], "FX99LONG", false)).failed).toContain("line_rows_in_pdf");
  });
  it("a text line too far away is not a continuation", async () => {
    expect((await run([t(49, 421.6, "1"), t(130, 421.6, L1), ...nums(421.6), t(130, 395, L2)], "FX99LONG", false)).failed).toContain("line_rows_in_pdf");
  });
  it("a line carrying a number is never a continuation (and is an extra item-like row)", async () => {
    const r = await run([t(49, 421.6, "1"), t(130, 421.6, L1), ...nums(421.6), t(130, 411, L2), t(540, 411, "50.00")], "FX99LONG", false);
    expect(r.verdict).toBe("BLOCKED");
  });
  it("amounts split onto the continuation line are not accepted: every number must sit on the matched row", async () => {
    const r = await run([t(49, 421.6, "1"), t(130, 421.6, L1), t(380, 421.6, "2"), t(440, 421.6, "100.00"), t(130, 411, L2), t(495, 411, "30.00"), t(540, 411, "200.00")], "FX99LONG", false);
    expect(r.verdict).toBe("BLOCKED");
  });
  const AB = [
    { SKU: "FXAPPLE", Name: "Synthetic apple", Quantity: 1, Price: 100, Discount: 0, Tax: 15, TaxRule: "Standard Rate Sales", Total: 100 },
    { SKU: "FXBANANA", Name: "Synthetic banana", Quantity: 1, Price: 200, Discount: 0, Tax: 30, TaxRule: "Standard Rate Sales", Total: 200 },
  ];
  const priced = (y: number, name: string, price: string, tax: string): PdfText[] => [t(130, y, name), t(380, y, "1"), t(440, y, price), t(495, y, tax), t(540, y, price)];
  it("review W1: a priced row printing ANOTHER product's name is not identified by a neighbouring text line", async () => {
    const one = [{ SKU: "FXAPPLE", Name: "Synthetic apple", Quantity: 2, Price: 100, Discount: 0, Tax: 30, TaxRule: "Standard Rate Sales", Total: 200 }];
    const r = await run([t(130, 421.6, "Synthetic apple"), t(49, 411, "1"), t(130, 411, "Golden premium banana"), ...nums(411)], "FXAPPLE", false, one);
    expect(r.failed).toContain("line_rows_in_pdf");
  });
  it("review W1: the A/B swap layout (names on text lines, prices crossed) is BLOCKED", async () => {
    const item = [t(130, 421.6, "Synthetic apple"), ...priced(411, "Synthetic banana", "100.00", "15.00"), ...priced(400, "Synthetic apple", "200.00", "30.00"), t(130, 389, "Synthetic banana")];
    expect((await run(item, "FXAPPLE", false, AB)).failed).toContain("line_rows_in_pdf");
  });
  it("review W1: two items can never share one continuation line", async () => {
    const two = [
      { SKU: "FXK1", Name: "Synthetic kit part", Quantity: 1, Price: 100, Discount: 0, Tax: 15, TaxRule: "Standard Rate Sales", Total: 100 },
      { SKU: "FXK2", Name: "Synthetic kit", Quantity: 1, Price: 200, Discount: 0, Tax: 30, TaxRule: "Standard Rate Sales", Total: 200 },
    ];
    // one shared text line "kit part"/"kit" between two priced rows that print only "Synthetic"
    const item = [...priced(421.6, "Synthetic", "100.00", "15.00"), t(130, 411, "kit"), ...priced(400.4, "Synthetic", "200.00", "30.00")];
    expect((await run(item, "FXK1", false, two)).failed).toContain("line_rows_in_pdf");
  });
  it("review W1: a continuation under a non-identifier text column (e.g. Notes) is never joined", async () => {
    const withNotes = buildPdf([[
      t(40, 800, "Fictitious Trading (Pty) Ltd"), t(40, 780, "Quotation SO-90786"),
      t(41, 448.5, "#"), t(126, 448.5, "Description"), t(300, 448.5, "Notes"), t(374, 448.5, "Quantity"), t(433, 448.5, "Unit Price"), t(489, 448.5, "Tax"), t(540, 448.5, "Total"),
      t(49, 421.6, "1"), t(130, 421.6, L1), ...nums(421.6), t(300, 411, "mounting bracket kit"),
      t(433, 300, "Sub Total"), t(540, 300, "200.00"), t(433, 284, "VAT"), t(540, 284, "30.00"), t(433, 268, "Total"), t(540, 268, "230.00"),
    ]]);
    const v = validateQuote(sale("FX99LONG"));
    const r = await inspectPdf(new Uint8Array(withNotes));
    expect(matchQuotePdf(r.lines!, v.snapshot!, r.layout).checks.find((c) => c.name === "line_rows_in_pdf")?.status).not.toBe("PASS");
  });
  it("a continuation in a numeric column (e.g. under Quantity) is not joined to the name", async () => {
    expect((await run([t(49, 421.6, "1"), t(130, 421.6, L1), ...nums(421.6), t(380, 411, L2)], "FX99LONG", false)).failed).toContain("line_rows_in_pdf");
  });
});
