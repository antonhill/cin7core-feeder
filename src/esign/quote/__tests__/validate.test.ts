import { describe, expect, it } from "vitest";
import * as validateModule from "../validate";
import { validateQuote, expectedLineTotal, sumTolerance, hasAtMostTwoDecimals, AMOUNT_TOLERANCE, TAX_SUM_TOLERANCE_CAP } from "../validate";
import { richSale, simpleSale } from "./fixtures/quotes";

type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const statusOf = (raw: unknown, name: string) => validateQuote(raw).checks.find((c) => c.name === name)?.status;
const mutate = (f: (s: Raw) => void, base: () => Raw = richSale): Raw => {
  const s = base();
  f(s);
  return s;
};

describe("validateQuote: passing synthetic quotes", () => {
  it("the rich quote (discount, No-VAT line, additional charge) passes every check", () => {
    const r = validateQuote(richSale());
    expect(r.checks.filter((c) => c.status !== "PASS")).toEqual([]);
    expect(r.verdict).toBe("PASS");
    expect(r.checks.map((c) => c.name)).toEqual([
      "contract_shape",
      "quote_status_authorised",
      "sale_status_quote_stage",
      "tax_exclusive",
      "currency_zar",
      "currency_rate_one",
      "quote_has_content",
      "order_number_present",
      "discount_in_range",
      "line_signs",
      "charge_signs",
      "zero_rate_tax",
      "amounts_two_decimals",
      "line_totals",
      "charge_totals",
      "tax_sum",
      "total_before_tax_sum",
      "grand_total",
    ]);
  });

  it("the simple Phase 0 shape (one line, total 250) passes", () => {
    expect(validateQuote(simpleSale()).verdict).toBe("PASS");
  });

  it("a fresh quote whose sale status is ESTIMATING passes the status policy", () => {
    expect(statusOf(mutate((s) => (s.Status = "ESTIMATING")), "sale_status_quote_stage")).toBe("PASS");
  });
});

describe("status policy: Quote.Status AND sale Status are both checked", () => {
  it.each(["DRAFT", "VOIDED", "", "authorised"])("Quote.Status %j blocks", (st) => {
    const r = validateQuote(mutate((s) => (s.Quote.Status = st)));
    expect(r.verdict).toBe("BLOCKED");
    expect(r.checks.find((c) => c.name === "quote_status_authorised")?.status).toBe("FAIL");
  });

  it.each(["ORDERED", "BACKORDERED", "PACKED", "INVOICED", "CREDITED", "VOIDED", "COMPLETED", "INVOICED / CREDITED"])(
    "sale Status %s FAILS even though Quote.Status still reads AUTHORISED",
    (st) => {
      const r = validateQuote(mutate((s) => (s.Status = st)));
      expect(r.checks.find((c) => c.name === "quote_status_authorised")?.status).toBe("PASS");
      expect(r.checks.find((c) => c.name === "sale_status_quote_stage")?.status).toBe("FAIL");
      expect(r.verdict).toBe("BLOCKED");
    },
  );

  it("an unrecognised sale status is UNVERIFIED and blocks", () => {
    const r = validateQuote(mutate((s) => (s.Status = "SOMETHING NEW")));
    expect(r.checks.find((c) => c.name === "sale_status_quote_stage")).toMatchObject({ status: "UNVERIFIED" });
    expect(r.verdict).toBe("BLOCKED");
  });
});

describe("scope: tax-Inclusive and non-ZAR quotes are refused (unverified), never guessed", () => {
  it("TaxCalculation Inclusive blocks as UNVERIFIED", () => {
    const r = validateQuote(mutate((s) => (s.TaxCalculation = "Inclusive")));
    expect(r.checks.find((c) => c.name === "tax_exclusive")).toEqual({ name: "tax_exclusive", status: "UNVERIFIED", reason: "tax_inclusive_unverified" });
    expect(r.verdict).toBe("BLOCKED");
  });
  it("missing TaxCalculation blocks", () => {
    expect(statusOf(mutate((s) => delete s.TaxCalculation), "tax_exclusive")).toBe("UNVERIFIED");
  });
  it.each(["USD", "EUR", null])("CustomerCurrency %j blocks", (cur) => {
    const r = validateQuote(mutate((s) => (s.CustomerCurrency = cur)));
    expect(r.checks.find((c) => c.name === "currency_zar")?.status).toBe("UNVERIFIED");
    expect(r.verdict).toBe("BLOCKED");
  });
  it("a currency rate other than 1 blocks", () => {
    expect(statusOf(mutate((s) => (s.CurrencyRate = 18.2)), "currency_rate_one")).toBe("UNVERIFIED");
  });
});

