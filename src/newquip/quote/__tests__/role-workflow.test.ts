import { describe, expect, it } from "vitest";
import { roleWorkflow } from "../role-workflow";

const base = { revision: 1, signedOff: false, phase4Text: "", projectLinked: false };
const rep = { rep: true, estimator: false, manager: false };
const est = { rep: false, estimator: true, manager: false };
const mgr = { rep: false, estimator: false, manager: true };

describe("roleWorkflow: the same status for every login, the action only for the owner", () => {
  it("shows the same where/owner to all roles and a waiting state to the others", () => {
    const r = roleWorkflow({ ...base, state: "ESTIMATOR_REVIEW", roles: rep });
    const e = roleWorkflow({ ...base, state: "ESTIMATOR_REVIEW", roles: est });
    const m = roleWorkflow({ ...base, state: "ESTIMATOR_REVIEW", roles: mgr });
    expect([r.where, m.where]).toEqual([e.where, e.where]);
    expect(e.owner).toBe("Estimator"); expect(e.mine).toBe(true); expect(e.youCan).toMatch(/Cost & Verify/);
    expect(r.mine).toBe(false); expect(r.youCan).toMatch(/^Nothing for you to do/);
    expect(m.mine).toBe(false);
  });
  it("hands to the Manager once signed off", () => {
    const m = roleWorkflow({ ...base, state: "ESTIMATOR_REVIEW", signedOff: true, roles: mgr });
    expect(m.where).toMatch(/With the Manager/); expect(m.mine).toBe(true); expect(m.youCan).toMatch(/Approve/);
  });
  it("says a returned draft is returned and names the exact-total confirmation", () => {
    const r = roleWorkflow({ ...base, state: "REP_DRAFT", revision: 3, roles: rep });
    expect(r.where).toMatch(/Returned to the Rep \(revision 3\)/); expect(r.youCan).toMatch(/exact revised total/);
  });
  it("only says Awaiting customer response from the Phase 4 wording and ready to send before it", () => {
    expect(roleWorkflow({ ...base, state: "MANAGER_APPROVED_FINAL", phase4Text: "Ready to send", roles: rep }).where).toBe("Ready to send");
    const w = roleWorkflow({ ...base, state: "MANAGER_APPROVED_FINAL", phase4Text: "Awaiting customer response", roles: est });
    expect(w.where).toBe("Awaiting customer response"); expect(w.mine).toBe(false);
  });
  it("hands the accepted quotation to the Manager for the Project", () => {
    expect(roleWorkflow({ ...base, state: "MANAGER_APPROVED_FINAL", phase4Text: "Ready to create project", roles: mgr }).youCan).toMatch(/Create the Project/);
  });
});
