"use client";

import type { StageId, StageView } from "@/newquip/quote/stages";
import { navPresentation, type NavViewer } from "@/newquip/quote/stage-nav-model";
import { PHASE_STAGES, phaseOfStage, phaseViews } from "@/newquip/quote/phases";
import { ConnectedRail } from "@/components/ui/ConnectedRail";

// The four quotation phases as the shared connected step rail (components/ui/ConnectedRail), the same on the Rep, Estimator and Manager screens. Same data and handlers as StageNav (phases.ts / stage-nav-model.ts):
// selecting a phase only changes what is shown; every action is still authorised on the server. The phase being viewed is filled; the phase that is awaiting action is underlined in amber with its status as text.
export function PhaseStepper({ stages, current, viewing, onSelect, previewable = [], viewer }: { stages: StageView[]; current: StageId; viewing: StageId; onSelect: (id: StageId) => void; previewable?: readonly StageId[]; viewer: NavViewer }) {
  const phases = phaseViews(stages);
  const viewPhase = phaseOfStage(viewing);
  const curPhase = phaseOfStage(current);
  return (
    <ConnectedRail
      ariaLabel="Quotation phases"
      testId="phase-stepper"
      segments={phases.map((p) => {
        const st = stages.find((s) => s.id === p.stageId);
        const pr = st ? navPresentation(st, previewable.includes(p.stageId), viewer) : null;
        const chip = pr ? (pr.chip.startsWith("Rep preparation complete") ? "Complete" : pr.chip) : undefined;
        return { id: String(p.id), number: p.id, label: p.label, status: chip, awaiting: p.id === curPhase && st?.status !== "COMPLETE", viewing: p.id === viewPhase, state: st?.status === "COMPLETE" ? "complete" as const : "default" as const, onSelect: () => onSelect(p.stageId), data: { phase: p.id, stage: p.stageId } };
      })}
      extra={viewPhase === 4 ? <span className="sr-only">{PHASE_STAGES[4].length} customer and handover steps</span> : undefined}
    />
  );
}
