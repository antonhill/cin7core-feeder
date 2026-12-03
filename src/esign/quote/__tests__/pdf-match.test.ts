import { describe, expect, it } from "vitest";
import { amountsIn, matchQuotePdf } from "../pdf-match";
import { buildLines } from "../pdf-text";
import { inspectPdf } from "../pdf-hygiene";
import { validateQuote } from "../validate";
import type { QuoteSnapshot } from "../normalize";
import { buildPdf, page } from "./fixtures/pdf-builder";
import { CUSTOMER, invoiceTemplateDefectPdf, oldTemplateDefectPdf, passingRichPdf, passingSimplePdf, richSale, simpleSale } from "./fixtures/quotes";

function snapshotOf(raw: unknown): QuoteSnapshot {
  const r = validateQuote(raw);
  expect(r.verdict).toBe("PASS");
  return r.snapshot!;
}

async function linesOf(pdf: Buffer): Promise<string[]> {
  const i = await inspectPdf(pdf);
  expect(i.hygiene).toMatchObject({ status: "PASS" });
  return i.lines!;
}

const statusOf = (r: ReturnType<typeof matchQuotePdf>, name: string) => r.checks.find((c) => c.name === name)?.status;

describe("number tokenizer (Phase 0 lesson 2: strict 3-digit groups only)", () => {
  it.each([
    ["1,250.00", [1250]],
    ["1 250.00", [1250]],
    ["1\u00a0250.00", [1250]],
    ["1\u202f250.00", [1250]],
    ["250,99", [250.99]],
    ["1 250,50", [1250.5]],
    ["1,250", [1250]],
    ["R1 250.00", [1250]],
    ["R 250", [250]],
    ["ZAR 250.00", [250]],
    ["-12.50", [-12.5]],
    ["1,234,567.89", [1234567.89]],
  ])("%j -> %j", (text, expected) => {
    expect(amountsIn(text)).toEqual(expected);
  });

  it("a TAB (cell boundary) never joins numbers", () => {
    expect(amountsIn("10\t500.00\t5 000.00")).toEqual([10, 500, 5000]);
  });
  it("a space followed by a non-3-digit group does not join", () => {
    expect(amountsIn("12 34 5.00")).toEqual([12, 34, 5]);
    expect(amountsIn("1,2345")).not.toContain(12345);
  });
  it("identifiers are not read as amounts", () => {
    expect(amountsIn("SO-00785 TEST-SKU-12")).toEqual([]);
  });
});

describe("line reconstruction keeps table cells apart", () => {
  it("adjacent cells on one baseline are TAB-separated; word gaps are spaces; touching runs join", () => {
    const lines = buildLines([
      { str: "Qty", x: 50, y: 700, width: 15, size: 10 },
      { str: "10", x: 100, y: 700, width: 11, size: 10 },
      { str: "500.00", x: 130, y: 700.4, width: 30, size: 10 },
      { str: "Grand", x: 50, y: 680, width: 27, size: 10 },
      { str: "Total", x: 80, y: 680, width: 22, size: 10 },
      { str: "25", x: 300, y: 680, width: 10, size: 10 },
      { str: "0.00", x: 310, y: 680, width: 18, size: 10 },
    ]);
    expect(lines).toEqual(["Qty\t10\t500.00", "Grand Total\t250.00"]);
  });

  it("a real (synthetic) PDF table row is read cell by cell, never as 10500", async () => {
    const lines = await linesOf(buildPdf([page([[[50, "Widget"], [300, "10"], [340, "500.00"], [510, "5 000.00"]]])]));
    expect(lines).toEqual(["Widget\t10\t500.00\t5 000.00"]);
    expect(amountsIn(lines[0])).toEqual([10, 500, 5000]);
  });
});

describe("synthetic defect fixtures FAIL (G1, T1)", () => {
  it("(1) old-template defect: unfilled «QuoteNumber»/«QuoteDate» and printed Total 125 vs Cin7 250", async () => {
    const snap = snapshotOf(simpleSale());
    expect(snap.total).toBe(250);
    const r = matchQuotePdf(await linesOf(oldTemplateDefectPdf()), snap);
    expect(r.verdict).toBe("BLOCKED");
    expect(statusOf(r, "no_unfilled_template_fields")).toBe("FAIL");
    expect(statusOf(r, "labelled_total_equals_cin7_total")).toBe("FAIL");
    expect(r.stats.placeholders).toBe(2);
  });

  it("(1a) Phase 0 lesson 1: the correct total printed elsewhere does NOT rescue a wrong labelled Total", async () => {
    const lines = await linesOf(oldTemplateDefectPdf());
    expect(amountsIn(lines.join("\n"))).toContain(250);
    const r = matchQuotePdf(lines, snapshotOf(simpleSale()));
    expect(statusOf(r, "labelled_total_equals_cin7_total")).toBe("FAIL");
  });

  it("(2) invoice-template defect: every amount 0.00", async () => {
    const r = matchQuotePdf(await linesOf(invoiceTemplateDefectPdf()), snapshotOf(simpleSale()));
    expect(r.verdict).toBe("BLOCKED");
    expect(statusOf(r, "labelled_total_equals_cin7_total")).toBe("FAIL");
    expect(statusOf(r, "labelled_subtotal_equals_cin7")).toBe("FAIL");
    expect(statusOf(r, "labelled_tax_equals_cin7")).toBe("FAIL");
    expect(statusOf(r, "line_totals_in_pdf")).toBe("FAIL");
  });
});

