import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const actor = vi.hoisted(() => ({ roles: new Set<string>(), demo: null as unknown }));
vi.mock("@/app/newquip-grower/actor", () => ({
  authoriseActor: async () => ({ orgId: "o1", userId: "u", email: "u@x", roles: actor.roles, demo: actor.demo }),
  errText: (e: unknown) => (e instanceof Error ? e.message : "x"),
}));
const query = { select: () => query, eq: () => query, order: () => query, maybeSingle: async () => ({ data: null, error: null }), then: (r: (v: unknown) => unknown) => r({ data: [], error: null }) };
vi.mock("@/supabase/server", () => ({ createServiceRoleClient: () => ({ from: () => query }) }));
import { loadBuilderAction, testRuleSetAction, createProductAction, publishProductVersionAction } from "../../../app/newquip-grower/builder/actions";

describe("builder actions: access (review F3)", () => {
  it("a Rep cannot read the catalogue, run the test panel, author or publish", async () => {
    actor.roles = new Set(["rep"]); actor.demo = null;
    expect((await loadBuilderAction()).ok).toBe(false);
    expect((await testRuleSetAction({ rules: [], configuration: {} })).ok).toBe(false);
    expect((await createProductAction({ key: "ab", name: "x", kind: "ITEM", components: [], reason: "r" })).ok).toBe(false);
    expect((await publishProductVersionAction("v")).ok).toBe(false);
  });
  it("an Estimator can read but not publish; a Manager can read; Demo Mode can do neither", async () => {
    actor.roles = new Set(["rep", "estimator"]); actor.demo = null;
    const r = await loadBuilderAction(); expect(r.ok).toBe(true); expect(r.data?.canPublish).toBe(false);
    expect((await publishProductVersionAction("v")).error).toMatch(/Only a Manager/);
    actor.roles = new Set(["rep", "estimator", "manager"]); expect((await loadBuilderAction()).data?.canPublish).toBe(true);
    actor.demo = { ownerEmail: "o@x" }; expect((await loadBuilderAction()).ok).toBe(false);
  });
});
