import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { access: true as boolean | "redirect", sendThrows: false, throttle: true, cancelThrows: false };
const throttled: Array<[string, string]> = [];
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

vi.mock("@/supabase/server", () => ({ createServiceRoleClient: () => ({}) }));
vi.mock("@/esign/throttle", () => ({
  supabaseThrottle: () => async (name: string, subject: string) => {
    throttled.push([name, subject]);
    return state.throttle;
  },
  allowAll: async (t: (n: string, s: string) => Promise<boolean>, checks: [string, string][]) => (await Promise.all(checks.map(([n, s]) => t(n, s)))).every(Boolean),
}));
vi.mock("@/esign/requests/server", () => ({
  cancelForOrg: async (current: unknown, requestId: unknown) => {
    seen.push({ fn: "cancel", current, arg: requestId });
    if (state.cancelThrows) throw new Error("db exploded: secret detail");
    return { status: "cancelled", providerArchived: true };
  },
}));

import { cancelEsignRequestAction, reconcileEsignRequestAction, sendQuoteForSignatureAction } from "@/app/esign/actions";

function cancelForm(id = "44444444-4444-4444-8444-444444444444", confirm = true): FormData {
  const f = new FormData();
  f.set("requestId", id);
  if (confirm) f.set("confirm", "yes");
  f.set("orgId", "evil-org");
  return f;
}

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
    state.throttle = true;
    state.cancelThrows = false;
    seen.length = 0;
    throttled.length = 0;
  });

  it("refuses before parsing anything when the write gate fails", async () => {
    state.access = false;
    expect(await sendQuoteForSignatureAction(null, validForm())).toEqual({ ok: false, message: "This action is not available." });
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

  it("send is throttled per org AND per user before any wiring runs; the throttle never sees the form", async () => {
    await sendQuoteForSignatureAction(null, validForm());
    expect(throttled).toEqual([["send_org", "org-1"], ["send_user", "u1"]]);
    seen.length = 0;
    state.throttle = false;
    const r = await sendQuoteForSignatureAction(null, validForm());
    expect(r).toEqual({ ok: false, message: expect.stringMatching(/Too many requests/) });
    expect(seen).toEqual([]);
  });

  it("per-request reconcile is throttled per org", async () => {
    state.throttle = false;
    expect(await reconcileEsignRequestAction("44444444-4444-4444-8444-444444444444")).toMatchObject({ ok: false, message: expect.stringMatching(/Too many/) });
    expect(seen).toEqual([]);
    expect(throttled).toEqual([["reconcile_org", "org-1"]]);
  });

  it("cancel: write gate first, then id, explicit confirmation and throttle; the org comes from the gate", async () => {
    state.access = false;
    expect(await cancelEsignRequestAction(null, cancelForm())).toEqual({ ok: false, message: "This action is not available." });
    expect(throttled).toEqual([]);
    state.access = true;
    expect(await cancelEsignRequestAction(null, cancelForm("nope"))).toMatchObject({ ok: false });
    expect(await cancelEsignRequestAction(null, cancelForm(undefined, false))).toMatchObject({ ok: false, message: expect.stringMatching(/confirm/) });
    expect(seen).toEqual([]);
    state.throttle = false;
    expect(await cancelEsignRequestAction(null, cancelForm())).toMatchObject({ ok: false, message: expect.stringMatching(/Too many/) });
    expect(seen).toEqual([]);
    state.throttle = true;
    const r = await cancelEsignRequestAction(null, cancelForm("44444444-4444-4444-8444-44444444444A"));
    expect(r).toEqual({ ok: true, message: "Cancelled. The signing link no longer works." });
    expect(seen).toEqual([{ fn: "cancel", current: { userId: "u1", orgId: "org-1", email: null }, arg: "44444444-4444-4444-8444-44444444444a" }]);
    expect(throttled.at(-1)).toEqual(["cancel_org", "org-1"]);
  });

  it("cancel: an unexpected error is generic", async () => {
    state.cancelThrows = true;
    const r = await cancelEsignRequestAction(null, cancelForm());
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("secret");
  });
});