describe("synthetic passing fixtures PASS", () => {
  it("(3) simple quote: total 250 labelled, order number and customer present", async () => {
    const r = matchQuotePdf(await linesOf(passingSimplePdf()), snapshotOf(simpleSale()));
    expect(r.checks.filter((c) => c.status !== "PASS")).toEqual([]);
    expect(r.verdict).toBe("PASS");
  });

  it("rich quote: discount line, additional charge and No-VAT line all matched", async () => {
    const r = matchQuotePdf(await linesOf(passingRichPdf()), snapshotOf(richSale()));
    expect(r.checks.filter((c) => c.status !== "PASS")).toEqual([]);
    expect(r.checks.map((c) => c.name)).toEqual([
      "pdf_text_layer",
      "no_unfilled_template_fields",
      "labelled_total_equals_cin7_total",
      "labelled_subtotal_equals_cin7",
      "labelled_tax_equals_cin7",
      "order_number_in_pdf",
      "customer_in_pdf",
      "total_before_tax_in_pdf",
      "tax_in_pdf",
      "line_totals_in_pdf",
      "charge_totals_in_pdf",
    ]);
    expect(r.verdict).toBe("PASS");
  });
});

describe("matcher cases on reading lines", () => {
  const snap = () => snapshotOf(richSale());
  const good = ["Quotation SO-90001", CUSTOMER, "Widget A\t100.00", "Widget B\t90.00", "Exempt item\t10.00", "Delivery\t50.00", "Sub Total\t250.00", "VAT\t36.00", "Grand Total\tR 286.00"];

  it("the baseline lines pass", () => {
    expect(matchQuotePdf(good, snap()).verdict).toBe("PASS");
  });

  it("a discount line printed at its undiscounted value FAILS", () => {
    const r = matchQuotePdf(good.map((l) => (l === "Widget B\t90.00" ? "Widget B\t100.00" : l)), snap());
    expect(statusOf(r, "line_totals_in_pdf")).toBe("FAIL");
  });

  it("a missing additional charge FAILS", () => {
    const r = matchQuotePdf(good.filter((l) => !l.startsWith("Delivery")), snap());
    expect(statusOf(r, "charge_totals_in_pdf")).toBe("FAIL");
  });

  it("a No-VAT line printed with VAT FAILS through the totals", () => {
    const r = matchQuotePdf(good.map((l) => (l === "VAT\t36.00" ? "VAT\t37.50" : l === "Grand Total\tR 286.00" ? "Grand Total\tR 287.50" : l)), snap());
    expect(statusOf(r, "labelled_tax_equals_cin7")).toBe("FAIL");
    expect(statusOf(r, "labelled_total_equals_cin7_total")).toBe("FAIL");
  });

  it("every labelled total must match: one right and one wrong FAILS", () => {
    const r = matchQuotePdf([...good, "Total\t268.00"], snap());
    expect(statusOf(r, "labelled_total_equals_cin7_total")).toBe("FAIL");
  });

  it("label and amount in one cell ('Total: R286.00') is read", () => {
    const r = matchQuotePdf([...good.slice(0, -1), "Total: R286.00"], snap());
    expect(statusOf(r, "labelled_total_equals_cin7_total")).toBe("PASS");
    expect(r.stats.grandTotalAmounts).toBe(1);
  });

  it("a total sharing a baseline with left-hand text (bank details column) is still read", () => {
    const r = matchQuotePdf([...good.slice(0, -1), "Bank: Example Bank\tTotal\tR 999.00"], snap());
    expect(statusOf(r, "labelled_total_equals_cin7_total")).toBe("FAIL");
  });

  it("'Total Tax', 'Total Qty' and 'Sub Total' are not treated as the grand total", () => {
    const r = matchQuotePdf([...good, "Total Tax\t36.00", "Total Qty\t8"], snap());
    expect(statusOf(r, "labelled_total_equals_cin7_total")).toBe("PASS");
    expect(r.stats.grandTotalAmounts).toBe(1);
  });

  it("'Total Incl. VAT' and 'Total (ZAR)' are grand-total labels", () => {
    expect(statusOf(matchQuotePdf([...good.slice(0, -1), "Total Incl. VAT\t286.00"], snap()), "labelled_total_equals_cin7_total")).toBe("PASS");
    expect(statusOf(matchQuotePdf([...good.slice(0, -1), "Total (ZAR)\t1 286.00"], snap()), "labelled_total_equals_cin7_total")).toBe("FAIL");
  });

  it("no labelled total at all is UNVERIFIED and blocks", () => {
    const r = matchQuotePdf(good.slice(0, -1), snap());
    expect(statusOf(r, "labelled_total_equals_cin7_total")).toBe("UNVERIFIED");
    expect(r.verdict).toBe("BLOCKED");
  });

  it("the order number must appear as a whole token", () => {
    const r = matchQuotePdf(good.map((l) => (l === "Quotation SO-90001" ? "Quotation SO-900012" : l)), snap());
    expect(statusOf(r, "order_number_in_pdf")).toBe("FAIL");
  });

  it("a missing customer FAILS", () => {
    expect(statusOf(matchQuotePdf(good.filter((l) => l !== CUSTOMER), snap()), "customer_in_pdf")).toBe("FAIL");
  });

  it.each(["«CustomerName»", "<<QuoteDate>>", "{{ total }}"])("placeholder %s FAILS", (ph) => {
    expect(statusOf(matchQuotePdf([...good, `Date ${ph}`], snap()), "no_unfilled_template_fields")).toBe("FAIL");
  });

  it("a document with no text layer is UNVERIFIED", () => {
    const r = matchQuotePdf([], snap());
    expect(statusOf(r, "pdf_text_layer")).toBe("UNVERIFIED");
    expect(r.verdict).toBe("BLOCKED");
  });

  it("matchQuotePdf has no override parameter", () => {
    expect(matchQuotePdf.length).toBe(2);
  });
});