describe("arithmetic identities with explicit rounding tolerance", () => {
  it("line identity: Total = Qty x Price x (1 - Discount/100), rounded to cents", () => {
    expect(expectedLineTotal(1, 100, 10)).toBe(90);
    expect(expectedLineTotal(3, 33.333, 0)).toBe(100);
    expect(expectedLineTotal(4, 2.5, 0)).toBe(10);
    expect(AMOUNT_TOLERANCE).toBe(0.01);
    expect(sumTolerance(1)).toBe(0.01);
    expect(sumTolerance(10)).toBe(0.05);
    expect(sumTolerance(1000)).toBe(TAX_SUM_TOLERANCE_CAP);
    expect(TAX_SUM_TOLERANCE_CAP).toBe(0.05);
  });

  it("a one-cent rounding difference on a line is tolerated; two cents is not", () => {
    expect(statusOf(mutate((s) => (s.Quote.Lines[0].Total = 100.01)), "line_totals")).toBe("PASS");
    expect(statusOf(mutate((s) => (s.Quote.Lines[0].Total = 100.02)), "line_totals")).toBe("FAIL");
  });

  it("a discount line whose total ignores the discount FAILS", () => {
    expect(statusOf(mutate((s) => (s.Quote.Lines[1].Total = 100)), "line_totals")).toBe("FAIL");
  });

  it("a discount outside 0..100 FAILS", () => {
    expect(statusOf(mutate((s) => (s.Quote.Lines[1].Discount = 120)), "discount_in_range")).toBe("FAIL");
    expect(statusOf(mutate((s) => (s.Quote.Lines[1].Discount = -5)), "discount_in_range")).toBe("FAIL");
  });

  it("an additional charge with a wrong total FAILS", () => {
    expect(statusOf(mutate((s) => (s.Quote.AdditionalCharges[0].Total = 55)), "charge_totals")).toBe("FAIL");
  });

  it("the No-VAT line contributes zero tax and the tax sum still holds", () => {
    const s = richSale() as Raw;
    expect(s.Quote.Lines[2]).toMatchObject({ TaxRule: "No VAT", Tax: 0 });
    expect(statusOf(s, "tax_sum")).toBe("PASS");
  });

  it("tax sum, total-before-tax sum and grand total each FAIL on their own mismatch", () => {
    expect(statusOf(mutate((s) => (s.Quote.Tax = 37)), "tax_sum")).toBe("FAIL");
    expect(statusOf(mutate((s) => (s.Quote.TotalBeforeTax = 260)), "total_before_tax_sum")).toBe("FAIL");
    expect(statusOf(mutate((s) => (s.Quote.Total = 290)), "grand_total")).toBe("FAIL");
  });

  it("a quote with no lines and no charges FAILS", () => {
    const s = mutate((x) => {
      x.Quote.Lines = [];
      x.Quote.AdditionalCharges = [];
      x.Quote.TotalBeforeTax = 0;
      x.Quote.Tax = 0;
      x.Quote.Total = 0;
    });
    expect(statusOf(s, "quote_has_content")).toBe("FAIL");
  });

  it("a missing order number FAILS (the matcher needs it)", () => {
    expect(statusOf(mutate((s) => (s.Order = { SaleOrderNumber: "" })), "order_number_present")).toBe("FAIL");
    expect(statusOf(mutate((s) => delete s.Order), "order_number_present")).toBe("FAIL");
  });
});

describe("contract shape", () => {
  it.each([
    ["no Quote", (s: Raw) => delete s.Quote],
    ["string price", (s: Raw) => (s.Quote.Lines[0].Price = "50")],
    ["missing line Total", (s: Raw) => delete s.Quote.Lines[0].Total],
    ["missing Discount", (s: Raw) => delete s.Quote.Lines[0].Discount],
    ["missing sale Status", (s: Raw) => delete s.Status],
    ["empty Customer", (s: Raw) => (s.Customer = "")],
    ["infinite total", (s: Raw) => (s.Quote.Total = Infinity)],
  ])("%s -> contract_shape FAIL, BLOCKED, no snapshot", (_, f) => {
    const r = validateQuote(mutate(f));
    expect(r).toEqual({ verdict: "BLOCKED", checks: [{ name: "contract_shape", status: "FAIL", reason: "contract_mismatch" }], snapshot: null });
  });
  it("non-object input is a contract FAIL", () => {
    expect(validateQuote(null).verdict).toBe("BLOCKED");
    expect(validateQuote("x").verdict).toBe("BLOCKED");
  });
});

describe("no override exists", () => {
  it("validateQuote takes exactly one argument and the module exports nothing override-like", () => {
    expect(validateQuote.length).toBe(1);
    expect(Object.keys(validateModule).filter((k) => /override|force|skip|bypass|ack/i.test(k))).toEqual([]);
  });
});

