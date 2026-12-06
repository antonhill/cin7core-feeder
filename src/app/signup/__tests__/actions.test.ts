import { beforeEach, describe, expect, it, vi } from "vitest";

// createSelfServeOrgAction: the step /signup runs right after the email code is verified.
const state: {
  user: { id: string } | null;
  membership: { org_id: string } | null;
  rpcError: { message: string } | null;
  rpcCalls: { fn: string; args: Record<string, unknown> }[];
  getUserThrows: boolean;
} = { user: null, membership: null, rpcError: null, rpcCalls: [], getUserThrows: false };

vi.mock("@/supabase/server-session", () => ({
  createSessionClient: async () => ({
    auth: {
      getUser: async () => {
        if (state.getUserThrows) throw new Error("auth down");
        return { data: { user: state.user } };
      },
    },
  }),
}));

vi.mock("@/supabase/server", () => ({
  createServiceRoleClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: table === "org_members" ? state.membership : null });
      return q;
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args });
      return { error: state.rpcError };
    },
  }),
}));

import { createSelfServeOrgAction } from "@/app/signup/actions";

beforeEach(() => {
  state.user = { id: "user-1" };
  state.membership = null;
  state.rpcError = null;
  state.rpcCalls = [];
  state.getUserThrows = false;
});

describe("createSelfServeOrgAction", () => {
  it("creates one org owned by the SIGNED-IN user (never a client-supplied id), trimming the name", async () => {
    const r = await createSelfServeOrgAction("  Spark Demo  ");
    expect(r).toEqual({ ok: true });
    expect(state.rpcCalls).toEqual([{ fn: "create_self_serve_org", args: { p_org_name: "Spark Demo", p_user_id: "user-1" } }]);
  });

  it("refuses an empty name without touching the database", async () => {
    expect(await createSelfServeOrgAction("   ")).toEqual({ ok: false, error: "Organization name is required." });
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("refuses when there is no verified session (code not verified)", async () => {
    state.user = null;
    expect(await createSelfServeOrgAction("Spark Demo")).toEqual({ ok: false, error: "Not signed in." });
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("duplicate prevention: a returning user who already has an org gets ok without a second org", async () => {
    state.membership = { org_id: "org-existing" };
    expect(await createSelfServeOrgAction("Another Name")).toEqual({ ok: true });
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("reports a database failure instead of claiming success", async () => {
    state.rpcError = { message: "insert failed" };
    expect(await createSelfServeOrgAction("Spark Demo")).toEqual({ ok: false, error: "insert failed" });
  });

  it("fails closed when the session check throws", async () => {
    state.getUserThrows = true;
    const r = await createSelfServeOrgAction("Spark Demo");
    expect(r.ok).toBe(false);
    expect(state.rpcCalls).toHaveLength(0);
  });
});
