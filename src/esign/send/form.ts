import "server-only";
// Parses the send form (design record §5.1). Pure. Nothing here is trusted for tenancy: the org
// and actor come only from requireEsignAccess, and every id is re-checked server-side.
import type { RecipientSource } from "@/esign/send/flow";

/**
 * Upload ceiling for the e-sign PDF, below the PDF hygiene limit. NOT a memory bound: Next buffers
 * the whole multipart body (up to next.config's app-wide 10 MB server-action limit) before any
 * action code runs. This check only refuses oversized uploads before a second copy is made and
 * before inspection.
 */
export const UPLOAD_MAX_BYTES = 8 * 1024 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ATTACHMENT_ID = /^[A-Za-z0-9-]{1,64}$/;
const EMAIL = /^[^@\s]{1,64}@[^@\s]+\.[^@\s]+$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

export interface ParsedSendForm {
  instanceId: string;
  saleId: string;
  recipient: { email: string; name: string | null; source: RecipientSource };
  pdf: { source: "cin7_attachment"; attachmentId: string | null } | { source: "upload"; file: File; reason: string };
}

export type SendFormField = "instance" | "sale" | "recipient" | "recipientSource" | "pdfSource" | "attachment" | "upload" | "uploadReason";

const text = (fd: FormData, k: string): string => {
  const v = fd.get(k);
  return typeof v === "string" ? v.trim() : "";
};

export function parseSendForm(fd: FormData): { ok: true; value: ParsedSendForm } | { ok: false; field: SendFormField } {
  const instanceId = text(fd, "instanceId");
  if (!UUID.test(instanceId)) return { ok: false, field: "instance" };
  const saleId = text(fd, "saleId");
  if (!UUID.test(saleId)) return { ok: false, field: "sale" };

  const email = text(fd, "recipientEmail").toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) return { ok: false, field: "recipient" };
  const rawName = text(fd, "recipientName");
  if (rawName.length > 120 || CONTROL.test(rawName)) return { ok: false, field: "recipient" };
  const source = text(fd, "recipientSource");
  if (source !== "cin7_contact" && source !== "manual") return { ok: false, field: "recipientSource" };
  const recipient = { email, name: rawName || null, source: source as RecipientSource };

  const pdfSource = text(fd, "pdfSource");
  if (pdfSource === "cin7_attachment") {
    const attachmentId = text(fd, "attachmentId");
    if (attachmentId && !ATTACHMENT_ID.test(attachmentId)) return { ok: false, field: "attachment" };
    return { ok: true, value: { instanceId, saleId, recipient, pdf: { source: "cin7_attachment", attachmentId: attachmentId || null } } };
  }
  if (pdfSource === "upload") {
    const file = fd.get("pdf");
    if (!(file instanceof File) || file.size <= 0 || file.size > UPLOAD_MAX_BYTES) return { ok: false, field: "upload" };
    const reason = text(fd, "uploadReason");
    if (reason.length < 3 || reason.length > 500 || CONTROL.test(reason.replace(/[\r\n\t]/g, " "))) return { ok: false, field: "uploadReason" };
    return { ok: true, value: { instanceId, saleId, recipient, pdf: { source: "upload", file, reason } } };
  }
  return { ok: false, field: "pdfSource" };
}
