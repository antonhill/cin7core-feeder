import { describe, expect, it } from "vitest";
import { matchQuotePdf } from "../pdf-match";
import { inspectPdf } from "../pdf-hygiene";
import { validateQuote } from "../validate";
import { buildPdf, type PdfText } from "./fixtures/pdf-builder";

// A SYNTHETIC reproduction of the corrected Cin7 (Aspose) quote layout found in the real-PDF run:
// "#" line-number column, a "Unit" (UOM) text column holding a pack size, a total column whose
// header "Price Incl / VAT" is split over the baselines above and below the header row,
// "Sub Total ex VAT" and "VAT @ 0 %". Fictitious letterhead, customer, SKU and product.
const sale = (over: { tax?: number; total?: number; discount?: number } = {}) => ({
  ID: "00000000-0000-4000-8000-000000000785",
  Status: "ESTIMATED",
  Customer: "Fictitious Test Customer",
  TaxCalculation: "Exclusive",
  CustomerCurrency: "ZAR",
  CurrencyRate: 1,
  Order: { SaleOrderNumber: "SO-90785" },
  Quote: {
    Status: "AUTHORISED",
    Memo: null,
    Lines: [{ SKU: "FX12AB", Name: "Synthetic widget 9", Quantity: 5, Price: 50, Discount: over.discount ?? 0, Tax: over.tax ?? 0, TaxRule: over.tax ? "Standard Rate Sales" : "No VAT", Total: over.total ?? 250 }],
    AdditionalCharges: [],
    TotalBeforeTax: over.total ?? 250,
    Tax: over.tax ?? 0,
    Total: (over.total ?? 250) + (over.tax ?? 0),
  },
});

interface Opts {
  unit?: string;
  qty?: string;
  lineTotal?: string;
  vat?: string;
  grand?: string;
  sub?: string;
  noFragments?: boolean;
  disc?: string;
}
function quotePdf(o: Opts = {}): Buffer {
  const t = (x: number, y: number, text: string): PdfText => ({ x, y, text });
  const items: PdfText[] = [
    t(40, 800, "Fictitious Trading (Pty) Ltd"),
    t(40, 780, "Quotation SO-90785"),
    t(40, 760, "Customer:"),
    t(120, 760, "Fictitious Test Customer"),
    // table header, with the total column's label split over three baselines
    t(41, 448.5, "#"),
    t(68, 448.5, "Code"),
    t(126, 448.5, "Description"),
    t(303, 448.5, "Unit"),
    t(374, 448.5, "Quantity"),
    t(433, 448.5, "Unit Price"),
    t(489, 448.5, "Disc%"),
    ...(o.noFragments ? [] : [t(535, 455, "Price Incl"), t(552, 442, "VAT")]),
    // the item row
    t(49, 421.6, "1"),
    t(62, 421.6, "FX12AB"),
    t(130, 421.6, "Synthetic widget 9"),
    t(293, 421.6, o.unit ?? "Pack of 10"),
    t(366, 421.6, o.qty ?? "5.00"),
    t(442, 421.6, "50.00"),
    t(477, 421.6, o.disc ?? "0.00%"),
    t(547, 421.6, o.lineTotal ?? "250.00"),
    t(380, 380, "Sub Total ex VAT"),
    t(530, 380, o.sub ?? "250.00"),
    t(380, 360, "VAT @ 0 %"),
    t(530, 360, o.vat ?? "0.00"),
    t(380, 340, "Total"),
    t(530, 340, o.grand ?? "250.00"),
  ];
  return buildPdf([items]);
}

async function run(o: Opts = {}, s = sale(), withLayout = true) {
  const v = validateQuote(s);
  expect(v.verdict).toBe("PASS");
  const r = await inspectPdf(quotePdf(o));
  expect(r.hygiene.status).toBe("PASS");
  return matchQuotePdf(r.lines!, v.snapshot!, withLayout ? r.layout : null);
}
const nonPass = (m: Awaited<ReturnType<typeof run>>) => m.checks.filter((c) => c.status !== "PASS").map((c) => c.name);

