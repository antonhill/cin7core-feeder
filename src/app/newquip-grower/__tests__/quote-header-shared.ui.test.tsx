// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { PhaseHeader } from "../[id]/PhaseHeader";
import { WorkspaceHeader } from "../[id]/WorkspaceParts";

const summary = { totalLabel: "PARTIAL TOTAL, EX VAT", totalKind: "partial", totalExVat: 100, confirmedCents: null } as never;

describe("one shared quotation header", () => {
  it("the phase header and the Estimator workspace header render the same structure: one top-right Details and history button, reference · site, customer and status", () => {
    const a = render(<PhaseHeader name="Site" reference="NQ-Q-1 rev 1" customer="Farm" rooms={2} basis="Project pricing" status="With the Estimator" figures={[]} />);
    const phase = a.container.querySelector("header")!;
    expect(screen.getAllByText("Details and history")).toHaveLength(1);
    const phaseClass = phase.className; const phaseSummary = phase.querySelector("summary")!.className;
    expect(phase.querySelector("h2")!.textContent).toBe("NQ-Q-1 rev 1 · Site");
    a.unmount();
    const b = render(<WorkspaceHeader name="Site" reference="NQ-Q-1 rev 1" customer="Farm" rooms={2} basis="Project pricing" stageLabel="With the Estimator" summary={summary} outstanding={0} />);
    const ws = b.container.querySelector("header")!;
    expect(screen.getAllByText("Details and history")).toHaveLength(1);
    expect(ws.className).toBe(phaseClass);
    expect(ws.querySelector("summary")!.className).toBe(phaseSummary);
    expect(ws.querySelector("h2")!.textContent).toBe("NQ-Q-1 rev 1 · Site");
    expect(ws.querySelector("details")!.hasAttribute("open")).toBe(false);
  });
});
