// COMMERCIAL READINESS (pure; no I/O). ONE classification of the commercial inputs a customer document rests on, and ONE validation used by every real customer-document path.
// It reads the figures already on the quotation and the company details; it changes, defaults and calculates nothing.
// "Approved" comes ONLY from a stored Manager approval of exactly these values (a fingerprint per value): change a value and it is no longer approved.
import { hashOf, type AcceptedBaseline } from "@/newquip/quote/baseline";
import { UAT_PROVISIONAL_REASON } from "@/newquip/grower/uat-provisional-basis";
import { profileProblems, type CompanyProfile } from "./company-profile";
import { testFlags, testBasisReason, type GuardBasis } from "./test-values-guard";

export const READINESS_KEYS = ["freight", "fx", "services", "door", "company"] as const;
export type ReadinessKey = (typeof READINESS_KEYS)[number];
export type ReadinessStatus = "missing" | "test" | "provisional" | "approved" | "not_applicable";
export const READINESS_LABELS: Record<ReadinessKey, string> = { freight: "Freight", fx: "Exchange rates", services: "Delivery, installation, commissioning", door: "Door allowance", company: "Company details and terms" };
export const STATUS_LABELS: Record<ReadinessStatus, string> = { missing: "Missing", test: "Test", provisional: "Provisional", approved: "Approved", not_applicable: "Not applicable" };

export interface ApprovalRecord { item: ReadinessKey; values: string[]; by: string; at: string; ownerEmail?: string | null; quoteRef?: string }
export interface ReadinessBasis {
  lines: ReadonlyArray<GuardBasis["lines"][number] & { itemKey: string; quantity: number | null; unitPriceExVat: number | null }>;
  /** Rand amounts as entered by a person. */
  charges: Partial<Record<string, number | null>>;
  pricing: GuardBasis["pricing"];
}
export interface ReadinessInput {
  quoteId: string; basis: ReadinessBasis; profile: CompanyProfile | null; approvals: readonly ApprovalRecord[];
  /** The document carries the designated demonstration wording (demo-terms.ts): it is not a commercial quotation, so it needs no approval. The test-data guard still applies. */
  demonstration?: boolean;
}
export interface ReadinessItem { key: ReadinessKey; label: string; status: ReadinessStatus; /** fingerprints of the values a Manager would approve */ values: string[] }

export const basisOfBaseline = (b: AcceptedBaseline): ReadinessBasis => ({ lines: b.commercial.lines, charges: b.estimator?.charges ?? {}, pricing: b.estimator?.pricing });

const PROFILE_FIELDS: ReadonlyArray<keyof CompanyProfile> = ["brandName", "legalName", "registrationNumber", "vatNumber", "addressLines", "phone", "email", "website", "validityDays", "paymentTerms", "deliveryInstallationConditions", "termsAndConditions", "acceptanceInstructions"];
const fp = (v: unknown) => hashOf(v).slice(0, 24);
type Found = { status: "missing" | "test" | "not_applicable" } | { status: "values"; values: string[] };
const NA: Found = { status: "not_applicable" };

