// WHERE THE QUOTATION IS, WHO ACTS NEXT, AND WHAT THE SIGNED-IN PERSON CAN DO NOW (pure presentation). The first two are the same for every login (they come from the stored workflow state); only the
// third depends on who is looking. Nothing here authorises anything: every action is still re-checked on the server.

export type WorkflowOwner = "Rep" | "Estimator" | "Manager";
export interface RoleWorkflowInput {
  state: string;
  revision: number;
  signedOff: boolean;
  /** The Phase 4 wording from phaseWorkflow (e.g. "Ready to send", "Awaiting customer response"); only read once the quotation is approved. */
  phase4Text: string;
  projectLinked: boolean;
  roles: { rep: boolean; estimator: boolean; manager: boolean };
}
export interface RoleWorkflow {
  /** Where the quote is, in one line. */
  where: string;
  tone: "neutral" | "warn" | "ok";
  /** Who needs to act next (null once nothing is waiting). */
  owner: WorkflowOwner | null;
  ownerLine: string;
  /** True when the signed-in person holds the owning role. */
  mine: boolean;
  /** What the signed-in person can do now. */
  youCan: string;
}

const DO: Record<string, string> = {
  rep_draft: "Finish the five steps, confirm the exact customer total and submit it to the Estimator.",
  rep_returned: "Correct what was returned, confirm the exact revised total, then submit it again.",
  estimator: "Do the costing and verification in Cost & Verify, then sign off or return it to the Rep.",
  manager_decide: "Approve the quotation, or return it with a reason.",
  rep_send: "Generate the final quotation, check it and send it to the customer.",
  rep_response: "Record the customer's response when it arrives.",
  manager_project: "Create the Project from the accepted quotation.",
};

export function roleWorkflow(i: RoleWorkflowInput): RoleWorkflow {
  const has = (o: WorkflowOwner) => (o === "Rep" ? i.roles.rep : o === "Estimator" ? i.roles.estimator : i.roles.manager);
  const make = (where: string, tone: RoleWorkflow["tone"], owner: WorkflowOwner | null, ownerLine: string, act: string, watch: string): RoleWorkflow => {
    const mine = owner != null && has(owner);
    return { where, tone, owner, ownerLine, mine, youCan: mine ? act : watch };
  };
  if (i.state === "REP_DRAFT") {
    const returned = i.revision > 1;
    return make(returned ? `Returned to the Rep (revision ${i.revision})` : "With the Rep: being prepared", "warn", "Rep", "The Rep acts next.", returned ? DO.rep_returned : DO.rep_draft,
      "Nothing for you to do yet: the Rep submits it to the Estimator.");
  }
  if (i.state === "ESTIMATOR_REVIEW") {
    return i.signedOff
      ? make("With the Manager: awaiting approval", "warn", "Manager", "The Manager acts next.", DO.manager_decide, "Nothing for you to do: the Manager approves or returns it.")
      : make("With the Estimator: awaiting sign-off", "neutral", "Estimator", "The Estimator acts next.", DO.estimator, "Nothing for you to do: the Estimator signs it off or returns it. It comes back to you if you need to act.");
  }
  // Approved: Phase 4 wording, owned by the Rep until the quotation is accepted, then by the Manager for the Project.
  if (i.projectLinked) return make("Project created", "ok", null, "Nothing is waiting.", "Billing and fulfilment continue in the Project.", "Billing and fulfilment continue in the Project.");
  const t = i.phase4Text;
  if (/ready to create project/i.test(t)) return make("Accepted: ready for the Project", "ok", "Manager", "The Manager acts next.", DO.manager_project, "Nothing for you to do: the Manager creates the Project.");
  if (/verify customer acceptance|needs evidence|customer response/i.test(t)) return make(t, "warn", "Rep", "The Rep acts next.", "Record or verify the customer's response.", "Nothing for you to do: the Rep records the customer's response.");
  if (/awaiting customer response/i.test(t)) return make("Awaiting customer response", "neutral", "Rep", "The customer acts next.", DO.rep_response, "Nothing for you to do: the quotation is with the customer.");
  return make(t || "Approved", "ok", "Rep", "The Rep acts next.", /ready to send/i.test(t) ? "Check the final quotation and send it to the customer." : DO.rep_send, "Nothing for you to do: the Rep sends the final quotation.");
}
