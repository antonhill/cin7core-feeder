import { beforeEach, describe, expect, it, vi } from "vitest";

const state = {
  member: true,
  admin: true,
  settings: { data: { enabled: true } as { enabled: boolean } | null, error: null as { message: string } | null },
  writeAllowed: true,
};
const calls: string[] = [];

vi.mock("@/lib/current-org", () => ({
  requireCurrentOrg: async () => {
    calls.push("member");
    if (!state.member) throw new Error("Not signed in");
    return { userId: "u1", orgId: "org-1", email: null };
  },
}));
vi.mock("@/lib/require-org-admin", () => ({
  requireOrgAdmin: async () => {
    calls.push("admin");
    if (!state.admin) throw new Error("Only an org owner or admin can send quotes for e-signature.");
    return { userId: "u1", orgId: "org-1", email: null };
  },
}));
vi.mock("@/lib/billing", () => ({
  requireWriteAllowed: async () => {
    calls.push("plan");
    if (!state.writeAllowed) throw new Error("Your plan does not allow this.");
  },
}));
vi.mock("@/supabase/server", () => ({
  createServiceRoleClient: () => ({
    from: (t: string) => ({
      select: () => ({ eq: (_c: string, org: string) => ({ maybeSingle: async () => { calls.push(`settings:${t}:${org}`); return state.settings; } }) }),
    }),
  }),
}));

import { ESIGN_UNAVAILABLE, requireEsignAccess } from "@/esign/send/access";

const ON = { ESIGN_ENABLED: "true" };

describe("requireEsignAccess", () => {
  beforeEach(() => {
    Object.assign(state, { member: true, admin: true, writeAllowed: true, settings: { data: { enabled: true }, error: null } });
    calls.length = 0;
  });

  it("refuses everything while ESIGN_ENABLED is off, before any lookup", async () => {
    await expect(requireEsignAccess("read", {})).rejects.toThrow(ESIGN_UNAVAILABLE);
    expect(calls).toEqual([]);
  });

  it("hidden by default: no settings row (every existing and new org) refuses", async () => {
    state.settings = { data: null, error: null };
    await expect(requireEsignAccess("read", ON)).rejects.toThrow(ESIGN_UNAVAILABLE);
    await expect(requireEsignAccess("write", ON)).rejects.toThrow(ESIGN_UNAVAILABLE);
  });

  it("enabled=false refuses, and a settings read error fails closed", async () => {
    state.settings = { data: { enabled: false }, error: null };
    await expect(requireEsignAccess("read", ON)).rejects.toThrow(ESIGN_UNAVAILABLE);
    state.settings = { data: null, error: { message: "timeout" } };
    await expect(requireEsignAccess("read", ON)).rejects.toThrow(ESIGN_UNAVAILABLE);
  });

  it("read: member -> opt-in -> owner/admin; no plan check (review S3)", async () => {
    await expect(requireEsignAccess("read", ON)).resolves.toMatchObject({ orgId: "org-1" });
    expect(calls).toEqual(["member", "settings:esign_org_settings:org-1", "admin"]);
  });

  it("read: a plain member is refused with the generic message (review S3)", async () => {
    state.admin = false;
    await expect(requireEsignAccess("read", ON)).rejects.toThrow(ESIGN_UNAVAILABLE);
  });

  it("write: member -> opt-in -> owner/admin -> plan", async () => {
    await expect(requireEsignAccess("write", ON)).resolves.toMatchObject({ orgId: "org-1" });
    expect(calls).toEqual(["member", "settings:esign_org_settings:org-1", "admin", "plan"]);
  });

  it("an ordinary member of an org WITHOUT opt-in learns nothing: the opt-in check runs before the role check", async () => {
    state.admin = false;
    state.settings = { data: null, error: null };
    await expect(requireEsignAccess("write", ON)).rejects.toThrow(ESIGN_UNAVAILABLE);
    expect(calls).not.toContain("admin");
  });

  it.each([
    ["not signed in", () => { state.member = false; }],
    ["not an admin", () => { state.admin = false; }],
    ["plan not writable", () => { state.writeAllowed = false; }],
    ["no opt-in row", () => { state.settings = { data: null, error: null }; }],
  ])("every write refusal is the same generic message: %s", async (_l, arrange) => {
    arrange();
    const err = await requireEsignAccess("write", ON).catch((e: Error) => e);
    expect((err as Error).message).toBe(ESIGN_UNAVAILABLE);
  });
});
