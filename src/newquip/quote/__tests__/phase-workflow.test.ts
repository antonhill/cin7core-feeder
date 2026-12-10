import { describe, expect, it } from "vitest";
import { computeStages, type CommercialState, type StageInput } from "../stages";
import { phaseWorkflow } from "../phase-workflow";

const base: StageInput = { state: "REP_DRAFT", revision: 1, ready: false, customerSelected: true, confirmed: false, signedOff: false, commercial: "NOT_APPROVED", hasDocument: false, requiresAcceptance: true, projectLinked: false };
const run = (o: Partial<StageInput>) => { const i = { ...base, ...o }; return phaseWorkflow(computeStages(i), i); };
const texts = (o: Partial<StageInput>) => run(o).map((p) => p.statusText);
const turn = (o: Partial<StageInput>) => run(o).filter((p) => p.awaiting).map((p) => p.id);
const final = (c: CommercialState, o: Partial<StageInput> = {}) => ({ state: "MANAGER_APPROVED_FINAL" as const, signedOff: true, commercial: c, ...o });

describe("phaseWorkflow: the same plain wording for every login", () => {
  it("Rep draft not ready: In progress, later phases never look ready", () => {
    expect(texts({})).toEqual(["In progress", "Waiting for submission", "Not started", "Waiting for approval"]);
    expect(turn({})).toEqual([1]);
  });
  it("Rep draft ready: Ready for Rep submission; Phase 2 is still only waiting", () => {
    expect(texts({ ready: true })).toEqual(["Ready for Rep submission", "Waiting for submission", "Not started", "Waiting for approval"]);
    expect(texts({ ready: true }).join("|")).not.toMatch(/Awaiting action|Ready$/);
  });
  it("returned to the Rep (revision 2): Returned to Rep, Rep's turn", () => {
    expect(texts({ revision: 2, ready: true })[0]).toBe("Returned to Rep");
    expect(texts({ revision: 2 })[1]).toBe("Waiting for submission");
    expect(turn({ revision: 2 })).toEqual([1]);
  });
  it("Estimator review, unsigned", () => {
    expect(texts({ state: "ESTIMATOR_REVIEW", ready: true })).toEqual(["Complete", "Awaiting Estimator review", "Waiting for Estimator sign-off", "Waiting for approval"]);
    expect(turn({ state: "ESTIMATOR_REVIEW", ready: true })).toEqual([2]);
  });
  it("Estimator review, signed off", () => {
    expect(texts({ state: "ESTIMATOR_REVIEW", ready: true, signedOff: true })).toEqual(["Complete", "Complete", "Awaiting Manager decision", "Waiting for approval"]);
    expect(turn({ state: "ESTIMATOR_REVIEW", ready: true, signedOff: true })).toEqual([3]);
  });
  describe("Manager approved: Phase 4 follows the customer journey", () => {
    const p4 = (c: CommercialState, o: Partial<StageInput> = {}) => run(final(c, o))[3];
    it("phases 1-3 complete", () => expect(texts(final("APPROVED_INTERNALLY")).slice(0, 3)).toEqual(["Complete", "Complete", "Complete"]));
    it("no document -> Final quotation required", () => expect(p4("APPROVED_INTERNALLY")).toEqual({ id: 4, statusText: "Final quotation required", awaiting: true }));
    it("document, not sent -> Ready to send", () => expect(p4("APPROVED_INTERNALLY", { hasDocument: true }).statusText).toBe("Ready to send"));
    it("Awaiting customer response only after a recorded send", () => {
      expect(p4("SENT_TO_CUSTOMER", { hasDocument: true }).statusText).toBe("Awaiting customer response");
      expect(p4("APPROVED_INTERNALLY", { hasDocument: true }).statusText).not.toBe("Awaiting customer response");
    });
    it("acceptance pending verification", () => {
      expect(p4("ACCEPTANCE_PENDING_VERIFICATION", { hasDocument: true }).statusText).toBe("Verify customer acceptance");
      expect(p4("ACCEPTANCE_PENDING_VERIFICATION", { hasDocument: true, evidenceNeeded: true }).statusText).toBe("Customer acceptance needs evidence");
    });
    it("declined / changes requested / rejected", () => {
      expect(p4("CUSTOMER_DECLINED", { hasDocument: true }).statusText).toBe("Customer response: declined");
      expect(p4("CHANGES_REQUESTED", { hasDocument: true }).statusText).toBe("Customer response: changes requested");
      expect(p4("ACCEPTANCE_REJECTED", { hasDocument: true }).statusText).toBe("Customer response: rejected");
    });
    it("accepted, project not yet created -> still Phase 4's turn", () => expect(p4("CUSTOMER_ACCEPTED", { hasDocument: true })).toEqual({ id: 4, statusText: "Ready to create project", awaiting: true }));
    it("project linked -> Project created, nobody's turn", () => {
      expect(p4("CUSTOMER_ACCEPTED", { hasDocument: true, projectLinked: true })).toEqual({ id: 4, statusText: "Project created", awaiting: false });
      expect(turn(final("CUSTOMER_ACCEPTED", { hasDocument: true, projectLinked: true }))).toEqual([]);
    });
  });
});
