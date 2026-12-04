import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { access: true as boolean | "redirect", sendThrows: false };
const seen: Array<{ fn: string; current: unknown; arg: unknown }> = [];

vi.mock("@/esign/send/access", () => ({
  ESIGN_UNAVAILABLE: "E-signing is not available for this organisation.",
  requireEsignAccess: async (mode: string) => {
    if (state.access === "redirect") throw Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
    if (!state.access || mode !== "write") throw new Error("E-signing is not available for this organisation.");
    return { userId: "u1", orgId: "org-1", email: null };
  },
}));
vi.mock("@/esign/send/server", () => ({
  sendForOrg: async (current: unknown, form: unknown) => {
    seen.push({ fn: "send", current, arg: form });
    if (state.sendThrows) throw new Error("db exploded: secret detail");
    return { status: "refused", stage: "guard", codes: ["RECIPIENT_NOT_ALLOWLISTED"] };
  },
  reconcileForOrg: async (current: unknown, requestId: unknown) => {
    seen.push({ fn: "reconcile", current, arg: requestId });
    return { status: "create_unconfirmed", requestId };
  },
}));

import { reconcileEsignRequestAction, sendQuoteForSignatureAction } from "@/app/esign/actions";

function validForm(): FormData {
  const f = new FormData();
  f.set("instanceId", "11111111-1111-4111-8111-111111111111");
  f.set("saleId", "22222222-2222-4222-8222-222222222222");
  f.set("recipientEmail", "testing@sparkconsulting.co.za");
  f.set("recipientSource", "manual");
  f.set("pdfSource", "cin7_attachment");
  f.set("orgId", "evil-org");
  return f;
}

describe("e-sign actions", () => {
  beforeEach(() => {
    state.access = true;
    state.sendThrows = false;
    seen.length = 0;
  });

  it("refuses before parsing anything when the write gate fails", async () => {
    state.access = false;
    expect(await sendQuoteForSignatureAction(null, validForm())).toEqual({ ok: false, message: "E-signing is not available for this organisation." });
    expect(await reconcileEsignRequestAction("44444444-4444-4444-8444-444444444444")).toMatchObject({ ok: false });
    expect(seen).toEqual([]);
  });

  it("does not swallow Next control flow from the gate", async () => {
    state.access = "redirect";
    await expect(sendQuoteForSignatureAction(null, validForm())).rejects.toThrow("NEXT_REDIRECT");
  });

  it("the org comes from the gate, never the form; the reply is a fixed message", async () => {
    const r = await sendQuoteForSignatureAction(null, validForm());
    expect(seen[0].current).toEqual({ userId: "u1", orgId: "org-1", email: null });
    expect(JSON.stringify(seen[0].arg)).not.toContain("evil-org");
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("ALLOWLISTED");
  });

  it("an invalid form never reaches the wiring", async () => {
    const f = validForm();
    f.set("saleId", "SO-1");
    expect(await sendQuoteForSignatureAction(null, f)).toMatchObject({ ok: false, message: expect.stringMatching(/sale ID/) });
    expect(seen).toEqual([]);
  });

  it("an unexpected error is generic and leaks nothing", async () => {
    state.sendThrows = true;
    const r = await sendQuoteForSignatureAction(null, validForm());
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("secret");
  });

  it("reconcile takes a request id only, validated as a UUID", async () => {
    expect(await reconcileEsignRequestAction("not-a-uuid")).toMatchObject({ ok: false });
    expect(seen).toEqual([]);
    expect(await reconcileEsignRequestAction("44444444-4444-4444-8444-444444444444")).toMatchObject({ ok: true, status: "pending" });
    expect(seen[0]).toMatchObject({ fn: "reconcile", current: { orgId: "org-1" } });
  });
});
