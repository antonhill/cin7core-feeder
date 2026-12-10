// CUSTOMER & HANDOVER CONTROLS (pure). Which of the delivery buttons are enabled, and the one plain reason shown beside each disabled one. This only mirrors rules the server
// already enforces (docs.canIssue, d.canSend, the review tick, recipients); the server still re-checks every action. Nothing here widens a permission.

export interface ControlsInput {
  /** An issued final quotation (document) exists for this quotation. */
  hasDocument: boolean;
  /** docs.canIssue: Rep or Manager AND no blockers (the server computes both). */
  canIssue: boolean;
  blockers: readonly string[];
  /** The billing schedule choice is valid (only relevant before a document exists). */
  scheduleValid: boolean;
  /** d.canSend: the Rep, a current document, not accepted, not expired. */
  canSend: boolean;
  viewerIsRep?: boolean;
  expired?: boolean;
  accepted?: boolean;
  /** A recorded, ACCEPTED send of the latest document exists. */
  emailSent: boolean;
  busy: boolean;
  reviewed: boolean;
  hasRecipient: boolean;
  altReasonOk: boolean;
  /** Sending again: the reason is required and not yet long enough. */
  resending?: boolean;
  resendReasonOk?: boolean;
}
export interface Control { enabled: boolean; reason?: string }
export interface Controls { generate: Control; download: Control; send: Control; readyToSend: boolean }

export const GENERATE_LABEL = "Generate final quotation";
export const SEND_GUIDANCE_OTHERS = "The Rep sends the quotation to the customer.";
export const SEND_GUIDANCE_REP = "You are the Rep: you send the quotation to the customer.";
/** Role-specific guidance shown beside the Send action once a final quotation exists. */
export function sendRoleGuidance(viewerIsRep: boolean | undefined): string { return viewerIsRep ? SEND_GUIDANCE_REP : SEND_GUIDANCE_OTHERS; }
export const AVAILABLE_AFTER_GENERATED = "Available after the final quotation is generated.";

export function deliveryControls(i: ControlsInput): Controls {
  const generateReason = i.busy ? "Another action is in progress. Please wait."
    : !i.canIssue ? (i.blockers.length > 0 ? "Resolve the items above before the final quotation can be generated." : "Only a Rep or Manager can generate the final quotation.")
    : !i.hasDocument && !i.scheduleValid ? "Fix the billing schedule above first."
    : undefined;
  const download: Control = i.hasDocument ? { enabled: true } : { enabled: false, reason: AVAILABLE_AFTER_GENERATED };
  const sendReason = !i.hasDocument ? AVAILABLE_AFTER_GENERATED
    : i.accepted ? "The customer has accepted; nothing further to send."
    : i.expired ? "Expired: it cannot be sent until a Manager extends it."
    : !i.canSend ? (i.viewerIsRep === false ? SEND_GUIDANCE_OTHERS : "Sending is not available for this quotation right now.")
    : i.busy ? "Another action is in progress. Please wait."
    : i.emailSent && !i.resending ? "Already sent. Use Send again in the history below to send it once more."
    : !i.reviewed ? "Tick the box confirming you opened the PDF and the recipients are right."
    : !i.hasRecipient ? "Enter at least one recipient in To."
    : !i.altReasonOk ? "Give a reason (at least 5 characters) for using an address that is not a Cin7 contact."
    : i.resending && !i.resendReasonOk ? "Give a reason (at least 3 characters) for sending again."
    : undefined;
  return {
    generate: { enabled: generateReason === undefined, reason: generateReason },
    download,
    send: { enabled: sendReason === undefined, reason: sendReason },
    readyToSend: i.hasDocument && !i.emailSent && !i.expired && !i.accepted, // quotation-level: the same for every login
  };
}

export interface StatusText { text: string; tone: "neutral" | "success" | "warning" | "danger" }
/** The one-word delivery status shown beside Customer delivery. A failed or suppressed send never changes it: the quotation is still "Ready to send". */
export function deliveryStatus(i: { hasDocument: boolean; emailSent: boolean; readyToSend: boolean; expired?: boolean; accepted?: boolean }): StatusText {
  if (!i.hasDocument) return { text: "Not available yet", tone: "neutral" };
  if (i.accepted) return { text: "Accepted by the customer", tone: "success" };
  if (i.emailSent) return { text: "Sent to the customer", tone: "success" };
  if (i.expired) return { text: "Expired", tone: "danger" };
  if (i.readyToSend) return { text: "Ready to send", tone: "neutral" };
  return { text: "Not sent yet", tone: "neutral" };
}

/** "Awaiting customer response" appears only once a send was ACCEPTED by the email provider (commercial status SENT_TO_CUSTOMER). Later states use the status label of the acceptance record. */
export function acceptanceStatusText(i: { hasDocument: boolean; emailSent: boolean; status: string | null; statusLabel: string }): string {
  const responded = i.status === "ACCEPTANCE_PENDING_VERIFICATION" || i.status === "ACCEPTANCE_REJECTED" || i.status === "CUSTOMER_ACCEPTED" || i.status === "CUSTOMER_DECLINED" || i.status === "CHANGES_REQUESTED";
  if (responded) return i.statusLabel;
  if (i.hasDocument && i.emailSent) return "Awaiting customer response";
  return "Not started: send the final quotation first";
}
