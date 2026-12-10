"use client";

import type { StageId, StageView } from "@/newquip/quote/stages";
import { PHASE_STAGES, phaseOfStage, phaseViews } from "@/newquip/quote/phases";
import { phaseWorkflow, type PhaseWorkflowInput } from "@/newquip/quote/phase-workflow";
import { ConnectedRail } from "@/components/ui/ConnectedRail";

// The four quotation phases as the shared connected step rail (components/ui/ConnectedRail), the same on the Rep, Estimator and Manager screens. Selecting a phase only changes what is shown; every
// action is still authorised on the server. The phase being viewed is filled navy; each phase shows the REAL workflow state as plain text (phase-workflow.ts: identical for every login, not
// viewer-relative) and the phase whose turn it is carries the amber underline.
export function PhaseStepper({ stages, viewing, onSelect, flow }: { stages: StageView[]; viewing: StageId; onSelect: (id: StageId) => void; flow: PhaseWorkflowInput }) {
  const phases = phaseViews(stages);
  const viewPhase = phaseOfStage(viewing);
  const wf = phaseWorkflow(stages, flow);
  return (
    <ConnectedRail
      ariaLabel="Quotation phases"
      testId="phase-stepper"
      segments={phases.map((p) => {
        const w = wf.find((x) => x.id === p.id)!;
        const done = w.statusText === "Complete" || w.statusText === "Project created";
        return { id: String(p.id), number: p.id, label: p.label, status: w.statusText, awaiting: w.awaiting, viewing: p.id === viewPhase, state: done ? "complete" as const : "default" as const, onSelect: () => onSelect(p.stageId), data: { phase: p.id, stage: p.stageId } };
      })}
      extra={viewPhase === 4 ? <span className="sr-only">{PHASE_STAGES[4].length} customer and handover steps</span> : undefined}
    />
  );
}
