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
    expect(r.mine).toBe(false); expect(r.youCan).toMatch(/^Nothing needed from you/);
    expect(e.stage).toBe("Cost & Verify"); expect([r.stage, m.stage]).toEqual(["Cost & Verify", "Cost & Verify"]);
    expect([r.status, e.status, m.status]).toEqual(["With the Estimator", "With the Estimator", "With the Estimator"]);
    expect(m.youCan).toBe("Waiting for Estimator sign-off.");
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
    expect(roleWorkflow({ ...base, state: "MANAGER_APPROVED_FINAL", phase4Text: "Ready to send", roles: rep }).where).toBe("Customer & Handover · Approved · ready to send");
    const w = roleWorkflow({ ...base, state: "MANAGER_APPROVED_FINAL", phase4Text: "Awaiting customer response", roles: est });
    expect(w.where).toMatch(/Sent · awaiting the customer/); expect(w.mine).toBe(false);
  });
  it("hands the accepted quotation to the Manager for the Project", () => {
    expect(roleWorkflow({ ...base, state: "MANAGER_APPROVED_FINAL", phase4Text: "Ready to create project", roles: mgr }).youCan).toMatch(/Create the Project/);
  });
  it("an approved quote with an open blocker reads the same for every login: not ready to send, owned by the blocker's owner", () => {
    const blocked = { owner: "Manager" as const, text: "The company details are still set to test values" };
    const [r, e, m] = [rep, est, mgr].map((roles) => roleWorkflow({ ...base, state: "MANAGER_APPROVED_FINAL", phase4Text: "Ready to send", blocked, roles }));
    expect([r.where, e.where, m.where]).toEqual(Array(3).fill("Customer & Handover · Approved · cannot be sent yet"));
    expect([r.owner, e.owner, m.owner]).toEqual(["Manager", "Manager", "Manager"]);
    expect(m.mine).toBe(true); expect(m.youCan).toMatch(/Resolve it: The company details/);
    expect(r.mine).toBe(false); expect(r.youCan).toMatch(/^Nothing needed from you\. A Manager has to resolve it/);
  });
  it("a returned quote names who returned it and the reason, and what the Rep must do", () => {
    const r = roleWorkflow({ ...base, state: "REP_DRAFT", revision: 2, roles: rep, returnedBy: "estimator@x.co", returnReason: "Total changed" });
    expect(r.ownerLine).toMatch(/Returned by estimator@x\.co/); expect(r.youCan).toMatch(/Reason given: “Total changed”/); expect(r.youCan).toMatch(/exact revised total/);
    const e = roleWorkflow({ ...base, state: "REP_DRAFT", revision: 2, roles: est });
    expect(e.youCan).toMatch(/^Nothing needed from you\. The Rep corrects it/);
  });
  it("gives the Estimator their specific task, and a Manager the verification only when it genuinely belongs to them", () => {
    expect(roleWorkflow({ ...base, state: "ESTIMATOR_REVIEW", roles: est, estimatorTask: "Enter supplier cost for Bulk feed tank" }).youCan).toBe("Enter supplier cost for Bulk feed tank.");
    const v = roleWorkflow({ ...base, state: "ESTIMATOR_REVIEW", roles: mgr, managerVerifies: "Verify 3 supplier costs below." });
    expect(v.mine).toBe(true); expect(v.youCan).toBe("Verify 3 supplier costs below."); expect(v.status).toBe("With the Estimator");
  });
});