describe("positioned table matching on a synthetic copy of the real Cin7 layout", () => {
  it("the correct document passes every check (with cell positions)", async () => {
    const m = await run();
    expect(nonPass(m)).toEqual([]);
    expect(m.verdict).toBe("PASS");
  });

  it("without cell positions the same document fails closed (column order cannot be trusted)", async () => {
    expect((await run({}, sale(), false)).verdict).toBe("BLOCKED");
  });

  it.each<[string, Opts, string]>([
    ["wrong quantity", { qty: "4.00" }, "line_rows_in_pdf"],
    ["line total printed differently", { lineTotal: "200.00" }, "line_rows_in_pdf"],
    ["a decimal amount in the Unit column", { unit: "Pack of 10.50" }, "line_rows_in_pdf"],
    ["a bare number in the Unit column", { unit: "4" }, "line_rows_in_pdf"],
    ["a non-zero discount where Cin7 has none", { disc: "10.00%" }, "line_rows_in_pdf"],
    ["header fragment missing (no total column mapped)", { noFragments: true }, "item_table_header"],
  ])("%s -> %s not PASS", async (_, o, check) => {
    const m = await run(o);
    expect(nonPass(m)).toContain(check);
    expect(m.verdict).toBe("BLOCKED");
  });

  it("a 'Price Incl VAT' column must show total INCLUDING tax", async () => {
    // Cin7: 5 x 50 = 250 ex VAT, 37.50 VAT. The column shows 250.00 (ex VAT) -> not verified.
    const m = await run({ vat: "37.50", grand: "287.50" }, sale({ tax: 37.5 }));
    expect(nonPass(m)).toContain("line_rows_in_pdf");
    const ok = await run({ vat: "37.50", grand: "287.50", lineTotal: "287.50" }, sale({ tax: 37.5 }));
    expect(nonPass(ok)).not.toContain("line_rows_in_pdf");
  });

  it("the header fragment 'VAT' is not an unresolved tax label; 'Sub Total ex VAT' is a sub-total label", async () => {
    const m = await run();
    expect(m.checks.find((c) => c.name === "labelled_tax_equals_cin7")?.status).toBe("PASS");
    expect(m.checks.find((c) => c.name === "labelled_subtotal_equals_cin7")?.status).toBe("PASS");
  });
});

