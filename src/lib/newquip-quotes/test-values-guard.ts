// Pure. Reasons a REAL customer quotation must not be issued because it rests on test data. Reads the sealed baseline and the company details; changes and calculates nothing.
// The explicit UAT test path (watermarked, content.testOnly) does not call this.
import type { AcceptedBaseline } from "@/newquip/quote/baseline";
import { UAT_PROVISIONAL_REASON } from "@/newquip/grower/uat-provisional-basis";
import type { CompanyProfile } from "./company-profile";

const TEST_SOURCE = /test[- ]only|test freight|not approved/i;
const TEST_COST = /test[- ]only|\btest (cost|price|data|value)\b/i;
// Deliberately narrow: "Test Valley Farms" is a real name and "test and commission the system" is real wording.
const TEST_NAME = /test[- ]only|\(test\)|\[test\]|\btest (company|business|profile|account)\b|\buat\b/i;
const TEST_TERMS = /test[- ]only|\btest (terms|wording|text|data|values?)\b|\b(dummy|placeholder) (terms|wording|text)\b|lorem ipsum/i;
const TEST_EMAIL = /^test@|@(.+\.)?example\.(com|org|net)$|\.(invalid|test)$/i;

function testProfileReason(p: CompanyProfile): string | null {
  if (TEST_NAME.test(p.brandName) || TEST_NAME.test(p.legalName)) return "the company name is a test value";
  if (TEST_EMAIL.test(p.email.trim())) return "the company email is a test address";
  if ([p.paymentTerms, p.deliveryInstallationConditions, p.termsAndConditions, p.acceptanceInstructions].some((t) => TEST_TERMS.test(t))) return "the company terms contain test wording";
  return null;
}

/** What a document rests on: its priced lines and the supplier-pricing inputs. A sealed baseline and a Budget evaluation both supply it. */
export interface GuardBasis {
  lines: readonly { sku: string | null; pricedBy: string | null; note: string; components?: readonly { sku: string | null }[] }[];
  pricing: AcceptedBaseline["estimator"]["pricing"];
}

function testSources({ lines, pricing }: GuardBasis): { cost: string | null; freight: string | null; fx: string | null } {
  const found = { cost: null as string | null, freight: null as string | null, fx: null as string | null };
  if (!pricing?.enabled) return found;
  const used = new Set<string>();
  for (const l of lines) {
    if (l.pricedBy === "estimator_resolution" || l.pricedBy === "budget_rate") continue; // priced by hand or from an allowance, not from the supplier inputs
    for (const sku of [l.sku, ...(l.components ?? []).map((c) => c.sku)]) if (sku) used.add(sku);
  }
  for (const sku of used) {
    const s = pricing.skus[sku];
    if (!s || pricing.skuPriceOverrides?.[sku]) continue;
    if (TEST_COST.test(s.source ?? "")) found.cost ??= "a supplier cost used is marked as test data";
    if (TEST_SOURCE.test(s.freight?.source ?? "")) found.freight ??= "the freight used is marked as a test assumption";
    if (s.currency === "ZAR") continue;
    const cover = pricing.forwardCover?.[s.currency];
    const rateText = cover ? `${cover.reason} ${cover.reference ?? ""}` : pricing.fxQuotes?.[s.currency]?.source ?? "";
    if (TEST_SOURCE.test(rateText)) found.fx ??= `the ${s.currency} exchange rate used is marked as test data`;
  }
  return found;
}

/** The test-data findings by category (the same checks as testBasisReason). */
export function testFlags(basis: GuardBasis, profile: CompanyProfile | null) {
  return {
    allowance: basis.lines.some((l) => l.note === UAT_PROVISIONAL_REASON) ? "a priced line rests on a UAT provisional allowance, not an approved NewQuip price" : null,
    ...testSources(basis),
    company: profile ? testProfileReason(profile) : null,
  };
}

/** Why a customer document resting on this basis must not go out, or null. */
export function testBasisReason(basis: GuardBasis, profile: CompanyProfile): string | null {
  const f = testFlags(basis, profile);
  return f.allowance ?? f.cost ?? f.freight ?? f.fx ?? f.company;
}
/** The same for an approved quotation's sealed baseline. */
export const testValueIssueReason = (baseline: AcceptedBaseline, profile: CompanyProfile): string | null =>
  testBasisReason({ lines: baseline.commercial.lines, pricing: baseline.estimator?.pricing }, profile);