// ---- Financial-correctness review, should-fix 3 and 4 ----
describe("review SF3: sum tolerances", () => {
  /** A quote with n one-cent-off-rounding lines: each line R1.00 + VAT 0.15. */
  const many = (n: number, tbtDelta: number, taxDelta: number): Raw =>
    mutate((s) => {
      s.Quote.Lines = Array.from({ length: n }, (_, i) => ({ SKU: `S${i}`, Name: `N${i}`, Quantity: 1, Price: 1, Discount: 0, Tax: 0.15, TaxRule: "Standard Rate Sales", Total: 1 }));
      s.Quote.AdditionalCharges = [];
      s.Quote.TotalBeforeTax = Math.round((n + tbtDelta) * 100) / 100;
      s.Quote.Tax = Math.round((0.15 * n + taxDelta) * 100) / 100;
      s.Quote.Total = Math.round((s.Quote.TotalBeforeTax + s.Quote.Tax) * 100) / 100;
    });

  it("total-before-tax uses the FIXED one-cent tolerance however many lines there are", () => {
    expect(statusOf(many(40, 0.01, 0), "total_before_tax_sum")).toBe("PASS");
    expect(statusOf(many(40, 0.02, 0), "total_before_tax_sum")).toBe("FAIL");
    expect(statusOf(many(40, 0.15, 0), "total_before_tax_sum")).toBe("FAIL");
  });

  it("the tax sum tolerance grows by half a cent per component but is capped at 5 cents", () => {
    expect(statusOf(many(40, 0, 0.05), "tax_sum")).toBe("PASS");
    expect(statusOf(many(40, 0, 0.06), "tax_sum")).toBe("FAIL");
    expect(statusOf(many(200, 0, 0.2), "tax_sum")).toBe("FAIL");
  });
});

describe("review SF4: signs and zero-rate tax", () => {
  it.each([
    ["zero quantity", (s: Raw) => (s.Quote.Lines[0].Quantity = 0)],
    ["negative quantity", (s: Raw) => (s.Quote.Lines[0].Quantity = -2)],
    ["negative price", (s: Raw) => (s.Quote.Lines[0].Price = -50)],
    ["negative line tax", (s: Raw) => (s.Quote.Lines[0].Tax = -15)],
  ])("line %s -> line_signs FAIL", (_, f) => {
    expect(statusOf(mutate(f), "line_signs")).toBe("FAIL");
  });

  it("a zero-priced line is allowed (a free item)", () => {
    const r = validateQuote(mutate((s) => {
      s.Quote.Lines.push({ SKU: "FREE", Name: "Free sample", Quantity: 1, Price: 0, Discount: 0, Tax: 0, TaxRule: "Standard Rate Sales", Total: 0 });
    }));
    expect(r.checks.find((c) => c.name === "line_signs")?.status).toBe("PASS");
  });

  it("charge with non-positive quantity -> charge_signs FAIL", () => {
    expect(statusOf(mutate((s) => (s.Quote.AdditionalCharges[0].Quantity = 0)), "charge_signs")).toBe("FAIL");
  });

  it("negative charge price or tax -> charge_signs UNVERIFIED (semantics of a negative charge not verified)", () => {
    expect(statusOf(mutate((s) => (s.Quote.AdditionalCharges[0].Price = -50)), "charge_signs")).toBe("UNVERIFIED");
    expect(statusOf(mutate((s) => (s.Quote.AdditionalCharges[0].Tax = -7.5)), "charge_signs")).toBe("UNVERIFIED");
  });

  it.each(["No VAT", "Zero Rated", "Zero-rated Sales", "VAT Exempt", "Exempt", "0%"])("a %j line carrying tax -> zero_rate_tax FAIL", (rule) => {
    expect(statusOf(mutate((s) => {
      s.Quote.Lines[2].TaxRule = rule;
      s.Quote.Lines[2].Tax = 1.5;
    }), "zero_rate_tax")).toBe("FAIL");
  });

  it("the synthetic No-VAT line with zero tax passes; a 15% rule name is not treated as zero-rated", () => {
    expect(statusOf(richSale(), "zero_rate_tax")).toBe("PASS");
    expect(statusOf(mutate((s) => (s.Quote.Lines[0].TaxRule = "Standard 15%")), "zero_rate_tax")).toBe("PASS");
  });

  it("money amounts with more than two decimals -> amounts_two_decimals UNVERIFIED; unit price may have more", () => {
    expect(hasAtMostTwoDecimals(285.99)).toBe(true);
    expect(hasAtMostTwoDecimals(285.995)).toBe(false);
    expect(statusOf(mutate((s) => (s.Quote.Total = 285.995)), "amounts_two_decimals")).toBe("UNVERIFIED");
    expect(statusOf(mutate((s) => (s.Quote.Lines[0].Total = 100.004)), "amounts_two_decimals")).toBe("UNVERIFIED");
    expect(statusOf(mutate((s) => (s.Quote.Lines[0].Price = 50.0001)), "amounts_two_decimals")).toBe("PASS");
  });
});
