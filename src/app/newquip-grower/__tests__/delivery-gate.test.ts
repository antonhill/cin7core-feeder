import { describe, expect, it } from "vitest";
import { gateOf } from "../[id]/delivery-gate";
import type { DeliveryView } from "../delivery-actions";

const base = { available: true, status: "CUSTOMER_ACCEPTED", requiresAcceptance: true, accepted: true, latestDocumentId: "d1", links: { state: "NONE" }, sends: [] } as unknown as DeliveryView;

describe("gateOf: a recorded response is not a send", () => {
  it("accepted by staff with no send: not emailed", () => expect(gateOf(base).emailSent).toBe(false));
  it("a provider-accepted send of the LATEST document: emailed", () => expect(gateOf({ ...base, sends: [{ documentId: "d1", status: "ACCEPTED" }] } as never).emailSent).toBe(true));
  it("a send of an older document, or a failed / queued / suppressed one, is not", () => {
    expect(gateOf({ ...base, sends: [{ documentId: "d0", status: "ACCEPTED" }] } as never).emailSent).toBe(false);
    for (const status of ["FAILED", "QUEUED", "SUPPRESSED"]) expect(gateOf({ ...base, sends: [{ documentId: "d1", status }] } as never).emailSent).toBe(false);
  });
  it("the sent-to-customer status itself exists only because of a send", () => expect(gateOf({ ...base, status: "SENT_TO_CUSTOMER" } as never).emailSent).toBe(true));
});
