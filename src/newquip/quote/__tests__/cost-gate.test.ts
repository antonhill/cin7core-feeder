import { describe, expect, it, vi } from "vitest";
import type { BridgeLine, BudgetQuote } from "@/newquip/grower/quote-bridge";
import type { EstimatorPricing } from "@/newquip/pricing/estimator";

// The server runs the Estimator workspace's own builder to say who holds Cost & Verify; only the supplier-cost view is stubbed here (its rows and the required/verified counts).
const view = vi.hoisted(() => ({ current: { rows: [] as unknown[], costs: { required: 0, verified: 0 }, totals: { margin: null } } }));
vi.mock("@/newquip/pricing/estimator/workspace-view", () => ({ buildPricingWorkspace: () => view.current }));

import { costGateOf, verificationAlongside, verificationIsNext } from "../cost-gate";

const line = (o: Partial<BridgeLine> & { itemKey: string; label: string }): BridgeLine => ({ status: "priced", reason: "", sku: "S1", quantity: 1, unitPrice: 100, revenueExTax: 100, estimatedCost: null, estimatedGP: null, marginPct: null, pricedBy: "price_source", ...o }) as BridgeLine;
const budget = (lines: BridgeLine[]): BudgetQuote => ({ lines, totals: { subtotalExTax: 100 }, incomplete: false, charges: [] }) as unknown as BudgetQuote;
const row = (sku: string, costState: string, used = true) => ({ sku, costState, status: costState === "missing" ? "no_input" : "priced", usedBy: used ? ["line"] : [], quantity: 1 });
const input = (o: Partial<Parameters<typeof costGateOf>[0]> = {}) => ({ state: "ESTIMATOR_REVIEW", revision: 2, confirmedCents: 10_000, signedOff: false, quoteType: "project", pricing: { enabled: true } as unknown as EstimatorPricing, budget: budget([line({ itemKey: "feeder", label: "A" })]), confirmedPackages: [], confirmedMappings: {}, ...o });

describe("costGateOf: the same answer for every login, counts only", () => {
  it("everything entered, amount confirmed, costs unverified: verification is next (the Manager's), counting only the costs a current line uses", () => {
    view.current = { rows: [row("S1", "unverified"), row("OLD", "unverified", false)], costs: { required: 1, verified: 0 }, totals: { margin: null } };
    const g = costGateOf(input());
    expect(g).toEqual({ next: "verify_costs", awaiting: 1, missing: 0 });
    expect(verificationIsNext(g)).toBe(true); expect(verificationAlongside(g)).toBe(false);
    expect(Object.keys(g!).sort()).toEqual(["awaiting", "missing", "next"]); // no cost, SKU or rate
  });
  it("25 required of 31 on the record: 25 awaiting, the 6 unused are never counted", () => {
    view.current = { rows: [], costs: { required: 25, verified: 0 }, totals: { margin: null } };
    expect(costGateOf(input())!.awaiting).toBe(25);
    view.current = { rows: [], costs: { required: 25, verified: 25 }, totals: { margin: null } };
    expect(costGateOf(input())).toMatchObject({ next: "sign_off", awaiting: 0 });
  });
  it("the amount differs from the Rep's confirmation: the Estimator returns it first, so verification is alongside, not next", () => {
    view.current = { rows: [row("S1", "unverified")], costs: { required: 1, verified: 0 }, totals: { margin: null } };
    const g = costGateOf(input({ confirmedCents: 5_000 }));
    expect(g).toEqual({ next: "return_to_rep", awaiting: 1, missing: 0 });
    expect(verificationIsNext(g)).toBe(false); expect(verificationAlongside(g)).toBe(true);
  });
  it("is absent outside Estimator review or without supplier pricing", () => {
    expect(costGateOf(input({ state: "REP_DRAFT" }))).toBeNull();
    expect(costGateOf(input({ pricing: undefined }))).toBeNull();
    expect(costGateOf(input({ state: "MANAGER_APPROVED_FINAL" }))).toBeNull();
  });
  it("a required cost that was never entered is the Estimator's (missing), apart from the 24 entered ones the Manager verifies", () => {
    const rows = [row("NEW", "missing"), ...Array.from({ length: 24 }, (_, i) => row(`S${i}`, "unverified")), row("OLD", "unverified", false)];
    view.current = { rows, costs: { required: 25, verified: 0 }, totals: { margin: null } };
    const manual = line({ itemKey: "feeder", label: "Manual line", pricedBy: "estimator_resolution", sku: "NEW" });
    const g = costGateOf(input({ budget: budget([manual]) }));
    expect(g).toMatchObject({ awaiting: 24, missing: 1, next: "open_task" });
    expect(verificationIsNext(g)).toBe(false); expect(verificationAlongside(g)).toBe(true);
  });
});
