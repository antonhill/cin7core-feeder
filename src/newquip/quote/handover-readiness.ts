// CUSTOMER & HANDOVER READINESS (pure). The first unmet prerequisite before a final quotation can be generated, in plain words, with the phase that fixes it. The same wording
// is shown to every login that can open the phase (Rep, Estimator, Manager): it describes the quotation, not the viewer. Presentation only: it reads existing state and decides nothing.

export type ReadinessQuoteState = "REP_DRAFT" | "ESTIMATOR_REVIEW" | "MANAGER_APPROVED_FINAL";
export interface HandoverReadinessInput {
  state: ReadinessQuoteState | string;
  /** The Estimator's sign-off matches the current draft. */
  signedOff: boolean;
  /** Manager-approved final (state MANAGER_APPROVED_FINAL). */
  final: boolean;
}
export type HandoverReadinessStep = "submit" | "review" | "approve";
export interface HandoverReadiness {
  /** True once the quotation is Manager-approved: generation is then governed by the document blockers, not by this helper. */
  ready: boolean;
  step: HandoverReadinessStep | null;
  /** Plain-words statement of the first unmet prerequisite (empty when ready). */
  message: string;
  /** The phase (1-3) that resolves it, and the label of the link to it. */
  goPhase: 1 | 2 | 3 | null;
  goLabel: string | null;
}

export function handoverReadiness(i: HandoverReadinessInput): HandoverReadiness {
  if (i.final || i.state === "MANAGER_APPROVED_FINAL") return { ready: true, step: null, message: "", goPhase: null, goLabel: null };
  if (i.state === "REP_DRAFT") return { ready: false, step: "submit", message: "Waiting for the Rep to submit the quotation", goPhase: 1, goLabel: "Go to Configure & Submit" };
  if (!i.signedOff) return { ready: false, step: "review", message: "Waiting for Estimator review and sign-off", goPhase: 2, goLabel: "Go to Cost & Verify" };
  return { ready: false, step: "approve", message: "Waiting for Manager approval", goPhase: 3, goLabel: "Go to Approve or Return" };
}
