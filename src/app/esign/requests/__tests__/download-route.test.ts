import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { access: true as boolean | "redirect", result: { status: 200 } as Record<string, unknown>, throws: false };
const seen: unknown[] = [];

vi.mock("@/esign/send/access", () => ({
  requireEsignAccess: async (mode: string) => {
    if (state.access === "redirect") throw Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
    if (!state.access || mode !== "read") throw new Error("E-signing is not available for this organisation.");
    return { userId: "u1", orgId: "org-1", email: null };
  },
}));
vi.mock("@/esign/requests/server", () => ({
  downloadForOrg: async (current: unknown, id: string, kind: string) => {
    seen.push({ current, id, kind });
    if (state.throws) throw new Error("storage exploded: secret");
    return state.result;
  },
}));

import { GET } from "@/app/esign/requests/[id]/documents/[kind]/route";

const call = () => GET(new Request("https://x/esign/requests/r/documents/signed_pdf"), { params: Promise.resolve({ id: "r1", kind: "signed_pdf" }) });

describe("evidence download route", () => {
  beforeEach(() => {
    state.access = true;
    state.throws = false;
    state.result = { status: 200, bytes: new TextEncoder().encode("%PDF-x"), filename: "esign-SO-1-signed-pdf-TEST.pdf" };
    seen.length = 0;
  });

  it("a failed read gate is a bodiless 404 and nothing is read", async () => {
    state.access = false;
    const r = await call();
    expect(r.status).toBe(404);
    expect(await r.text()).toBe("");
    expect(seen).toEqual([]);
  });

  it("does not swallow the sign-in redirect", async () => {
    state.access = "redirect";
    await expect(call()).rejects.toThrow("NEXT_REDIRECT");
  });

  it("the org comes from the gate; the file is an attachment that is never cached", async () => {
    const r = await call();
    expect(seen).toEqual([{ current: { userId: "u1", orgId: "org-1", email: null }, id: "r1", kind: "signed_pdf" }]);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toBe('attachment; filename="esign-SO-1-signed-pdf-TEST.pdf"');
    expect(r.headers.get("cache-control")).toContain("no-store");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await r.text()).toBe("%PDF-x");
  });

  it.each([[{ status: 404 }, 404], [{ status: 429 }, 429], [{ status: 500 }, 500]])("maps %j to %i with no evidence bytes", async (result, code) => {
    state.result = result;
    const r = await call();
    expect(r.status).toBe(code);
    expect(r.headers.get("cache-control")).toContain("no-store");
    expect(await r.text()).not.toContain("%PDF");
  });

  it("an unexpected error is a 404 that leaks nothing", async () => {
    state.throws = true;
    const r = await call();
    expect(r.status).toBe(404);
    expect(await r.text()).toBe("");
  });
});
