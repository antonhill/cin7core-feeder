import { describe, expect, it } from "vitest";
import { matchQuotePdf, splitSummaryBlock } from "../pdf-match";
import { inspectPdf } from "../pdf-hygiene";
import { validateQuote } from "../validate";
import { buildPdf, type PdfText } from "./fixtures/pdf-builder";

// Cin7's default "Sale Quote" template prints a three-column totals block (lines / additional
// cost / whole quote) plus prepayment rows. SYNTHETIC reproduction of the layout seen on real
// Spark Demo prints (2026-12-04); fictitious company, customer and products.
type L = { SKU: string; Name: string; Quantity: number; Price: number; Discount: number; Tax: number; TaxRule: string; Total: number };
const L1: L = { SKU: "00419", Name: "Synthetic reserve red", Quantity: 1, Price: 762, Discount: 0, Tax: 114.3, TaxRule: "Standard Rate Sales", Total: 762 };
const L2: L = { SKU: "00440", Name: "Synthetic zero rated red", Quantity: 2, Price: 762, Discount: 0, Tax: 0, TaxRule: "Zero Rate (Excluding Goods Exported)", Total: 1524 };
const sale = (lines: L[] = [L1, L2], charges: { Description: string; Quantity: number; Price: number; Discount: number; Tax: number; TaxRule: string; Total: number }[] = [], prepayments: unknown[] = []) => {
  const all = [...lines, ...charges];
  const net = Math.round(all.reduce((a, x) => a + x.Total, 0) * 100) / 100;
  const tax = Math.round(all.reduce((a, x) => a + x.Tax, 0) * 100) / 100;
  return {
    ID: "00000000-0000-4000-8000-000000000813", Status: "ESTIMATED", Customer: "Fictitious Test Customer", TaxCalculation: "Exclusive", CustomerCurrency: "ZAR", CurrencyRate: 1, Terms: "120 days",
    Order: { SaleOrderNumber: "SO-90813" },
    Quote: { Status: "AUTHORISED", Memo: null, Lines: lines, AdditionalCharges: charges, Prepayments: prepayments, TotalBeforeTax: net, Tax: tax, Total: Math.round((net + tax) * 100) / 100 },
  };
};
const t = (x: number, y: number, text: string): PdfText => ({ x, y, text });
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
type Block = { lines: [number, number, number]; charges: [number, number, number]; whole: [number, number, number]; prepaid?: string | null; due?: string | null; omitTaxRow?: boolean; swapLabel?: boolean };
function pdf(rows: PdfText[], b: Block, extra: PdfText[] = []): Buffer {
  const r = (y: number, label: string, vals: number[]) => [t(200, y, b.swapLabel && label === "Tax" ? "Before Tax" : label), t(268, y, money(vals[0])), t(330, y, label), t(398, y, money(vals[1])), t(440, y, label), t(510, y, money(vals[2]))];
  const out = [
    t(40, 800, "Fictitious Trading (Pty) Ltd"), t(40, 780, "QUOTE"), t(40, 760, "Fictitious Test Customer"), t(300, 760, "SO-90813"), t(40, 740, "Terms"), t(40, 728, "120 days"),
    t(30, 600, "#"), t(50, 600, "Code"), t(110, 600, "Product Description"), t(300, 600, "Unit"), t(340, 600, "Quantity"), t(400, 600, "Price"), t(450, 600, "Discount"), t(520, 600, "Amount"),
    ...rows,
    t(200, 500, "Quote Lines"), t(330, 500, "Additional Cost"), t(440, 500, "Total Quote"),
    ...r(486, "Before Tax", [b.lines[0], b.charges[0], b.whole[0]]),
    ...(b.omitTaxRow ? [] : r(472, "Tax", [b.lines[1], b.charges[1], b.whole[1]])),
    ...r(458, "Total", [b.lines[2], b.charges[2], b.whole[2]]),
    ...(b.prepaid === null ? [] : [t(330, 440, "Prepayments Total"), t(510, 440, b.prepaid ?? "0.00")]),
    ...(b.due === null ? [] : [t(330, 426, "Due / (Credit)"), t(510, 426, b.due ?? "2,400.30")]),
    ...extra,
  ];
  return buildPdf([out]);
}
const itemRows = [
  t(30, 580, "1"), t(50, 580, "00419"), t(110, 580, "Synthetic reserve red"), t(300, 580, "Item"), t(340, 580, "1.0000"), t(400, 580, "762.00"), t(450, 580, "0.00%"), t(520, 580, "762.00"),
  t(30, 566, "2"), t(50, 566, "00440"), t(110, 566, "Synthetic zero rated red"), t(300, 566, "Item"), t(340, 566, "2.0000"), t(400, 566, "762.00"), t(450, 566, "0.00%"), t(520, 566, "1,524.00"),
];
const GOOD: Block = { lines: [2286, 114.3, 2400.3], charges: [0, 0, 0], whole: [2286, 114.3, 2400.3] };
async function run(b: Block, s = sale(), rows = itemRows, extra: PdfText[] = []) {
  const v = validateQuote(s);
  expect(v.verdict).toBe("PASS");
  const r = await inspectPdf(new Uint8Array(pdf(rows, b, extra)));
  expect(r.hygiene.status).toBe("PASS");
  const m = matchQuotePdf(r.lines!, v.snapshot!, r.layout);
  return { verdict: m.verdict, failed: m.checks.filter((c) => c.status !== "PASS").map((c) => `${c.name}:${c.reason ?? c.status}`), block: splitSummaryBlock(r.lines!, v.snapshot!) };
}

