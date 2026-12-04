import { describe, expect, it } from "vitest";
import { matchQuotePdf } from "../pdf-match";
import { inspectPdf } from "../pdf-hygiene";
import { validateQuote } from "../validate";
import { buildPdf, type PdfText } from "./fixtures/pdf-builder";

// All-digit SKUs (e.g. "2222", "11112233") are common in real Cin7 data. Found on the live
// sandbox run (2026-12-04): the positioned matcher treated such a SKU cell as an unexplained
// number and refused every such quote. SYNTHETIC data: fictitious letterhead, customer, product.
const sale = (sku: string) => ({
  ID: "00000000-0000-4000-8000-000000002222",
  Status: "ESTIMATED",
  Customer: "Fictitious Test Customer",
  TaxCalculation: "Exclusive",
  CustomerCurrency: "ZAR",
  CurrencyRate: 1,
  Order: { SaleOrderNumber: "SO-92222" },
  Quote: {
    Status: "AUTHORISED",
    Memo: null,
    Lines: [{ SKU: sku, Name: "Synthetic mesh", Quantity: 1, Price: 55, Discount: 0, Tax: 8.25, TaxRule: "Standard Rate Sales", Total: 55 }],
    AdditionalCharges: [],
    TotalBeforeTax: 55,
    Tax: 8.25,
    Total: 63.25,
  },
});

interface Opts { code?: string; codeX?: number; total?: string; qtyText?: string; extraHeader?: string; extraCell?: string }
function pdf(o: Opts = {}): Buffer {
  const t = (x: number, y: number, text: string): PdfText => ({ x, y, text });
  return buildPdf([[
    t(40, 800, "Fictitious Trading (Pty) Ltd"),
    t(40, 780, "Quotation SO-92222"),
    t(40, 760, "Customer:"),
    t(120, 760, "Fictitious Test Customer"),
    t(60, 500, "Code"), t(150, 500, "Description"), t(300, 500, "Qty"), t(340, 500, "Price"), t(450, 500, "Tax"), t(510, 500, "Total"),
    ...(o.extraHeader ? [t(400, 500, o.extraHeader)] : []),
    ...(o.extraCell ? [t(400, 480, o.extraCell)] : []),
    t(o.codeX ?? 60, 480, o.code ?? "2222"),
    t(150, 480, "Synthetic mesh"),
    t(300, 480, o.qtyText ?? "1"),
    t(340, 480, "55.00"),
    t(450, 480, "8.25"),
    t(510, 480, o.total ?? "55.00"),
    t(380, 440, "Sub Total"), t(500, 440, "R 55.00"),
    t(380, 420, "VAT"), t(500, 420, "R 8.25"),
    t(380, 400, "Total"), t(500, 400, "R 63.25"),
  ]]);
}

async function run(sku: string, o: Opts = {}) {
  const v = validateQuote(sale(sku));
  expect(v.verdict).toBe("PASS");
  const r = await inspectPdf(pdf(o));
  expect(r.hygiene.status).toBe("PASS");
  return matchQuotePdf(r.lines!, v.snapshot!, r.layout);
}
const failing = (m: Awaited<ReturnType<typeof run>>) => m.checks.filter((c) => c.status !== "PASS").map((c) => c.name);

describe("all-digit SKUs in a positioned table", () => {
  it("passes when the Code column holds exactly the line's own all-digit SKU", async () => {
    const m = await run("2222");
    expect(failing(m)).toEqual([]);
    expect(m.verdict).toBe("PASS");
  });

  it("still refuses a different number in the Code column", async () => {
    const m = await run("2222", { code: "2223" });
    expect(m.verdict).toBe("BLOCKED");
    expect(failing(m)).toContain("line_rows_in_pdf");
  });

  it("still refuses when the SKU-looking number sits in an amount column instead", async () => {
    // Code column empty; "2222" printed under Qty where the quantity should be.
    const m = await run("2222", { code: "", qtyText: "2222" });
    expect(m.verdict).toBe("BLOCKED");
  });

  it("an SKU equal to an amount (55) is accepted in the Code column, and only as that exact SKU", async () => {
    const ok = await run("55", { code: "55" });
    expect(failing(ok)).toEqual([]);
    expect((await run("56", { code: "55" })).verdict).toBe("BLOCKED");
  });

  it("refuses the SKU number repeated in an unmapped column (review counter-example A: 'Free')", async () => {
    expect((await run("10", { code: "10", extraHeader: "Free", extraCell: "10" })).verdict).toBe("BLOCKED");
  });

  it("refuses the SKU number in a non-identifier column (review counter-example A2: 'Disc Amt')", async () => {
    expect((await run("10", { code: "", extraHeader: "Disc Amt", extraCell: "10" })).verdict).toBe("BLOCKED");
  });

  it("the plain control still passes with an extra unmapped column left empty", async () => {
    expect(failing(await run("10", { code: "10", extraHeader: "Free" }))).toEqual([]);
  });

  it("still refuses a wrong line total next to a valid all-digit SKU", async () => {
    const m = await run("2222", { total: "56.00" });
    expect(m.verdict).toBe("BLOCKED");
  });
});
