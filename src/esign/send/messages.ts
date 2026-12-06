import "server-only";
// What a send/reconcile action returns to the browser (design record §5.1; PR4 review MUST 6).
// Fixed messages per outcome: never refusal codes, Cin7 text, provider errors, ids other than the
// request id, PDF bytes or tokens. The codes go to the server log only (allow-listed fields).
import type { SendOutcome } from "@/esign/send/flow";
import type { SendFormField } from "@/esign/send/form";

export type SendActionResult =
  | { ok: true; status: "sent" | "pending"; requestId: string; message: string }
  | { ok: false; message: string };

const REFUSED: Record<string, string> = {
  guard: "Sending is blocked by the e-sign safeguards. No signing link was sent.",
  quote: "The Cin7 quote did not pass the checks required for signing. No signing link was sent.",
  recipient: "The recipient is not the quote's Cin7 contact. Choose \"other address\" to record a manual recipient. No signing link was sent.",
  pdf: "The quotation PDF could not be used. Check the sale has exactly one PDF attachment, or upload the Cin7-printed PDF with a reason. No signing link was sent.",
  hygiene: "The quotation PDF was refused: it must be the Cin7-printed quote with no links, forms, attachments or later edits. No signing link was sent.",
  match: "The quotation PDF does not match the Cin7 quote. No signing link was sent.",
  conflict: "This sale already has an active signing request.",
  claim: "The request could not be started. No signing link was sent. Try again.",
  state: "This request is not waiting for confirmation.",
};

const ERRORS: Record<string, string> = {
  cin7: "Cin7 could not be read just now. No signing link was sent. Try again shortly.",
  pdf_download: "The PDF attachment could not be downloaded from Cin7. No signing link was sent.",
  storage: "The quotation could not be stored. No signing link was sent.",
};

const FORM: Record<SendFormField, string> = {
  instance: "Choose the Cin7 instance.",
  sale: "Enter the Cin7 sale ID (a GUID).",
  recipient: "Enter a valid recipient email address and name.",
  recipientSource: "Choose whether the recipient is the quote's Cin7 contact or another address.",
  pdfSource: "Choose the Cin7 attachment or an upload.",
  attachment: "The attachment ID is not valid.",
  upload: "Choose a PDF of at most 8 MB.",
  uploadReason: "Give a reason for uploading instead of using the Cin7 attachment.",
};

export const formError = (field: SendFormField): SendActionResult => ({ ok: false, message: FORM[field] });

export function toActionResult(outcome: SendOutcome): SendActionResult {
  switch (outcome.status) {
    case "sent":
      return {
        ok: true,
        status: "sent",
        requestId: outcome.requestId,
        message: outcome.emailSent
          ? "Sent. The recipient has been emailed a signing link."
          : "The signing request was created, but the email was not sent. A new link can be issued later.",
      };
    case "create_unconfirmed":
      return {
        ok: true,
        status: "pending",
        requestId: outcome.requestId,
        message: "Confirming with the signing provider. The sale is held until reconciliation confirms the request.",
      };
    case "send_failed":
      return { ok: false, message: "The signing provider refused the request. No signing link was sent." };
    case "refused":
      // PR9: the one guard refusal a user can act on (production sends only to the Cin7 contact).
      if (outcome.stage === "guard" && outcome.codes.length === 1 && outcome.codes[0] === "RECIPIENT_MANUAL_NOT_APPROVED") {
        return { ok: false, message: "Signing links can only be sent to the quote's Cin7 contact. No signing link was sent." };
      }
      return { ok: false, message: REFUSED[outcome.stage] ?? "No signing link was sent." };
    case "error":
      return { ok: false, message: ERRORS[outcome.stage] ?? "No signing link was sent." };
  }
}

/** The only fields ever logged for an outcome. */
export function logFields(outcome: SendOutcome): Record<string, string | string[] | boolean> {
  const out: Record<string, string | string[] | boolean> = { status: outcome.status };
  if ("stage" in outcome) out.stage = outcome.stage;
  if ("codes" in outcome) out.codes = outcome.codes.slice(0, 20).map((c) => c.slice(0, 80));
  if ("code" in outcome) out.code = outcome.code;
  if ("requestId" in outcome && outcome.requestId) out.requestId = outcome.requestId;
  if ("emailSent" in outcome) out.emailSent = outcome.emailSent;
  return out;
}