/** Supplier SKUs whose own supplier cost (not a hand price, allowance or override) feeds the document. */
function usedSupplierSkus({ lines, pricing }: ReadinessBasis) {
  if (!pricing?.enabled) return [];
  const used = new Set<string>();
  for (const l of lines) {
    if (l.pricedBy === "estimator_resolution" || l.pricedBy === "budget_rate") continue;
    for (const sku of [l.sku, ...(l.components ?? []).map((c) => c.sku)]) if (sku) used.add(sku);
  }
  return [...used].sort().flatMap((sku) => (pricing.skus[sku] && !pricing.skuPriceOverrides?.[sku] ? [pricing.skus[sku]!] : []));
}
function freightOf(b: ReadinessBasis): Found {
  const skus = usedSupplierSkus(b);
  if (!skus.length) return NA;
  if (skus.some((s) => !s.freight)) return { status: "missing" };
  return { status: "values", values: [...new Set(skus.map((s) => fp(["freight", s.freight!.factorMicro, s.freight!.addOnCents ?? 0])))] };
}
function fxOf(b: ReadinessBasis): Found {
  const currencies = [...new Set(usedSupplierSkus(b).map((s) => s.currency).filter((c) => c !== "ZAR"))];
  if (!currencies.length) return NA;
  const rates = currencies.map((c) => [c, (b.pricing!.forwardCover?.[c] ?? b.pricing!.fxQuotes?.[c])?.rateMicro] as const);
  if (rates.some(([, r]) => !r)) return { status: "missing" };
  return { status: "values", values: rates.map(([c, r]) => fp(["fx", c, r])) };
}
function servicesOf(b: ReadinessBasis, quoteId: string): Found {
  const entered = (k: string) => (typeof b.charges[k] === "number" ? (b.charges[k] as number) : null);
  if (entered("delivery") === null || entered("installation") === null) return { status: "missing" };
  return { status: "values", values: [fp(["services", quoteId, entered("delivery"), entered("installation"), entered("commissioning"), entered("concrete_slat_delivery")])] };
}
function doorOf(b: ReadinessBasis, quoteId: string): Found {
  const doors = b.lines.filter((l) => l.itemKey === "pvc_door" && l.pricedBy === "budget_rate");
  if (!doors.length) return NA;
  if (doors.some((l) => l.note === UAT_PROVISIONAL_REASON)) return { status: "test" };
  return { status: "values", values: doors.map((l) => fp(["door", quoteId, l.quantity, l.unitPriceExVat, l.note])) };
}
function companyOf(p: CompanyProfile | null): Found {
  if (!p) return { status: "missing" };
  const problems = profileProblems(p);
  if (problems.some((x) => x.reason === "missing")) return { status: "missing" };
  if (problems.length || testFlags({ lines: [], pricing: undefined }, p).company) return { status: "test" };
  return { status: "values", values: [fp(["company", PROFILE_FIELDS.map((k) => p[k])])] };
}

export function classifyReadiness(i: ReadinessInput): ReadinessItem[] {
  const flags = testFlags(i.basis, null);
  const found: Record<ReadinessKey, Found> = {
    freight: flags.freight ? { status: "test" } : freightOf(i.basis),
    fx: flags.fx ? { status: "test" } : fxOf(i.basis),
    services: servicesOf(i.basis, i.quoteId),
    door: doorOf(i.basis, i.quoteId),
    company: companyOf(i.profile),
  };
  return READINESS_KEYS.map((key) => {
    const f = found[key];
    if (f.status !== "values") return { key, label: READINESS_LABELS[key], status: f.status, values: [] };
    const approved = new Set(i.approvals.filter((a) => a.item === key).flatMap((a) => a.values));
    return { key, label: READINESS_LABELS[key], status: f.values.every((v) => approved.has(v)) ? "approved" : "provisional", values: f.values };
  });
}

export const readinessBlockers = (items: readonly ReadinessItem[]): ReadinessItem[] => items.filter((x) => x.status !== "approved" && x.status !== "not_applicable");

export function readinessRefusal(items: readonly ReadinessItem[]): string | null {
  const open = readinessBlockers(items);
  if (!open.length) return null;
  const fix = open.some((x) => x.status !== "provisional") ? " Missing or Test items must first be corrected (Commercial settings, Company details or the quotation's own figures)." : "";
  return `not commercially approved: ${open.map((x) => `${x.label} (${STATUS_LABELS[x.status]})`).join(", ")}. A Manager must open this quotation, check the Commercial readiness panel and choose Approve.${fix}`;
}

/** THE validation for a real customer document (never called for a watermarked testOnly one). The reason it must not go out, or null. */
export function customerDocumentRefusal(i: ReadinessInput): string | null {
  const test = i.profile ? testBasisReason(i.basis, i.profile) : null;
  if (test) return test;
  return i.demonstration ? null : readinessRefusal(classifyReadiness(i));
}