describe("Cin7 default totals block (lines / additional cost / total quote)", () => {
  it("a correct block with a zero-rated line and no charges PASSES, column by column", async () => {
    const r = await run(GOOD);
    expect(r.failed).toEqual([]);
    expect(r.verdict).toBe("PASS");
    expect(r.block?.status).toBe("PASS");
  });

  it("any column amount that differs from Cin7 FAILS (lines, charges or whole)", async () => {
    for (const b of [
      { ...GOOD, lines: [2286, 114.3, 2400.31] as [number, number, number] },
      { ...GOOD, charges: [0, 0, 1] as [number, number, number] },
      { ...GOOD, whole: [2286, 114.29, 2400.3] as [number, number, number] },
    ]) {
      const r = await run(b);
      expect(r.verdict).toBe("BLOCKED");
      expect(r.failed).toContain("summary_block_matches_cin7:summary_block_differs");
    }
  });

  it("an additional charge must appear in the charges column and in the whole-quote column", async () => {
    const charge = { Description: "Synthetic delivery", Quantity: 1, Price: 100, Discount: 0, Tax: 15, TaxRule: "Standard Rate Sales", Total: 100 };
    const rows = [...itemRows, t(110, 540, "Synthetic delivery"), t(340, 540, "1.0000"), t(400, 540, "100.00"), t(450, 540, "0.00%"), t(520, 540, "100.00")];
    const ok = await run({ lines: [2286, 114.3, 2400.3], charges: [100, 15, 115], whole: [2386, 129.3, 2515.3], due: "2,515.30" }, sale([L1, L2], [charge]), rows);
    expect(ok.block?.status).toBe("PASS");
    const bad = await run({ lines: [2286, 114.3, 2400.3], charges: [0, 0, 0], whole: [2386, 129.3, 2515.3], due: "2,515.30" }, sale([L1, L2], [charge]), rows);
    expect(bad.failed).toContain("summary_block_matches_cin7:summary_block_differs");
  });

  it("an incomplete block (a row missing) or a repeated/mismatched label is UNVERIFIED, never a pass", async () => {
    expect((await run({ ...GOOD, omitTaxRow: true })).failed).toContain("summary_block_matches_cin7:summary_block_incomplete");
    expect((await run({ ...GOOD, swapLabel: true })).failed).toContain("summary_block_matches_cin7:summary_block_unreadable");
  });

  it("prepayment rows: a non-zero prepayment or a wrong amount due FAILS; a quote with prepayments is UNVERIFIED", async () => {
    expect((await run({ ...GOOD, prepaid: "100.00" })).failed).toContain("summary_block_matches_cin7:summary_block_differs");
    expect((await run({ ...GOOD, due: "2,300.30" })).failed).toContain("summary_block_matches_cin7:summary_block_differs");
    const withPrepay = sale([L1, L2], [], [{ Amount: 100, DatePaid: "2026-12-04", Reference: "x", Method: "EFT" }]);
    const v = validateQuote(withPrepay);
    expect(v.verdict).toBe("PASS");
    const r = await inspectPdf(new Uint8Array(pdf(itemRows, GOOD)));
    expect(splitSummaryBlock(r.lines!, v.snapshot!)).toMatchObject({ status: "UNVERIFIED", reason: "summary_block_prepayments_unsupported" });
  });

  it("a block row with an extra stray amount is not the block shape: UNVERIFIED and blocked", async () => {
    const r = await run(GOOD, sale(), itemRows, [t(570, 472, "9.99")]);
    expect(r.verdict).toBe("BLOCKED");
    expect(r.failed).toContain("summary_block_matches_cin7:summary_block_incomplete");
  });

  it("a gap line inside the block makes it incomplete (rows must be adjacent)", async () => {
    const r = await run(GOOD, sale(), itemRows, [t(200, 479, "Note")]);
    expect(r.verdict).toBe("BLOCKED");
  });

  it("review: a wrong Total / Tax row OUTSIDE a passing block is still checked", async () => {
    expect((await run(GOOD, sale(), itemRows, [t(40, 700, "Total"), t(120, 700, "2,399.30")])).failed).toContain("labelled_total_equals_cin7_total:labelled_amount_differs");
    expect((await run(GOOD, sale(), itemRows, [t(40, 700, "Tax"), t(120, 700, "100.00")])).failed).toContain("labelled_tax_equals_cin7:labelled_amount_differs");
  });

  it("review: Cin7's own labels outside the block are checked (Before Tax, Due / (Credit), Prepayments Total)", async () => {
    expect((await run(GOOD, sale(), itemRows, [t(40, 700, "Before Tax"), t(120, 700, "100.00")])).failed).toContain("labelled_subtotal_equals_cin7:labelled_amount_differs");
    expect((await run({ ...GOOD, prepaid: null, due: null }, sale(), itemRows, [t(40, 700, "Due / (Credit)"), t(160, 700, "500.00")])).failed).toContain("labelled_due_equals_cin7:labelled_amount_differs");
    expect((await run({ ...GOOD, prepaid: null, due: null }, sale(), itemRows, [t(40, 700, "Prepayments Total"), t(160, 700, "5.00")])).failed).toContain("labelled_prepayments_equal_cin7:labelled_amount_differs");
    // a correct stand-alone "Due / (Credit)" is accepted
    expect((await run({ ...GOOD, prepaid: null, due: null }, sale(), itemRows, [t(40, 700, "Due / (Credit)"), t(160, 700, "2,400.30")])).verdict).toBe("PASS");
  });

  it("review: a second (decoy) block with a wrong amount blocks, whether it comes first or second", async () => {
    const decoy = (y: number, total: string) => [t(200, y, "Quote Lines"), t(330, y, "Additional Cost"), t(440, y, "Total Quote"), t(200, y - 14, "Total"), t(268, y - 14, total), t(330, y - 14, "Total"), t(398, y - 14, "0.00"), t(440, y - 14, "Total"), t(510, y - 14, total)];
    expect((await run(GOOD, sale(), itemRows, decoy(400, "2,000.00"))).verdict).toBe("BLOCKED");
    expect((await run(GOOD, sale(), itemRows, decoy(700, "2,000.00"))).verdict).toBe("BLOCKED");
  });
});
