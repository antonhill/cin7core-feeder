import type { DeliveryView } from "../delivery-actions";

export interface DeliveryGate { requires: boolean; accepted: boolean; status: string | null; hasDocument: boolean; evidenceNeeded?: boolean; linkState?: "NONE" | "ACTIVE" | "EXPIRED" | "REVOKED";
  /** An email of the LATEST issued document was actually accepted for sending. A customer response recorded by staff is NOT a send. Absent until the delivery status has been read. */
  emailSent?: boolean;
  /** The final quotation cannot be generated or sent yet (an open commercial or document blocker). Set by the delivery panel from the same blockers it lists. */
  blocked?: boolean;
  /** The first open blocker and who owns it, for the quote-level status strip. */
  blockedBy?: { owner: "Rep" | "Estimator" | "Manager"; text: string } | null }
/** The one place the page's delivery gate is built from the delivery read. `emailSent` comes only from a recorded send of the latest document, never from a recorded response. */
export function gateOf(d: DeliveryView): DeliveryGate {
  return { requires: d.requiresAcceptance, accepted: d.accepted, status: d.status, hasDocument: d.latestDocumentId != null, linkState: d.links.state, evidenceNeeded: d.evidenceNeeded, emailSent: d.status === "SENT_TO_CUSTOMER" || (d.sends ?? []).some((s) => s.documentId === d.latestDocumentId && s.status === "ACCEPTED") };
}
