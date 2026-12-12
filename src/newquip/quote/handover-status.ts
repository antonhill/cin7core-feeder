// CUSTOMER & HANDOVER STATUS (pure). Turns the EXISTING commercial-readiness classification (lib/newquip-quotes/commercial-readiness.ts) and the existing document blockers into what a
// person can act on: whether the final quotation can be generated or sent, each real blocker ONCE with who owns it and where it is resolved. It classifies nothing itself: the
// statuses (approved / provisional / test / missing / not applicable) and the demonstration rule come from the server's readiness view, unchanged.
import type { ReadinessKey, ReadinessStatus } from "@/lib/newquip-quotes/commercial-readiness";

export type BlockerOwner = "Manager" | "Estimator" | "Rep";
export type BlockerWhere = { kind: "company" } | { kind: "phase"; phase: 1 | 2 | 3; label: string } | { kind: "approve" } | null;
export interface HandoverBlocker {
  id: string;
  /** "blocker" stops the final quotation; "warning" is shown but does not (a provisional value on a quotation that carries the designated demonstration wording). */
  severity: "blocker" | "warning";
  text: string;
  owner: BlockerOwner;
  /** The next step, in words, naming who takes it. */
  next: string;
  where: BlockerWhere;
  /** Optional extra detail (for example which company fields are wrong). */
  detail?: string;
}
export interface HandoverView { blockers: HandoverBlocker[]; warnings: HandoverBlocker[]; /** Present only for a Manager signed in as themselves: exactly the provisional values the approve action takes. */ approvable: Array<{ key: ReadinessKey; values: string[] }> }

export interface ReadinessRowLike { key: ReadinessKey; status: ReadinessStatus; values: readonly string[] }

const COST_KEYS: ReadonlySet<ReadinessKey> = new Set(["freight", "fx", "door"]);
const costPhase: BlockerWhere = { kind: "phase", phase: 2, label: "Go to Cost & Verify" };

function describe(key: ReadinessKey, status: ReadinessStatus): Omit<HandoverBlocker, "id" | "severity"> | null {
  if (status === "approved" || status === "not_applicable") return null;
  const approve = { owner: "Manager" as const, where: { kind: "approve" } as BlockerWhere };
  switch (key) {
    case "company":
      if (status === "test") return { text: "The company details are still set to test values", owner: "Manager", next: "A Manager replaces them with the real company details and terms in Settings, Company details.", where: { kind: "company" } };
      if (status === "missing") return { text: "The company details are incomplete", owner: "Manager", next: "A Manager completes them in Settings, Company details.", where: { kind: "company" } };
      return { text: "The company details and terms are entered but not yet approved", ...approve, next: "A Manager approves them." };
    case "services":
      if (status === "provisional") return { text: "Delivery, installation or commissioning charges are provisional and need confirmation", ...approve, next: "A Manager confirms these charges by approving them." };
      return { text: "Delivery and installation charges have not been entered", owner: "Estimator", next: "The Estimator enters them in Cost & Verify.", where: costPhase };
    case "freight":
      if (status === "provisional") return { text: "Freight on the supplier costs is entered but not yet approved", ...approve, next: "A Manager approves it." };
      return { text: status === "test" ? "Freight is still set to test values" : "Freight has not been entered for every supplier cost in use", owner: "Estimator", next: "The Estimator enters real freight in Cost & Verify; a Manager then approves it.", where: costPhase };
    case "fx":
      if (status === "provisional") return { text: "The exchange rates are entered but not yet approved", ...approve, next: "A Manager approves them." };
      return { text: status === "test" ? "The exchange rates are still set to test values" : "An exchange rate is missing for a supplier currency in use", owner: "Estimator", next: "The Estimator records the rate in Cost & Verify; a Manager then approves it.", where: costPhase };
    case "door":
      if (status === "provisional") return { text: "The door allowance is entered but not yet approved", ...approve, next: "A Manager approves it." };
      return { text: "The door allowance is still a placeholder", owner: "Estimator", next: "The Estimator sets the door allowance in Cost & Verify; a Manager then approves it.", where: costPhase };
  }
}

/**
 * The readiness rows as blockers and warnings. EXISTING rule: every row that is not Approved or Not applicable stops a real customer document, except that a quotation carrying the
 * designated demonstration wording needs no approval, so a Provisional row there is a warning (Test and Missing still block). A Rep is not shown supplier-cost inputs (freight, exchange
 * rates, door allowance): they collapse into ONE neutral line.
 */
