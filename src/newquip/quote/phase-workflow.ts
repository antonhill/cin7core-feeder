import type { CommercialState, StageInput, StageView } from "./stages";
import { PHASE_IDS, phaseViews, type PhaseId } from "./phases";

// THE REAL WORKFLOW STATE OF EACH OF THE FOUR PHASES, AS PLAIN TEXT (pure presentation). The same for every login: it is NOT viewer-relative, so a Rep, an Estimator and a Manager looking at the
// same quotation read the same rail. `awaiting` says whose turn it is (the phase that gets the amber underline). A later phase never implies it is ready for action: until its turn comes it says
// "Waiting for ...". Derived from the existing stage views and the quotation's workflow facts; nothing here authorises anything and computeStages is unchanged.

export interface PhaseWorkflowInput extends Pick<StageInput, "state" | "revision" | "signedOff" | "hasDocument"> {
  commercial?: CommercialState | null;
  projectLinked?: boolean;
  evidenceNeeded?: boolean;
}
export interface PhaseWorkflow { id: PhaseId; statusText: string; awaiting: boolean }

const loading = (s: StageView | undefined) => s?.status === "LOADING";

function phase4(stages: readonly StageView[], i: PhaseWorkflowInput): { statusText: string; awaiting: boolean } {
  const rep = phaseViews(stages)[3].stageId;
  const st = stages.find((s) => s.id === rep);
  if (loading(st)) return { statusText: "Loading…", awaiting: !i.projectLinked };
  if (i.projectLinked || stages.find((s) => s.id === 6)?.status === "COMPLETE") return { statusText: "Project created", awaiting: false };
  const c = i.commercial ?? null;
  if (rep === 4) {
    if (st?.status === "NOT_REQUIRED") return { statusText: i.hasDocument ? "Ready to send" : "Ready to create project", awaiting: true };
    return { statusText: i.hasDocument ? "Ready to send" : "Final quotation required", awaiting: true };
  }
  if (rep === 5) {
    if (c === "ACCEPTANCE_PENDING_VERIFICATION") return { statusText: i.evidenceNeeded ? "Customer acceptance needs evidence" : "Verify customer acceptance", awaiting: true };
    if (c === "CUSTOMER_DECLINED") return { statusText: "Customer response: declined", awaiting: true };
    if (c === "CHANGES_REQUESTED") return { statusText: "Customer response: changes requested", awaiting: true };
    if (c === "ACCEPTANCE_REJECTED") return { statusText: "Customer response: rejected", awaiting: true };
    if (c === "SENT_TO_CUSTOMER") return { statusText: "Awaiting customer response", awaiting: true };
    return { statusText: i.hasDocument ? "Ready to send" : "Final quotation required", awaiting: true };
  }
  // Stage 6 with no Project yet: the accepted quotation is waiting for its Project.
  return { statusText: "Ready to create project", awaiting: true };
}

export function phaseWorkflow(stages: readonly StageView[], i: PhaseWorkflowInput): PhaseWorkflow[] {
  const out = (t: [string, boolean][]): PhaseWorkflow[] => PHASE_IDS.map((id, n) => ({ id, statusText: t[n][0], awaiting: t[n][1] }));
  const s1 = stages.find((s) => s.id === 1);
  if (i.state === "REP_DRAFT") {
    const first = s1?.status === "RETURNED" ? "Returned to Rep" : s1?.status === "COMPLETE" ? "Ready for Rep submission" : "In progress";
    return out([[first, true], ["Waiting for submission", false], ["Not started", false], ["Waiting for approval", false]]);
  }
  if (i.state === "ESTIMATOR_REVIEW") {
    return i.signedOff
      ? out([["Complete", false], ["Complete", false], ["Awaiting Manager decision", true], ["Waiting for approval", false]])
      : out([["Complete", false], ["Awaiting Estimator review", true], ["Waiting for Estimator sign-off", false], ["Waiting for approval", false]]);
  }
  const p4 = phase4(stages, i);
  return out([["Complete", false], ["Complete", false], ["Complete", false], [p4.statusText, p4.awaiting]]);
}
