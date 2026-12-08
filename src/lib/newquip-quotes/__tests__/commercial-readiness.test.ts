import { describe, expect, it } from "vitest";
import { UAT_PROVISIONAL_REASON } from "@/newquip/grower/uat-provisional-basis";
import type { CompanyProfile } from "../company-profile";
import { classifyReadiness, customerDocumentRefusal, type ReadinessBasis, type ReadinessInput } from "../commercial-readiness";

const profile: CompanyProfile = { brandName: "Fictional Feed", legalName: "Fictional Feed (Pty) Ltd", registrationNumber: "2099/000123/07", vatNumber: "4999000123", addressLines: ["12 Imaginary Road", "Exampleton"], phone: "+27 11 555 0199", email: "q@fictional.co.za", website: "", validityDays: 30,
  paymentTerms: "Invoices are payable within 7 days of the invoice date.", deliveryInstallationConditions: "Delivery is to the site address stated on the quotation.", termsAndConditions: "Standard terms apply to every quotation issued.", acceptanceInstructions: "Sign and return the acceptance page to accept." };
const basis = (o: { freight?: unknown; fx?: unknown; currency?: string; charges?: Record<string, number | null>; door?: { pricedBy: string; note: string; unit: number } | null; enabled?: boolean } = {}): ReadinessBasis => ({
  lines: [
    { itemKey: "feeder", sku: "SKU-A", pricedBy: "price_source", note: "", quantity: 1, unitPriceExVat: 10 },
    ...(o.door ? [{ itemKey: "pvc_door", sku: null, pricedBy: o.door.pricedBy, note: o.door.note, quantity: 2, unitPriceExVat: o.door.unit }] : []),
  ],
  charges: o.charges ?? { delivery: 100, installation: 200 },
  pricing: { enabled: o.enabled ?? true, skus: { "SKU-A": { currency: o.currency ?? "ZAR", source: "Supplier quote", freight: o.freight === undefined ? { factorMicro: 1_100_000, source: "Carrier schedule" } : o.freight } }, fxQuotes: { USD: o.fx ?? { rateMicro: 18_000_000, source: "Bank rate" } }, forwardCover: {}, skuPriceOverrides: {} } as never,
});
const input = (o: Partial<ReadinessInput> = {}): ReadinessInput => ({ quoteId: "q1", basis: basis(), profile, approvals: [], ...o });
const statusOf = (i: ReadinessInput) => Object.fromEntries(classifyReadiness(i).map((x) => [x.key, x.status]));
const approveAll = (i: ReadinessInput) => classifyReadiness(i).filter((x) => x.status === "provisional").map((x) => ({ item: x.key, values: x.values, by: "m@x", at: "2026-12-01T00:00:00Z" }));

describe("commercial readiness classification", () => {
  it("values with no recorded Manager approval are Provisional, never Approved; absent uses are Not applicable", () => {
    expect(statusOf(input())).toEqual({ freight: "provisional", fx: "not_applicable", services: "provisional", door: "not_applicable", company: "provisional" });
  });
  it("legacy pricing records no freight or rate", () => {
    expect(statusOf(input({ basis: basis({ enabled: false }) }))).toMatchObject({ freight: "not_applicable", fx: "not_applicable" });
  });
  it("Missing", () => {
    expect(statusOf(input({ basis: basis({ freight: null }) })).freight).toBe("missing");
    expect(statusOf(input({ basis: basis({ currency: "EUR" }) })).fx).toBe("missing");
    expect(statusOf(input({ basis: basis({ charges: { delivery: 1 } }) })).services).toBe("missing");
    expect(statusOf(input({ profile: { ...profile, vatNumber: "" } })).company).toBe("missing");
    expect(statusOf(input({ profile: null })).company).toBe("missing");
  });
  it("Test", () => {
    expect(statusOf(input({ basis: basis({ freight: { factorMicro: 1, source: "TEST-ONLY" } }) })).freight).toBe("test");
    expect(statusOf(input({ basis: basis({ currency: "USD", fx: { rateMicro: 1, source: "TEST-ONLY" } }) })).fx).toBe("test");
    expect(statusOf(input({ basis: basis({ door: { pricedBy: "budget_rate", note: UAT_PROVISIONAL_REASON, unit: 5 } }) })).door).toBe("test");
    expect(statusOf(input({ profile: { ...profile, termsAndConditions: "test" } })).company).toBe("test");
  });
  it("a door priced by hand is not an allowance; a Budget allowance is Provisional", () => {
    expect(statusOf(input({ basis: basis({ door: { pricedBy: "estimator_resolution", note: "", unit: 5 } }) })).door).toBe("not_applicable");
    expect(statusOf(input({ basis: basis({ door: { pricedBy: "budget_rate", note: "Budget allowance (A)", unit: 5 } }) })).door).toBe("provisional");
  });
  it("Approved comes only from a record of exactly these values; any change reverts", () => {
    const approvals = approveAll(input());
    expect(statusOf(input({ approvals }))).toMatchObject({ freight: "approved", services: "approved", company: "approved" });
    expect(statusOf(input({ approvals, basis: basis({ freight: { factorMicro: 1_200_000, source: "Carrier schedule" } }) })).freight).toBe("provisional");
    expect(statusOf(input({ approvals, basis: basis({ charges: { delivery: 101, installation: 200 } }) })).services).toBe("provisional");
    expect(statusOf(input({ approvals, profile: { ...profile, paymentTerms: "Invoices are payable within 30 days of invoice." } })).company).toBe("provisional");
    expect(statusOf(input({ approvals, quoteId: "q2" }))).toMatchObject({ services: "provisional", company: "approved" });
  });
  it("an approval never overrides Test or Missing", () => {
    const i = input({ basis: basis({ freight: { factorMicro: 1_100_000, source: "TEST-ONLY" } }), approvals: approveAll(input()) });
    expect(statusOf(i).freight).toBe("test");
  });
  it("refusal names the items and what a Manager must do; null when all approved; demonstration wording needs no approval", () => {
    expect(customerDocumentRefusal(input())).toMatch(/Freight.*Delivery.*Company details.*Manager.*Commercial readiness.*Approve/s);
    expect(customerDocumentRefusal(input({ approvals: approveAll(input()) }))).toBeNull();
    expect(customerDocumentRefusal(input({ demonstration: true }))).toBeNull();
    expect(customerDocumentRefusal(input({ demonstration: true, basis: basis({ freight: { factorMicro: 1, source: "TEST-ONLY" } }) }))).toMatch(/freight/);
  });
});
