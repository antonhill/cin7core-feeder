import { describe, expect, it } from "vitest";
import { amountsIn, matchQuotePdf, readMoneyCell, exactCents, containsIdentifier, cellEndsWithPhrase, summaryRow } from "../pdf-match";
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
      "terms_in_pdf",
      "memo_in_pdf",
      "total_before_tax_in_pdf",
      "tax_in_pdf",
      "item_table_header",
      "line_totals_in_pdf",
      "line_rows_in_pdf",
      "charge_totals_in_pdf",
      "charge_rows_in_pdf",
      "item_row_count",
      "no_unexplained_labelled_amount",
    ]);
    expect(r.verdict).toBe("PASS");
  });
});

describe("matcher cases on reading lines", () => {
  const snap = () => snapshotOf(richSale());
  const good = [
    "Quotation SO-90001",
    CUSTOMER,
    "Terms: 30 days",
    "Widget A\t2\t50.00\t0\t100.00",
    "Widget B\t1\t100.00\t10%\t90.00",
    "Exempt item\t4\t2.50\t0\t10.00",
    "Delivery\t1\t50.00\t50.00",
    "Valid for 14 days",
    "Sub Total\t250.00",
    "VAT\t36.00",
    "Grand Total\tR 286.00",
  ];

  it("the baseline lines pass", () => {
    expect(matchQuotePdf(good, snap()).verdict).toBe("PASS");
  });

  it("a discount line printed at its undiscounted value FAILS", () => {
    const r = matchQuotePdf(good.map((l) => (l === "Widget B\t1\t100.00\t10%\t90.00" ? "Widget B\t1\t100.00\t10%\t100.00" : l)), snap());
    expect(statusOf(r, "line_totals_in_pdf")).toBe("FAIL");
  });

  it("a missing additional charge blocks (row check; its amount 50.00 also appears as a unit price, so presence alone passes)", () => {
    const r = matchQuotePdf(good.filter((l) => !l.startsWith("Delivery")), snap());
    expect(statusOf(r, "charge_rows_in_pdf")).toBe("UNVERIFIED");
    expect(r.verdict).toBe("BLOCKED");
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

// ---- Financial-correctness review regressions (reviewer inputs from match.mts) ----
describe("review B1: every grand-total label must resolve; a correct total elsewhere never hides a wrong one", () => {
  const snap = () => snapshotOf(richSale());
  // The reviewer's base lines, plus the Terms the quote carries.
  const base = ["Example Trading Co", `Quotation SO-90001 for ${CUSTOMER}`, "Terms 30 days", "Widget A\t2\t50.00\t100.00", "Widget B\t1\t100.00\t10%\t90.00", "Exempt item\t4\t2.50\t10.00", "Delivery\t1\t50.00\t50.00", "Valid for 14 days", "Sub Total\t250.00", "VAT\t36.00"];
  const total = (extra: string[]) => {
    const r = matchQuotePdf([...base, ...extra], snap());
    return { verdict: r.verdict, status: statusOf(r, "labelled_total_equals_cin7_total") };
  };

  it("control: the correct total passes", () => {
    expect(total(["Total\t286.00"])).toEqual({ verdict: "PASS", status: "PASS" });
  });
  it("control: a wrong total fails", () => {
    expect(total(["Total\t125.00"]).status).toBe("FAIL");
  });

  it.each<[string, string[], "FAIL" | "UNVERIFIED"]>([
    ["wrong total on the NEXT line + correct elsewhere", ["Total", "125.00", "Total\t286.00"], "UNVERIFIED"],
    ["wrong total behind a ZAR currency cell + correct elsewhere", ["Total\tZAR\t125.00", "Total\t286.00"], "FAIL"],
    ["wrong total with a suffix in its cell + correct elsewhere", ["Total\t125.00 *", "Total\t286.00"], "UNVERIFIED"],
    ["'Total amount payable 125.00' prose + correct elsewhere", ["Total amount payable 125.00", "Total\t286.00"], "FAIL"],
    ["'Total payable on acceptance: 125.00' prose + correct elsewhere", ["Total payable on acceptance: 125.00", "Total\t286.00"], "UNVERIFIED"],
    ["'Amount Due R 125.00' + correct Total", ["Amount Due\tR 125.00", "Total\t286.00"], "FAIL"],
    ["'Amount Payable' wrong + correct Total", ["Amount Payable\t125.00", "Total\t286.00"], "FAIL"],
    ["'Balance Payable' wrong + correct Total", ["Balance Payable\t125.00", "Total\t286.00"], "FAIL"],
    ["'Balance Due' wrong + correct Total", ["Balance Due\t125.00", "Total\t286.00"], "FAIL"],
    ["'Total Due' wrong + correct Total", ["Total Due\t125.00", "Total\t286.00"], "FAIL"],
    ["'Total Payable' wrong + correct Total", ["Total Payable\t125.00", "Total\t286.00"], "FAIL"],
    ["SF2: 285.995 (more than two decimals)", ["Total\t285.995"], "UNVERIFIED"],
    ["SF2: 286.004 (rounds to 286.00 but is not exactly it)", ["Total\t286.004"], "UNVERIFIED"],
    ["SF7: parenthesised (286.00)", ["Total\t(286.00)"], "UNVERIFIED"],
    ["SF7: 286.00CR", ["Total\t286.00CR"], "UNVERIFIED"],
    ["SF7: R286.00 DR", ["Total\tR286.00 DR"], "UNVERIFIED"],
    ["one decimal digit (286.0)", ["Total\t286.0"], "UNVERIFIED"],
  ])("%s -> %s (never PASS)", (_, extra, expected) => {
    const r = total(extra);
    expect(r.status).toBe(expected);
    expect(r.verdict).toBe("BLOCKED");
  });

  it("an explicit currency cell between label and the correct amount passes", () => {
    expect(total(["Total\tZAR\t286.00"]).status).toBe("PASS");
    expect(total(["Total\tR\t286.00"]).status).toBe("PASS");
  });

  it("a table header row containing 'Total' is not an unresolved label", () => {
    expect(total(["SKU\tDescription\tQty\tPrice\tTotal", "Total\t286.00"]).status).toBe("PASS");
  });

  it("'Balanced' is not a label; prose starting with 'Totals' is now an unresolved grand-total label (review 2)", () => {
    expect(total(["Balanced budget", "Total\t286.00"]).status).toBe("PASS");
    expect(total(["Totals shown in ZAR", "Total\t286.00"]).status).toBe("UNVERIFIED");
  });

  it("a sub-total or tax label with an unreadable amount makes its check UNVERIFIED", () => {
    const r = matchQuotePdf([...base.filter((l) => !l.startsWith("Sub Total")), "Sub Total", "250.00", "Total\t286.00"], snap());
    expect(statusOf(r, "labelled_subtotal_equals_cin7")).toBe("UNVERIFIED");
    const t = matchQuotePdf([...base.filter((l) => !l.startsWith("VAT")), "VAT\t36.00 approx", "Total\t286.00"], snap());
    expect(statusOf(t, "labelled_tax_equals_cin7")).toBe("UNVERIFIED");
  });

  it("VAT registration numbers and 'Tax Invoice' headings are not tax amounts", () => {
    const r = matchQuotePdf([...base, "VAT No: 4123456789", "VAT Reg. 4123456789", "Tax Invoice", "Total\t286.00"], snap());
    expect(statusOf(r, "labelled_tax_equals_cin7")).toBe("PASS");
  });
});

describe("review SF2/SF7: exact cents", () => {
  it.each<[string, ReturnType<typeof readMoneyCell>]>([
    ["286.00", { kind: "amount", cents: 28600 }],
    ["R 1 286.00", { kind: "amount", cents: 128600 }],
    ["1,286.00", { kind: "amount", cents: 128600 }],
    ["286,50", { kind: "amount", cents: 28650 }],
    ["286", { kind: "amount", cents: 28600 }],
    ["-12.50", { kind: "amount", cents: -1250 }],
    ["285.995", { kind: "unreadable", reason: "more_than_two_decimals" }],
    ["(286.00)", { kind: "unreadable", reason: "parenthesised" }],
    ["286.00CR", { kind: "unreadable", reason: "credit_debit_suffix" }],
    ["286.00 Dr", { kind: "unreadable", reason: "credit_debit_suffix" }],
    ["125.00 *", { kind: "unreadable", reason: "not_a_plain_amount" }],
    ["Delivery", { kind: "none" }],
  ])("readMoneyCell(%j)", (cell, expected) => {
    expect(readMoneyCell(cell)).toEqual(expected);
  });
  it("exactCents reads Cin7 values without float rounding", () => {
    expect(exactCents(286)).toBe(28600);
    expect(exactCents(0.1 + 0.2)).toBeNull();
    expect(exactCents(285.995)).toBeNull();
    expect(exactCents(19.99)).toBe(1999);
  });
});

describe("review SF1: row-anchored line and charge matching", () => {
  const snap = () => snapshotOf(richSale());
  const lines = ["Quotation SO-90001", CUSTOMER, "Terms 30 days", "TEST-SKU-A\tWidget A\t2\t50.00\t0\t100.00", "TEST-SKU-B\tWidget B\t1\t100.00\t10\t90.00", "TEST-SKU-C\tExempt item\t4\t2.50\t0\t10.00", "Delivery\t1\t50.00\t50.00", "Valid for 14 days", "Sub Total\t250.00", "VAT\t36.00", "Total\t286.00"];
  const swap = (from: string, to: string) => matchQuotePdf(lines.map((l) => (l === from ? to : l)), snap());

  it("control passes", () => {
    expect(matchQuotePdf(lines, snap()).verdict).toBe("PASS");
  });
  it("wrong quantity with the same line total -> line_rows UNVERIFIED", () => {
    expect(statusOf(swap("TEST-SKU-A\tWidget A\t2\t50.00\t0\t100.00", "TEST-SKU-A\tWidget A\t4\t25.00\t0\t100.00"), "line_rows_in_pdf")).toBe("UNVERIFIED");
  });
  it("wrong unit price -> UNVERIFIED", () => {
    expect(statusOf(swap("TEST-SKU-A\tWidget A\t2\t50.00\t0\t100.00", "TEST-SKU-A\tWidget A\t2\t55.00\t0\t100.00"), "line_rows_in_pdf")).toBe("UNVERIFIED");
  });
  it("a missing non-zero discount -> UNVERIFIED", () => {
    expect(statusOf(swap("TEST-SKU-B\tWidget B\t1\t100.00\t10\t90.00", "TEST-SKU-B\tWidget B\t1\t100.00\t90.00"), "line_rows_in_pdf")).toBe("UNVERIFIED");
  });
  it("a line's values split across two rows (e.g. a wrapped name) -> UNVERIFIED (documented limitation)", () => {
    const r = matchQuotePdf([...lines.filter((l) => !l.startsWith("TEST-SKU-A")), "TEST-SKU-A\tWidget A", "2\t50.00\t0\t100.00"], snap());
    expect(statusOf(r, "line_rows_in_pdf")).toBe("UNVERIFIED");
  });
  it("the line identified by NAME alone is enough", () => {
    expect(statusOf(swap("TEST-SKU-A\tWidget A\t2\t50.00\t0\t100.00", "Widget A\t2\t50.00\t100.00"), "line_rows_in_pdf")).toBe("PASS");
  });
  it("a charge whose description and total are on different rows -> charge_rows UNVERIFIED", () => {
    expect(statusOf(swap("Delivery\t1\t50.00\t50.00", "Delivery"), "charge_rows_in_pdf")).toBe("UNVERIFIED");
  });
  it("terms missing -> terms_in_pdf UNVERIFIED", () => {
    expect(statusOf(matchQuotePdf(lines.filter((l) => !l.startsWith("Terms")), snap()), "terms_in_pdf")).toBe("UNVERIFIED");
  });
});

describe("review SF6: customer and order-number boundaries", () => {
  it.each(["SO-90001-R2", "SO-90001/1", "SO-900012", "XSO-90001", "1/SO-90001"])("SO-90001 does not match %s", (hay) => {
    expect(containsIdentifier(`Quotation ${hay}`, "SO-90001")).toBe(false);
  });
  it.each(["Quotation SO-90001", "SO-90001.", "(SO-90001)", "No: SO-90001 dated"])("SO-90001 matches %j", (hay) => {
    expect(containsIdentifier(hay, "SO-90001")).toBe(true);
  });
  it("the customer must end its cell: a longer name with the same prefix does not match", () => {
    expect(cellEndsWithPhrase(["Fictitious Orchards Ltd Holdings"], CUSTOMER)).toBe(false);
    expect(cellEndsWithPhrase(["Not Fictitious Orchards Ltd"], CUSTOMER)).toBe(true);
    expect(cellEndsWithPhrase(["Customer: Fictitious Orchards Ltd"], CUSTOMER)).toBe(true);
    expect(cellEndsWithPhrase(["fictitious  orchards ltd."], CUSTOMER)).toBe(true);
    expect(cellEndsWithPhrase(["XFictitious Orchards Ltd"], CUSTOMER)).toBe(false);
  });
});

// ---- Second review (scratchpad match2.mts) ----
describe("review 2: match2 cases", () => {
  const snap = () => snapshotOf(richSale());
  const hdr = ["Example Trading Co", "Quotation SO-90001", `Customer: ${CUSTOMER}`, "Terms: 30 days", "Valid for 14 days"];
  const L = { a: "TEST-SKU-A\tWidget A\t2\t50.00\t100.00", b: "TEST-SKU-B\tWidget B\t1\t100.00\t10%\t90.00", c: "TEST-SKU-C\tExempt item\t4\t2.50\t10.00", d: "Delivery\t1\t50.00\t50.00" };
  const tail = ["Sub Total\t250.00", "VAT\t36.00"];
  const base = (over: Partial<typeof L> = {}, extra: string[] = ["Total\t286.00"]) => [...hdr, ...Object.values({ ...L, ...over }), ...tail, ...extra];
  const blocked = (lines: string[]) => matchQuotePdf(lines, snap());

  it.each<[string, string[]]>([
    ["control", base()],
    ["Total incl. VAT", base({}, ["Total incl. VAT\t286.00"])],
    ["Total (incl. VAT) R 286.00 in one cell", base({}, ["Total (incl. VAT) R 286.00"])],
    ["Total incl. 15% VAT", base({}, ["Total incl. 15% VAT\t286.00"])],
    ["TOTAL ZAR (incl VAT)", base({}, ["TOTAL ZAR (incl VAT)\t286.00"])],
    ["Grand Total with an empty cell before the amount", base({}, ["Grand Total\t\t286.00"])],
  ])("positive control passes: %s", (_, lines) => {
    const r = blocked(lines);
    expect(r.checks.filter((c) => c.status !== "PASS")).toEqual([]);
  });

  it.each<[string, string[]]>([
    ["wrong total on the next line + correct", base({}, ["Total", "125.00", "Total\t286.00"])],
    ["ZAR cell + wrong", base({}, ["Total\tZAR\t125.00", "Total\t286.00"])],
    ["suffix", base({}, ["Total\t125.00 *", "Total\t286.00"])],
    ["prose", base({}, ["Total amount payable 125.00", "Total\t286.00"])],
    ["Amount Due", base({}, ["Amount Due\tR 125.00", "Total\t286.00"])],
    ["Balance Payable", base({}, ["Balance Payable\t125.00", "Total\t286.00"])],
    ["285.995", base({}, ["Total\t285.995"])],
    ["amount two cells later with a number between", base({}, ["Total\t3\t125.00", "Total\t286.00"])],
    ["label + text cell + amount", base({}, ["Total\tincl VAT\t125.00", "Total\t286.00"])],
    ["multi-column: Total then another labelled amount", base({}, ["Total\t286.00\tAccount\t125.00"])],
    ["multi-column: excl/incl columns", base({}, ["Total\t250.00\t286.00"])],
    ["Total due now (wrong)", base({}, ["Total due now\t125.00", "Total\t286.00"])],
    ["Final Total (wrong)", base({}, ["Final Total\t125.00", "Total\t286.00"])],
    ["standalone Amount (wrong)", base({}, ["Amount\t125.00", "Total\t286.00"])],
    ["letter-spaced T o t a l (wrong)", base({}, ["T o t a l\t125.00", "Total\t286.00"])],
    ["Totals (wrong)", base({}, ["Totals\t125.00", "Total\t286.00"])],
    ["Total: 1 250.00", base({}, ["Total:\t1 250.00"])],
    ["swapped qty/price columns", base({ a: "TEST-SKU-A\tWidget A\t50\t2.00\t100.00" })],
    ["wrong qty with extra numbers", base({ a: "TEST-SKU-A\tWidget A\t4\t25.00\t100.00\t2\t50" })],
    ["quantity only inside the name cell", base({ a: "TEST-SKU-A\tWidget A x 2 pack\t3\t50.00\t100.00" })],
    ["extra unpriced item row", [...base(), "Free installation included\t1\t0.00\t0.00"]],
    ["extra priced item row", [...base(), "TEST-SKU-Z\tBonus\t10\t500.00\t5000.00"]],
    ["wrong discount shown", base({ b: "TEST-SKU-B\tWidget B\t1\t100.00\t20%\t90.00\t10" })],
    ["charge with wrong qty/price", base({ d: "Delivery\t5\t10.00\t50.00" })],
    ["customer prefix of a longer name", base().map((l) => (l.startsWith("Customer:") ? `Customer: ${CUSTOMER} Holdings` : l))],
    ["order number with a suffix", base().map((l) => (l === "Quotation SO-90001" ? "Quotation SO-90001-R2" : l))],
    ["different terms", base().map((l) => (l.startsWith("Terms") ? "Terms: 7 days" : l))],
    ["terms superstring (130 days)", base().map((l) => (l.startsWith("Terms") ? "Terms: 130 days" : l))],
    ["memo contradicted (memo absent, other validity printed)", base().map((l) => (l === "Valid for 14 days" ? "Valid for 2 days" : l))],
  ])("blocked: %s", (_, lines) => {
    expect(blocked(lines).verdict).toBe("BLOCKED");
  });

  it("the specific checks that block the SF1 cases", () => {
    const st = (lines: string[], name: string) => statusOf(blocked(lines), name);
    expect(st(base({ a: "TEST-SKU-A\tWidget A\t50\t2.00\t100.00" }), "line_rows_in_pdf")).toBe("UNVERIFIED");
    expect(st([...base(), "Free installation included\t1\t0.00\t0.00"], "item_row_count")).toBe("UNVERIFIED");
    expect(st(base({ d: "Delivery\t5\t10.00\t50.00" }), "charge_rows_in_pdf")).toBe("UNVERIFIED");
    expect(st(base({}, ["Total\t286.00\tAccount\t125.00"]), "no_unexplained_labelled_amount")).toBe("UNVERIFIED");
    expect(st(base().filter((l) => l !== "Valid for 14 days"), "memo_in_pdf")).toBe("UNVERIFIED");
  });

  it("a table header fixes the column order: a row in header order passes, the same numbers re-ordered do not", () => {
    const withHeader = (a: string) => [...hdr, "SKU\tDescription\tQty\tPrice\tTotal", a, "TEST-SKU-B\tWidget B\t1\t100.00\t90.00", L.c, L.d, ...tail, "Total\t286.00"];
    // Header without a discount column: Widget B's 10% discount is then not printed, so the row cannot be verified.
    expect(statusOf(blocked(withHeader(L.a)), "line_rows_in_pdf")).toBe("UNVERIFIED");
    const hdr2 = (a: string) => [...hdr, "SKU\tDescription\tQty\tPrice\tDisc %\tTotal", a, "TEST-SKU-B\tWidget B\t1\t100.00\t10\t90.00", "TEST-SKU-C\tExempt item\t4\t2.50\t0\t10.00", "Delivery\t1\t50.00\t0\t50.00", ...tail, "Total\t286.00"];
    expect(statusOf(blocked(hdr2("TEST-SKU-A\tWidget A\t2\t50.00\t0\t100.00")), "line_rows_in_pdf")).toBe("PASS");
    expect(statusOf(blocked(hdr2("TEST-SKU-A\tWidget A\t50.00\t2\t0\t100.00")), "line_rows_in_pdf")).toBe("UNVERIFIED");
  });

  it("presence checks use exact cents (nit 1)", () => {
    const r = blocked(base().map((l) => (l === "VAT\t36.00" ? "VAT\t36.004" : l)));
    expect(statusOf(r, "tax_in_pdf")).toBe("FAIL");
  });
});

// ---- Third review (scratchpad match2.mts "round 3" and "new attacks") ----
describe("review 3: header mapping and item-row count", () => {
  const snap = () => snapshotOf(richSale());
  const hdr = ["Example Trading Co", "Quotation SO-90001", `Customer: ${CUSTOMER}`, "Terms: 30 days", "Valid for 14 days"];
  const tail = ["Sub Total\t250.00", "VAT\t36.00"];
  const H = "Code\tDescription\tQty\tUnit Price\tDisc %\tTotal";
  const rowsOk = ["TEST-SKU-A\tWidget A\t2\t50.00\t0\t100.00", "TEST-SKU-B\tWidget B\t1\t100.00\t10\t90.00", "TEST-SKU-C\tExempt item\t4\t2.50\t0\t10.00", "Delivery\t1\t50.00\t0\t50.00"];
  const L = { a: "TEST-SKU-A\tWidget A\t2\t50.00\t100.00", b: "TEST-SKU-B\tWidget B\t1\t100.00\t10%\t90.00", c: "TEST-SKU-C\tExempt item\t4\t2.50\t10.00", d: "Delivery\t1\t50.00\t50.00" };
  const base = (over: Partial<typeof L> = {}) => [...hdr, ...Object.values({ ...L, ...over }), ...tail, "Total\t286.00"];
  const m = (lines: string[]) => matchQuotePdf(lines, snap());

  it("control with a header passes", () => {
    expect(m([...hdr, H, ...rowsOk, ...tail, "Total\t286.00"]).verdict).toBe("PASS");
  });

  it.each<[string, string[], string]>([
    ["decoy header before the real one (two header rows)", [...hdr, "Price\tQty\tDisc %\tTotal", H, "TEST-SKU-A\tWidget A\t50.00\t2\t0\t100.00", ...rowsOk.slice(1), ...tail, "Total\t286.00"], "item_table_header"],
    ["header without quantity and unit-price columns", [...hdr, "Item\tDescription\tDisc %\tTax\tTotal", "TEST-SKU-A\tWidget A\t4 units\tR25.00 each\t0\t15.00\t100.00", "TEST-SKU-B\tWidget B\t3 units\tR30.00 each\t10\t13.50\t90.00", "TEST-SKU-C\tExempt item\t1 unit\tR10.00 each\t0\t0.00\t10.00", "Delivery\t9 trips\t0\t7.50\t50.00", ...tail, "Total\t286.00"], "item_table_header"],
    ["a second header after the table", [...hdr, H, ...rowsOk, ...tail, "Total\t286.00", "Price\tQty\tTotal"], "item_table_header"],
    ["quantity in the description text (headerless)", base({ a: "TEST-SKU-A\tWidget A (4 pcs @ R25)\t2\t50.00\t100.00" }), "line_rows_in_pdf"],
    ["extra item with its quantity in text", [...base(), "TEST-SKU-Z Bonus\t10 x R500.00\t5000.00"], "item_row_count"],
    ["extra item with two numeric cells", [...base(), "Installation\t1\t1500.00"], "item_row_count"],
  ])("%s -> %s not PASS", (_, lines, check) => {
    const r = m(lines);
    expect(r.checks.filter((c) => c.status !== "PASS").map((c) => c.name)).toContain(check);
    expect(r.verdict).toBe("BLOCKED");
  });

  it("identifier rows without decimals (VAT or registration numbers) are not item rows", () => {
    expect(statusOf(m([...base(), "VAT Reg\t4123456789", "Postal\t0001"]), "item_row_count")).toBe("PASS");
  });
});

// ---- Fifth review (scratchpad match2.mts "round 5") ----
describe("review 5: a row is a summary row only if its label resolves", () => {
  const snap = () => snapshotOf(richSale());
  const hdr = ["Example Trading Co", "Quotation SO-90001", `Customer: ${CUSTOMER}`, "Terms: 30 days", "Valid for 14 days"];
  const L = ["TEST-SKU-A\tWidget A\t2\t50.00\t100.00", "TEST-SKU-B\tWidget B\t1\t100.00\t10%\t90.00", "TEST-SKU-C\tExempt item\t4\t2.50\t10.00", "Delivery\t1\t50.00\t50.00"];
  const base = () => [...hdr, ...L, "Sub Total\t250.00", "VAT\t36.00", "Total\t286.00"];
  const m = (extra: string[]) => matchQuotePdf([...base(), ...extra], snap());

  it.each([
    ["Total cost freight\t1\t40.00\t40.00"],
    ["VAT exempt delivery\t1\t40.00\t40.00"],
    ["Tax rule review\t40.00"],
    ["Total weight surcharge\t1\t50.00\t50.00"],
    ["Total cost freight\t1\t0.00\t0.00"],
    ["VAT exempt delivery\t1\t0.00\t0.00"],
    ["Tax rule review\t0.00"],
    ["Total weight surcharge (free)\t0.00"],
    ["Deposit required\t140.00"],
    ["Discounted installation\t1\t40.00\t40.00"],
    ["Less discount\t30.00"],
    ["Rebate\t-30.00"],
  ])("extra row %j -> BLOCKED", (row) => {
    expect(m([row]).verdict).toBe("BLOCKED");
  });

  it("summaryRow units", () => {
    expect(summaryRow("Sub Total\t250.00")).toBe(true);
    expect(summaryRow("Total: R286.00")).toBe(true);
    expect(summaryRow("Branch code: 250655\tSignature: ___\tDiscount\t0.00")).toBe(true);
    expect(summaryRow("Acc no: 123456789\tVAT @ 15 %\t0.00")).toBe(true);
    expect(summaryRow("Total cost freight\t1\t40.00\t40.00")).toBe(false);
    expect(summaryRow("Total\t250.00\t286.00")).toBe(false);
    expect(summaryRow("Tax rule review\t40.00")).toBe(false);
  });

  it("nit 1: a printed discount is compared by absolute value", () => {
    expect(statusOf(m(["Discount\t10.00"]), "labelled_discount_equals_cin7")).toBe("PASS");
    expect(statusOf(m(["Discount\t-10.00"]), "labelled_discount_equals_cin7")).toBe("PASS");
    expect(statusOf(m(["Discount\t30.00"]), "labelled_discount_equals_cin7")).toBe("FAIL");
    expect(statusOf(m(["Discount\t-30.00"]), "labelled_discount_equals_cin7")).toBe("FAIL");
  });
});
