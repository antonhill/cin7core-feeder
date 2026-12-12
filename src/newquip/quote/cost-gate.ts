import type { BudgetQuote } from "@/newquip/grower/quote-bridge";
import { buildPricingWorkspace } from "@/newquip/pricing/estimator/workspace-view";
import type { EstimatorPricing } from "@/newquip/pricing/estimator/types";
import { buildWorkspace, type NextActionKind } from "./estimator-workspace";

// WHO HOLDS COST & VERIFY, for every login (pure). The Estimator's workspace already works out the first unmet gate (open tasks, Rep items, evidence, the confirmed amount, then supplier-cost
// verification, then sign-off). The status strip must say the same thing the workspace does, and the Rep and the Manager must read the same answer the Estimator does. So the SERVER runs that same
// builder once and hands every role only this: the next-action kind and how many required supplier costs are still unverified. No cost, SKU, rate or margin travels in it, so it is safe in a Rep
// payload. It decides nothing and authorises nothing: sign-off and verification are still checked on the server by their own actions.

export interface CostGate {
  /** The workspace's next action (the first unmet gate). "verify_costs" / "wait_manager" mean verification is what stands between the quotation and sign-off. */
  next: NextActionKind;
  /** Required supplier costs (used by a current line) that are ENTERED but not yet independently verified: the Manager's to verify. Optional entries no current line uses are never counted. */
  awaiting: number;
  /** Required supplier costs a current line uses that have NOT been entered yet: the Estimator's to enter. */
  missing: number;
}

export function costGateOf(i: {
  state: string; revision: number; confirmedCents: number | null; signedOff: boolean;
  quoteType: string; pricing: EstimatorPricing | undefined; budget: BudgetQuote | null;
  confirmedPackages: readonly string[]; confirmedMappings: Readonly<Record<string, string | undefined>>; priceResolutionReasons?: Readonly<Record<string, string | undefined>>;
}): CostGate | null {
  if (i.state !== "ESTIMATOR_REVIEW" || !i.pricing?.enabled || !i.budget) return null;
  const view = buildPricingWorkspace({ quoteType: i.quoteType, pricing: i.pricing, budget: i.budget, originalTotalCents: null, originalCapturedAt: null });
  const ws = buildWorkspace({
    budget: i.budget, view,
    // canEdit / canReview only change the WORDING of the next action (an Estimator button versus a read-only line), never which gate is first, so the same answer holds for every viewer.
    facts: { state: i.state, revision: i.revision, confirmedCents: i.confirmedCents, signedOff: i.signedOff, canEdit: true, canReview: true, confirmedPackages: i.confirmedPackages, confirmedMappings: i.confirmedMappings, ...(i.priceResolutionReasons ? { priceResolutionReasons: i.priceResolutionReasons } : {}) },
  });
  return { next: ws.next.kind, awaiting: ws.costSplit.awaiting, missing: ws.costSplit.missing };
}

/** True when supplier-cost verification is the first thing standing in the way: the Manager acts next and the Estimator signs off afterwards. */
export const verificationIsNext = (g: CostGate | null | undefined): boolean => !!g && g.awaiting > 0 && g.missing === 0 && (g.next === "verify_costs" || g.next === "wait_manager");
/** True when the Estimator still has work of their own AND costs are waiting for a Manager: both tasks are open, each with its own owner. */
export const verificationAlongside = (g: CostGate | null | undefined): boolean => !!g && g.awaiting > 0 && (g.missing > 0 || g.next === "open_task" || g.next === "price_from_cin7" || g.next === "record_evidence" || g.next === "return_to_rep");
