import { describe, expect, it } from "vitest";
import { acceptanceStatusText, deliveryControls, deliveryStatus, type ControlsInput } from "../handover-controls";

const base: ControlsInput = { hasDocument: false, canIssue: true, blockers: [], scheduleValid: true, canSend: true, viewerIsRep: true, emailSent: false, busy: false, reviewed: true, hasRecipient: true, altReasonOk: true };

describe("deliveryControls matrix", () => {
  it("no document: Generate enabled for an issuer; Send and Download disabled with the explanation", () => {
    const c = deliveryControls(base);
    expect(c.generate.enabled).toBe(true);
    expect(c.download).toEqual({ enabled: false, reason: "Available after the final quotation is generated." });
    expect(c.send).toEqual({ enabled: false, reason: "Available after the final quotation is generated." });
    expect(c.readyToSend).toBe(false);
  });
  it("no document: blockers or a non-issuer or a bad schedule disable Generate with a reason", () => {
    expect(deliveryControls({ ...base, canIssue: false, blockers: ["x"] }).generate.reason).toMatch(/Resolve the items above/);
    expect(deliveryControls({ ...base, canIssue: false }).generate.reason).toBe("Only a Rep or Manager can generate the final quotation.");
    expect(deliveryControls({ ...base, scheduleValid: false }).generate).toMatchObject({ enabled: false });
    expect(deliveryControls({ ...base, busy: true }).generate.enabled).toBe(false);
  });
  it("document + Rep: Download enabled; Send enabled once reviewed; ready to send", () => {
    const c = deliveryControls({ ...base, hasDocument: true });
    expect(c.download.enabled).toBe(true);
    expect(c.send.enabled).toBe(true);
    expect(c.readyToSend).toBe(true);
    expect(deliveryControls({ ...base, hasDocument: true, reviewed: false }).send.reason).toMatch(/Tick the box/);
    expect(deliveryControls({ ...base, hasDocument: true, hasRecipient: false }).send.reason).toMatch(/recipient/);
    expect(deliveryControls({ ...base, hasDocument: true, altReasonOk: false }).send.reason).toMatch(/not a Cin7 contact/);
    expect(deliveryControls({ ...base, hasDocument: true, busy: true }).send.reason).toMatch(/in progress/);
  });
  it("document + Manager (server canSend false): Download enabled, Send disabled with the Rep-only reason", () => {
    const c = deliveryControls({ ...base, hasDocument: true, canSend: false, viewerIsRep: false });
    expect(c.download.enabled).toBe(true);
    expect(c.send).toEqual({ enabled: false, reason: "The Rep sends the quotation to the customer." });
    expect(c.readyToSend).toBe(true); // the quotation-level status is the same for every login
  });
  it("expired and accepted take precedence over the role reason", () => {
    expect(deliveryControls({ ...base, hasDocument: true, canSend: false, expired: true }).send.reason).toMatch(/Expired/);
    expect(deliveryControls({ ...base, hasDocument: true, canSend: false, accepted: true }).send.reason).toMatch(/accepted/);
  });
  it("after a failed send (no accepted send): still ready to send and Send stays enabled", () => {
    const c = deliveryControls({ ...base, hasDocument: true, emailSent: false });
    expect(c.readyToSend).toBe(true); expect(c.send.enabled).toBe(true);
  });
  it("after a successful send: Send is disabled (already sent) unless sending again with a reason", () => {
    const sent = deliveryControls({ ...base, hasDocument: true, emailSent: true });
    expect(sent.send.enabled).toBe(false); expect(sent.send.reason).toMatch(/Already sent/); expect(sent.readyToSend).toBe(false);
    expect(deliveryControls({ ...base, hasDocument: true, emailSent: true, resending: true, resendReasonOk: false }).send.reason).toMatch(/sending again/);
    expect(deliveryControls({ ...base, hasDocument: true, emailSent: true, resending: true, resendReasonOk: true }).send.enabled).toBe(true);
  });
});

describe("deliveryStatus and acceptanceStatusText", () => {
  it("statuses", () => {
    expect(deliveryStatus({ hasDocument: false, emailSent: false, readyToSend: false }).text).toBe("Not available yet");
    expect(deliveryStatus({ hasDocument: true, emailSent: false, readyToSend: true }).text).toBe("Ready to send");
    expect(deliveryStatus({ hasDocument: true, emailSent: false, readyToSend: false }).text).toBe("Not sent yet");
    expect(deliveryStatus({ hasDocument: true, emailSent: true, readyToSend: false }).text).toBe("Sent to the customer");
    expect(deliveryStatus({ hasDocument: true, emailSent: false, readyToSend: false, expired: true }).tone).toBe("danger");
  });
  it("'Awaiting customer response' only after a successful send", () => {
    const i = { hasDocument: true, emailSent: false, status: "APPROVED_INTERNALLY", statusLabel: "Approved internally" };
    expect(acceptanceStatusText(i)).toBe("Not started: send the final quotation first");
    expect(acceptanceStatusText({ ...i, hasDocument: false })).toBe("Not started: send the final quotation first");
    expect(acceptanceStatusText({ ...i, emailSent: true, status: "SENT_TO_CUSTOMER", statusLabel: "Sent to customer" })).toBe("No response recorded yet"); // the strip carries the one "awaiting the customer" state
    expect(acceptanceStatusText({ ...i, emailSent: true, status: "CUSTOMER_ACCEPTED", statusLabel: "Customer acceptance verified" })).toBe("Customer acceptance verified");
  });
});