export function readinessToBlockers(i: { rows: readonly ReadinessRowLike[]; demonstration: boolean; internalViewer: boolean }): { blockers: HandoverBlocker[]; warnings: HandoverBlocker[] } {
  const out: HandoverBlocker[] = [];
  const hidden: ReadinessRowLike[] = [];
  for (const r of i.rows) {
    if (!i.internalViewer && COST_KEYS.has(r.key)) { if (r.status !== "approved" && r.status !== "not_applicable") hidden.push(r); continue; }
    const d = describe(r.key, r.status);
    if (!d) continue;
    out.push({ id: r.key, severity: i.demonstration && r.status === "provisional" ? "warning" : "blocker", ...d });
  }
  if (hidden.length) {
    const blocking = hidden.filter((r) => !(i.demonstration && r.status === "provisional"));
    const needsEstimator = hidden.some((r) => r.status === "missing" || r.status === "test");
    out.push({ id: "pricing-inputs", severity: blocking.length ? "blocker" : "warning", text: "Pricing inputs behind this quotation are not yet confirmed", owner: needsEstimator ? "Estimator" : "Manager", next: needsEstimator ? "The Estimator completes them and a Manager approves them. Nothing for you to do." : "A Manager approves them. Nothing for you to do.", where: null });
  }
  return { blockers: out.filter((b) => b.severity === "blocker"), warnings: out.filter((b) => b.severity === "warning") };
}

export interface HandoverHeadlineInput { hasDocument: boolean; emailSent: boolean; accepted?: boolean; expired?: boolean; blockers: readonly HandoverBlocker[]; viewer: { rep: boolean; estimator: boolean; manager: boolean }; canSend: boolean }
export interface HandoverHeadline { text: string; tone: "success" | "warning" | "neutral"; /** Who acts next and what the signed-in person can do. */ next: string }

const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

export function handoverHeadline(i: HandoverHeadlineInput): HandoverHeadline {
  const owners = [...new Set(i.blockers.map((b) => b.owner))];
  const mine = i.blockers.filter((b) => (b.owner === "Manager" && i.viewer.manager) || (b.owner === "Estimator" && i.viewer.estimator) || (b.owner === "Rep" && i.viewer.rep));
  const n = i.blockers.length;
  if (i.accepted) return { text: "The customer has accepted the quotation", tone: "success", next: "Nothing further to send." };
  if (i.emailSent) return { text: "The final quotation has been sent to the customer", tone: "success", next: "Waiting for the customer's response." };
  if (n > 0) {
    const text = i.hasDocument ? `The final quotation can't be re-issued or sent as it stands: ${n} item${n === 1 ? "" : "s"} to resolve` : `The final quotation can't be generated yet: ${n} item${n === 1 ? "" : "s"} to resolve`;
    const others = owners.filter((o) => !mine.some((m) => m.owner === o));
    const next = mine.length > 0
      ? `You can resolve ${mine.length === n ? "all of these" : `${mine.length} of these`}${others.length ? `; ${list(others.map((o) => `the ${o}`))} must act on the rest` : ""}.`
      : `Waiting for ${list(owners.map((o) => `the ${o}`))}. Nothing here is yours to resolve${i.viewer.rep ? ", and you cannot send until it is" : ""}.`;
    return { text, tone: "warning", next };
  }
  if (i.hasDocument) {
    const exp = i.expired ? "It has expired: a Manager can extend its validity." : null;
    if (exp) return { text: "The final quotation has expired", tone: "warning", next: exp };
    return { text: "The final quotation is ready to send", tone: "success", next: i.viewer.rep && i.canSend ? "You can send it to the customer now." : "The Rep sends it to the customer." };
  }
  return { text: "The final quotation can be generated", tone: "success", next: i.viewer.rep || i.viewer.manager ? "You can generate it now." : "The Rep or a Manager generates it." };
}

/** The first open commercial blocker (not the customer-snapshot ones the Rep fixes in Configure) with its owner: what the quote-level status strip says is blocking the send. */
export function firstCommercialBlocker(h: Pick<HandoverView, "blockers"> | undefined | null): { owner: BlockerOwner; text: string } | null {
  const b = (h?.blockers ?? []).find((x) => !x.id.startsWith("customer:"));
  return b ? { owner: b.owner, text: b.text } : null;
}
