import { describe, expect, it } from "vitest";
import { parseSendForm, UPLOAD_MAX_BYTES } from "@/esign/send/form";
import { formError, logFields, toActionResult } from "@/esign/send/messages";
import type { SendOutcome } from "@/esign/send/flow";

const INST = "11111111-1111-4111-8111-111111111111";
const SALE = "22222222-2222-4222-8222-222222222222";

function fd(over: Record<string, string | File | undefined> = {}): FormData {
  const base: Record<string, string | File | undefined> = {
    instanceId: INST,
    saleId: SALE,
    recipientEmail: " Testing@Example.TEST ",
    recipientName: "Pat Signer",
    recipientSource: "cin7_contact",
    pdfSource: "cin7_attachment",
    ...over,
  };
  const f = new FormData();
  for (const [k, v] of Object.entries(base)) if (v !== undefined) f.set(k, v);
  return f;
}

describe("parseSendForm", () => {
  it("parses an attachment send and normalises the recipient", () => {
    const r = parseSendForm(fd());
    expect(r).toEqual({
      ok: true,
      value: { instanceId: INST, saleId: SALE, recipient: { email: "testing@example.test", name: "Pat Signer", source: "cin7_contact" }, pdf: { source: "cin7_attachment", attachmentId: null } },
    });
    expect(parseSendForm(fd({ attachmentId: "abc-123" }))).toMatchObject({ value: { pdf: { attachmentId: "abc-123" } } });
  });

  it.each([
    [{ instanceId: "not-a-uuid" }, "instance"],
    [{ saleId: "SO-00785" }, "sale"],
    [{ recipientEmail: "nobody" }, "recipient"],
    [{ recipientName: "Pat\u0007" }, "recipient"],
    [{ recipientName: "x".repeat(121) }, "recipient"],
    [{ recipientSource: "anyone" }, "recipientSource"],
    [{ pdfSource: "url" }, "pdfSource"],
    [{ attachmentId: "../../etc" }, "attachment"],
  ])("refuses %o as %s", (over, field) => {
    expect(parseSendForm(fd(over))).toEqual({ ok: false, field });
  });

  it("an upload needs a non-empty PDF within the cap and a reason", () => {
    const pdf = new File([new Uint8Array([37, 80, 68, 70])], "q.pdf", { type: "application/pdf" });
    expect(parseSendForm(fd({ pdfSource: "upload", pdf, uploadReason: "attachment missing" }))).toMatchObject({ ok: true, value: { pdf: { source: "upload", reason: "attachment missing" } } });
    expect(parseSendForm(fd({ pdfSource: "upload", pdf, uploadReason: "x" }))).toEqual({ ok: false, field: "uploadReason" });
    expect(parseSendForm(fd({ pdfSource: "upload", uploadReason: "attachment missing" }))).toEqual({ ok: false, field: "upload" });
    expect(parseSendForm(fd({ pdfSource: "upload", pdf: new File([], "e.pdf"), uploadReason: "attachment missing" }))).toEqual({ ok: false, field: "upload" });
    const big = new File([new Uint8Array(UPLOAD_MAX_BYTES + 1)], "big.pdf");
    expect(parseSendForm(fd({ pdfSource: "upload", pdf: big, uploadReason: "attachment missing" }))).toEqual({ ok: false, field: "upload" });
  });

  it("ignores any org or actor id the browser sends", () => {
    const r = parseSendForm(fd({ orgId: "33333333-3333-4333-8333-333333333333", actorUserId: "x" }));
    expect(JSON.stringify(r)).not.toContain("33333333");
  });
});

describe("action results", () => {
  it("never echo codes, stages or ids other than the request id", () => {
    const outcomes = [
      { status: "refused", stage: "guard", codes: ["RECIPIENT_NOT_ALLOWLISTED"] },
      { status: "refused", stage: "quote", codes: ["quote_status:NOT_AUTHORISED"] },
      { status: "refused", stage: "hygiene", codes: ["ANNOTATIONS"] },
      { status: "error", stage: "cin7", code: "CIN7_READ_FAILED" },
      { status: "send_failed", requestId: "r1", code: "PROVIDER_REFUSED" },
    ] satisfies SendOutcome[];
    for (const o of outcomes) {
      const r = toActionResult(o);
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toMatch(/ALLOWLISTED|NOT_AUTHORISED|ANNOTATIONS|CIN7_READ|PROVIDER_REFUSED|r1/);
    }
  });

  it("sent, sent-without-email and pending are distinguishable", () => {
    expect(toActionResult({ status: "sent", requestId: "r", emailSent: true })).toMatchObject({ ok: true, status: "sent", requestId: "r" });
    expect(toActionResult({ status: "sent", requestId: "r", emailSent: false }).message).toMatch(/email was not sent/);
    expect(toActionResult({ status: "create_unconfirmed", requestId: "r" })).toMatchObject({ ok: true, status: "pending" });
  });

  it("form errors are fixed text", () => {
    expect(formError("upload").message).toMatch(/8 MB/);
  });

  it("logs only allow-listed fields", () => {
    expect(logFields({ status: "refused", stage: "guard", codes: ["A"] })).toEqual({ status: "refused", stage: "guard", codes: ["A"] });
    expect(Object.keys(logFields({ status: "sent", requestId: "r", emailSent: true })).sort()).toEqual(["emailSent", "requestId", "status"]);
  });
});