// ---- Fourth review (scratchpad layout.mts) ----
describe("review 4: layout.mts cases", () => {
  type O = { unit?: string; extra?: PdfText[]; qty?: string; desc?: string; hdrExtra?: PdfText[]; no?: string; summaryExtra?: PdfText[] };
  const t = (x: number, y: number, text: string): PdfText => ({ x, y, text });
  const pdf = (o: O = {}) =>
    buildPdf([
      [
        t(40, 800, "Fictitious Trading (Pty) Ltd"), t(40, 780, "Quotation SO-90785"), t(40, 760, "Customer:"), t(120, 760, "Fictitious Test Customer"),
        t(41, 448.5, "#"), t(68, 448.5, "Code"), t(126, 448.5, "Description"), t(303, 448.5, "Unit"), t(374, 448.5, "Quantity"), t(433, 448.5, "Unit Price"), t(489, 448.5, "Disc%"), t(535, 455, "Price Incl"), t(552, 442, "VAT"),
        ...(o.hdrExtra ?? []),
        t(49, 421.6, o.no ?? "1"), t(62, 421.6, "FX12AB"), t(130, 421.6, o.desc ?? "Synthetic widget 9"), t(293, 421.6, o.unit ?? "Pack of 10"), t(366, 421.6, o.qty ?? "5.00"), t(442, 421.6, "50.00"), t(477, 421.6, "0.00%"), t(547, 421.6, "250.00"),
        t(380, 380, "Sub Total ex VAT"), t(530, 380, "250.00"), t(380, 360, "VAT @ 0 %"), t(530, 360, "0.00"), t(380, 340, "Total"), t(530, 340, "250.00"),
        ...(o.summaryExtra ?? []),
        ...(o.extra ?? []),
      ],
    ]);
  const go = async (o: O = {}) => {
    const r = await inspectPdf(pdf(o));
    expect(r.hygiene.status).toBe("PASS");
    return matchQuotePdf(r.lines!, validateQuote(sale()).snapshot!, r.layout);
  };

  it("control passes", async () => {
    expect((await go()).verdict).toBe("PASS");
  });

  it.each<[string, O]>([
    ["UOM 'Price 25'", { unit: "Price 25" }],
    ["UOM 'Each R 10'", { unit: "Each R 10" }],
    ["UOM 'Qty 9'", { unit: "Qty 9" }],
    ["UOM 'x 9'", { unit: "x 9" }],
    ["UOM 'Box (5000)'", { unit: "Box (5000)" }],
    ["UOM 'Free x 2'", { unit: "Free x 2" }],
    ["'#' column with the wrong line number", { no: "2" }],
    ["'#' column holding the quantity", { no: "5" }],
    ["wrong amount above a 'TOTAL' fragment above the header", { hdrExtra: [t(150, 480, "R 125.00"), t(150, 470, "TOTAL")] }],
    ["'Total' caption fragment with the amount above it", { hdrExtra: [t(220, 482, "125.00"), t(220, 470, "Total")] }],
    ["'Total' and an amount on one fragment-distance row", { hdrExtra: [t(220, 470, "Total"), t(260, 470, "125.00")] }],
    ["decoy 'Qty' caption above the Unit column", { hdrExtra: [t(303, 465, "Qty")] }],
    ["decoy 'Price' caption left of Quantity", { hdrExtra: [t(345, 465, "Price")] }],
    ["extra row below the item (two numbers)", { extra: [t(130, 400, "Installation"), t(366, 400, "1.00"), t(547, 400, "1500.00")] }],
    ["extra row below the item (one small money cell)", { extra: [t(130, 400, "Delivery extra"), t(547, 400, "99.00")] }],
    ["a printed document discount that Cin7 does not have", { summaryExtra: [t(380, 370, "Discount"), t(530, 370, "50.00")] }],
    ["review 5: positioned extra 'Total cost freight' row", { extra: [t(130, 405, "Total cost freight"), t(366, 405, "1.00"), t(442, 405, "40.00"), t(547, 405, "40.00")] }],
    ["review 5: positioned extra 'VAT exempt service' row", { extra: [t(130, 405, "VAT exempt service"), t(366, 405, "1.00"), t(442, 405, "40.00"), t(547, 405, "40.00")] }],
    ["review 5: positioned 'free' variant at 0.00", { extra: [t(130, 405, "Total weight surcharge"), t(366, 405, "1.00"), t(442, 405, "0.00"), t(547, 405, "0.00")] }],
  ])("%s -> BLOCKED", async (_, o) => {
    expect((await go(o)).verdict).toBe("BLOCKED");
  });

  it.each<[string, O]>([
    ["UOM 'Pack of 100' (pack size is NOT validated against Cin7: documented residual)", { unit: "Pack of 100" }],
    ["UOM 'Each'", { unit: "Each" }],
    ["UOM '12 pcs'", { unit: "12 pcs" }],
    ["a document discount of 0.00 next to bank details (as in the real template)", { summaryExtra: [t(40, 370, "Branch code: 250655"), t(380, 370, "Discount"), t(530, 370, "0.00")] }],
  ])("%s -> PASS", async (_, o) => {
    const m = await go(o);
    expect(m.checks.filter((c) => c.status !== "PASS")).toEqual([]);
  });
});
