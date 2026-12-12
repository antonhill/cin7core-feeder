// WHERE THE QUOTATION IS, WHO ACTS NEXT, AND WHAT THE SIGNED-IN PERSON CAN DO NOW (pure presentation). The first two are the same for every login (they come from the stored workflow state); only the
// third depends on who is looking. Nothing here authorises anything: every action is still re-checked on the server.

import { verificationAlongside, verificationIsNext, type CostGate } from "./cost-gate";

export type WorkflowOwner = "Rep" | "Estimator" | "Manager";
export interface RoleWorkflowInput {
  state: string;
  revision: number;
  signedOff: boolean;
  /** The Phase 4 wording from phaseWorkflow (e.g. "Ready to send", "Awaiting customer response"); only read once the quotation is approved. */
  phase4Text: string;
  projectLinked: boolean;
  roles: { rep: boolean; estimator: boolean; manager: boolean };
  /** An open commercial blocker on the approved quotation (from the Customer & Handover readiness view): who owns it and what it is. Only read once approved. */
  blocked?: { owner: WorkflowOwner; text: string } | null;
  /** The Estimator's specific current task, e.g. "Enter supplier cost for Bulk feed tank". Only the Estimator who owns the quote is shown it. */
  estimatorTask?: string | null;
  /** True when a Manager has supplier costs to verify independently (an existing Manager action in Cost & Verify). */
  managerVerifies?: string | null;
  /** Who holds Cost & Verify, the same for every login (the server runs the Estimator workspace's own gates): the first unmet gate and how many required supplier costs are unverified. Counts only. */
  costGate?: CostGate | null;
  /** The reason the quote was returned, when it came back to the Rep (from the approval history). */
  returnReason?: string | null;
  /** What a non-owner is waiting for, in the workspace's own words (for example "Waiting for the Rep to reconfirm the amount and resubmit"). Added to the waiting line of a quote that is with the Rep. */
  waitingNote?: string | null;
  /** Who returned it (an email or name), when known. */
  returnedBy?: string | null;
}
export interface RoleWorkflow {
  /** The lifecycle stage, by name: the same for every login. */
  stage: string;
  /** The short status within that stage: the same for every login. */
  status: string;
  /** Where the quote is, in one line (stage and status). */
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
  const make = (stage: string, status: string, tone: RoleWorkflow["tone"], owner: WorkflowOwner | null, ownerLine: string, act: string, watch: string): RoleWorkflow => {
    const mine = owner != null && has(owner);
    return { stage, status, where: `${stage} · ${status}`, tone, owner, ownerLine, mine, youCan: mine ? act : watch };
  };
  if (i.state === "REP_DRAFT") {
    const returned = i.revision > 1;
    const why = returned && i.returnReason ? ` Reason given: “${i.returnReason}”` : "";
    const by = returned && i.returnedBy ? ` Returned by ${i.returnedBy}.` : "";
    return make("Configure & Submit", returned ? `Returned to the Rep (revision ${i.revision})` : "With the Rep", "warn", "Rep", `Next: the Rep.${by}`, returned ? `${DO.rep_returned}${why}` : DO.rep_draft,
      i.waitingNote ? `Nothing needed from you. ${i.waitingNote}` : returned ? "Nothing needed from you. The Rep corrects it, reconfirms the amount and submits it again." : "Nothing needed from you. The Rep submits it to the Estimator.");
  }
  if (i.state === "ESTIMATOR_REVIEW") {
    if (i.signedOff) {
      return make("Approve or Return", "With the Manager", "warn", "Manager", "Next: the Manager.", DO.manager_decide, "Nothing needed from you. The Manager approves or returns it.");
    }
    const g = i.costGate;
    const n = g?.awaiting ?? 0, m = g?.missing ?? 0;
    const plural = (k: number) => `${k} supplier cost${k === 1 ? "" : "s"}`;
    // Counts only (never a SKU, supplier or amount), so every login, a Rep included, reads the same numbers.
    // Supplier-cost verification gates sign-off (an unverified cost makes costing incomplete), so when it is the first unmet gate the MANAGER acts next and the Estimator signs off afterwards.
    if (verificationIsNext(g)) {
      return make("Cost & Verify", "Awaiting Manager verification", "warn", "Manager", "Next: the Manager.", i.managerVerifies ?? `Verify ${plural(n)}. Costs you entered yourself need a different reviewer.`,
        i.roles.estimator ? `Nothing needed from you yet: a Manager verifies ${plural(n)}, then you sign off or return it.` : `Nothing needed from you. A Manager verifies ${plural(n)}; the Estimator then signs off.`);
    }
    // Two owners at once: a cost the Estimator has not entered yet, or other Estimator work, AND costs entered but waiting for a Manager. Sign-off waits for both.
    if (verificationAlongside(g)) {
      const mine = m > 0 ? `enter ${plural(m)}` : "finish the pricing";
      const task = i.estimatorTask ? `${i.estimatorTask.replace(/\.$/, "")}` : `${mine.charAt(0).toUpperCase()}${mine.slice(1)}`;
      const w = make("Cost & Verify", "Two tasks open: Estimator and Manager", "warn", "Estimator", `Next: the Estimator (${mine}) and the Manager (verify ${plural(n)}).`,
        `${task}. Separately, a Manager verifies ${plural(n)}; sign-off waits for both.`, `Nothing needed from you. The Estimator will ${mine} and a Manager verifies ${plural(n)}; then the Estimator signs off.`);
      if (!w.mine && i.roles.manager && i.managerVerifies) return { ...w, mine: true, youCan: `${i.managerVerifies} The Estimator is still to ${mine}; sign-off waits for both.` };
      if (!w.mine && i.roles.manager) return { ...w, youCan: `Verify ${plural(n)}. The Estimator is still to ${mine}; sign-off waits for both.` };
      return w;
    }
    // Only a cost the Estimator has not entered is outstanding: the Estimator's alone (nothing to verify until it exists).
    if (g && m > 0 && n === 0 && (g.next === "open_task" || g.next === "price_from_cin7")) {
      const w = make("Cost & Verify", "With the Estimator", "neutral", "Estimator", `Next: the Estimator (enter ${plural(m)}).`, i.estimatorTask ? `${i.estimatorTask.replace(/\.$/, "")}.` : `Enter ${plural(m)}.`,
        `Nothing needed from you. The Estimator enters ${plural(m)}; a Manager then verifies ${m === 1 ? "it" : "them"}.`);
      if (!w.mine && i.roles.manager) return { ...w, youCan: `Nothing to verify yet: the Estimator is entering ${plural(m)}, then a Manager verifies ${m === 1 ? "it" : "them"}.` };
      return w;
    }
    const est = i.estimatorTask ? `${i.estimatorTask.replace(/\.$/, "")}.` : DO.estimator;
    const w = make("Cost & Verify", "With the Estimator", "neutral", "Estimator", "Next: the Estimator.", est,
      "Nothing needed from you. The Estimator signs it off or returns it; it comes back to you only if you need to act.");
    if (!w.mine && i.roles.manager && i.managerVerifies) return { ...w, mine: true, youCan: i.managerVerifies };
    if (!w.mine && i.roles.manager) return { ...w, youCan: "Waiting for Estimator sign-off." };
    return w;
  }
  // Approved: Phase 4 wording, owned by the Rep until the quotation is accepted, then by the Manager for the Project.
  if (i.projectLinked) return make("Project handover", "Project created", "ok", null, "Nothing is waiting.", "Billing and fulfilment continue in the Project.", "Billing and fulfilment continue in the Project.");
  const t = i.phase4Text;
  if (/ready to create project/i.test(t)) return make("Project handover", "Accepted · ready for the Project", "ok", "Manager", "Next: the Manager.", DO.manager_project, "Nothing needed from you. The Manager creates the Project.");
  if (/awaiting customer response/i.test(t)) return make("Customer & Handover", "Sent · awaiting the customer's response", "neutral", "Rep", "Next: the customer; the Rep records the answer.", DO.rep_response, "Nothing needed from you. The quotation is with the customer.");
  if (/verify customer acceptance|needs evidence|customer response/i.test(t)) return make("Customer acceptance", t, "warn", "Rep", "Next: the Rep.", "Record or verify the customer's response.", "Nothing needed from you. The Rep records the customer's response.");
  if (i.blocked) {
    const o = i.blocked.owner;
    const youCan = has(o) ? `Resolve it: ${i.blocked.text}.` : o === "Manager" ? "Nothing needed from you. A Manager has to resolve it before it can be sent." : `Nothing needed from you. The ${o} has to resolve it before it can be sent.`;
    return make("Customer & Handover", "Approved · cannot be sent yet", "warn", o, `Next: the ${o}.`, youCan, youCan);
  }
  return make("Customer & Handover", "Approved · ready to send", "ok", "Rep", "Next: the Rep.", /ready to send/i.test(t) ? "Check the final quotation and send it to the customer." : DO.rep_send, "Nothing needed from you. The Rep sends the final quotation.");
}
