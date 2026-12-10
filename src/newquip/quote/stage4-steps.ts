import type { RailStep } from "@/components/ui/step-rail-model";
import type { CommercialState } from "./stages";

// SOLUTION BUILDER STAGE 4 STEPS (pure). Two steps over the Customer Quotation panel: 1 Issue PDF, 2 Send to customer. A step is complete ONLY from the issued-document and
// sent records the page already reads (`hasDocument`, the commercial status derived from the append-only sends); nothing is complete because it was visited, and nothing here
// gates the Issue or Send buttons.

export type Stage4StepId = "issue" | "send";
export const STAGE4_STEP_IDS: readonly Stage4StepId[] = ["issue", "send"];
export const STAGE4_STEP_LABEL: Record<Stage4StepId, string> = { issue: "Issue PDF", send: "Send to customer" };

// A customer RESPONSE (accepted, declined, changes) can be recorded by staff without anything having been emailed, so a response state never proves a send. "Sent" is true only when the
// delivery read reports a recorded send of the latest document (`emailSent`); before that read, only the SENT_TO_CUSTOMER status itself (which exists only because of a send) counts.
const RESPONDED: ReadonlySet<string> = new Set<CommercialState>(["ACCEPTANCE_PENDING_VERIFICATION", "ACCEPTANCE_REJECTED", "CUSTOMER_ACCEPTED", "CUSTOMER_DECLINED", "CHANGES_REQUESTED"]);

export function deriveStage4Steps(i: { hasDocument: boolean; commercial: CommercialState | string | null; emailSent?: boolean }): Array<RailStep & { id: Stage4StepId }> {
  const sent = i.emailSent ?? i.commercial === "SENT_TO_CUSTOMER";
  const responded = i.commercial != null && RESPONDED.has(i.commercial);
  return [
    { id: "issue", label: STAGE4_STEP_LABEL.issue, status: i.hasDocument ? "complete" : "incomplete", note: i.hasDocument ? "A PDF is issued." : "Generate the customer quotation PDF." },
    { id: "send", label: STAGE4_STEP_LABEL.send, status: !i.hasDocument ? "unavailable" : sent ? "complete" : "incomplete", note: !i.hasDocument ? "Issue the PDF first. Sent by a Rep." : sent ? "Sent to the customer." : responded ? "Not emailed from here. The response was recorded directly." : "Sent by a Rep." },
  ];
}
