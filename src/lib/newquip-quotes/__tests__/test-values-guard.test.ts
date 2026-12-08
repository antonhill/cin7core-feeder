import { describe, expect, it } from "vitest";
import type { AcceptedBaseline } from "@/newquip/quote/baseline";
import { UAT_PROVISIONAL_REASON } from "@/newquip/grower/uat-provisional-basis";
import type { CompanyProfile } from "../company-profile";
import { testValueIssueReason } from "../test-values-guard";

const profile = (over: Partial<CompanyProfile> = {}) => ({ brandName: "Fictional Feed", legalName: "Test Valley Farms (Pty) Ltd", email: "quotes@fictional.co.za", paymentTerms: "Payable within 7 days of invoice.", deliveryInstallationConditions: "We test and commission the system on site.", termsAndConditions: "Standard terms apply.", acceptanceInstructions: "Sign and return.", ...over }) as CompanyProfile;
const baseline = (over: { note?: string; freight?: string; fx?: string; currency?: string; sku?: string; cost?: string } = {}) => ({
  commercial: { lines: [{ sku: "SKU-A", note: over.note ?? "", pricedBy: "supplier_cost" }] },
  estimator: { pricing: { enabled: true, skus: { [over.sku ?? "SKU-A"]: { currency: over.currency ?? "ZAR", source: over.cost ?? "Supplier quote", freight: { factorMicro: 1, source: over.freight ?? "Carrier schedule" } } }, fxQuotes: { USD: { source: over.fx ?? "Bank rate" } }, forwardCover: {}, skuPriceOverrides: {} } },
}) as unknown as AcceptedBaseline;

describe("test values never reach a real customer quotation", () => {
  it("accepts real-looking data, including legitimate uses of the word test", () => {
    expect(testValueIssueReason(baseline(), profile())).toBeNull();
  });
  it("refuses a line resting on the UAT provisional allowance", () => {
    expect(testValueIssueReason(baseline({ note: UAT_PROVISIONAL_REASON }), profile())).toMatch(/UAT provisional/);
  });
  it("refuses test freight and test FX that the quotation uses, and ignores unused entries", () => {
    expect(testValueIssueReason(baseline({ freight: "Commercial settings v1: TEST-ONLY" }), profile())).toMatch(/freight/);
    expect(testValueIssueReason(baseline({ freight: "test freight, not approved" }), profile())).toMatch(/freight/);
    expect(testValueIssueReason(baseline({ currency: "USD", fx: "TEST-ONLY rate" }), profile())).toMatch(/USD exchange rate/);
    expect(testValueIssueReason(baseline({ fx: "TEST-ONLY rate" }), profile())).toBeNull(); // rand line: the rate is not used
    expect(testValueIssueReason(baseline({ freight: "TEST-ONLY", sku: "SKU-UNUSED" }), profile())).toBeNull();
  });
  it("refuses a supplier cost whose own source is marked as test data", () => {
    expect(testValueIssueReason(baseline({ cost: "TEST-ONLY supplier quote" }), profile())).toMatch(/supplier cost/);
    expect(testValueIssueReason(baseline({ cost: "Quote after site pressure test" }), profile())).toBeNull();
  });
  it("refuses evidently test company details", () => {
    for (const p of [{ legalName: "Test Company (Pty) Ltd" }, { brandName: "NewQuip (TEST)" }]) expect(testValueIssueReason(baseline(), profile(p))).toMatch(/name/);
    for (const email of ["sales@example.com", "a@b.invalid", "test@fictional.co.za"]) expect(testValueIssueReason(baseline(), profile({ email }))).toMatch(/email/);
    expect(testValueIssueReason(baseline(), profile({ termsAndConditions: "These are test terms for the walkthrough." }))).toMatch(/terms/);
  });
});
