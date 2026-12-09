import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "@/lib/projects/__tests__/fake-db";
import { requireModuleAccess } from "@/lib/authorization";
import { requireOrgAdmin } from "@/lib/require-org-admin";
import { resolveActing } from "@/lib/demo-mode/context";
import { resolveRoles } from "@/lib/approvals/role-store";
import { requireAal2 } from "@/lib/require-privileged";

// The REAL Manager-confirmation actions: Manager-only, never in Demo Mode, two-factor required to CONFIRM; the environment is not Production here, so nothing can be issued either way.
let db: FakeDb;
vi.mock("server-only", () => ({}));
vi.mock("@/lib/authorization", () => ({ requireModuleAccess: vi.fn() }));
vi.mock("@/lib/require-org-admin", () => ({ requireOrgAdmin: vi.fn() }));
vi.mock("@/lib/require-privileged", () => ({ requireAal2: vi.fn(async () => undefined) }));
vi.mock("@/newquip/require-newquip-poc-org", () => ({ requireNewquipPocOrg: vi.fn(async () => ({ orgId: "org-a" })) }));
vi.mock("@/supabase/server", () => ({ createServiceRoleClient: () => db }));
vi.mock("@/lib/activity-log", () => ({ logActivity: vi.fn(() => Promise.resolve()) }));
vi.mock("@/lib/approvals/role-store", () => ({ resolveRoles: vi.fn(), canSeeCosts: vi.fn(async () => true) }));
vi.mock("@/lib/approvals/role-switch-store", () => ({ narrowTier: vi.fn(async () => true), resolveSwitchState: vi.fn(async () => null) }));
vi.mock("@/lib/demo-mode/context", async (orig) => ({ ...(await orig<typeof import("@/lib/demo-mode/context")>()), resolveActing: vi.fn() }));
import * as a from "../write-confirmation-actions";

const QID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", HASH = "a".repeat(64);
const as = (email: string, roles: string[], admin: boolean, demo: unknown = null) => {
  vi.mocked(requireModuleAccess).mockResolvedValue({ orgId: "org-a", userId: "u1", email } as never);
  vi.mocked(resolveActing).mockResolvedValue({ orgId: "org-a", userId: "u1", email, tier: admin ? "admin" : "member", demo } as never);
  vi.mocked(requireOrgAdmin).mockImplementation(async () => { if (!admin) throw new Error("no"); return undefined as never; });
  vi.mocked(resolveRoles).mockResolvedValue(new Set(roles) as never);
};
beforeEach(() => { db = new FakeDb(); db.rows("quotes").push({ id: QID, org_id: "org-a", status: "draft", instance_id: "i1", customer_name: "F", location: "L", updated_at: "x" } as never); vi.mocked(requireAal2).mockReset().mockResolvedValue(undefined as never); });

describe("Production write confirmation actions", () => {
  it("a Rep or Estimator (any non-Manager) cannot see, preview or confirm", async () => {
    for (const [roles, admin] of [[["REP"], false], [["ESTIMATOR"], false], [["REP", "ESTIMATOR"], false], [["MANAGER"], false]] as Array<[string[], boolean]>) {
      as("p@x.test", roles, admin);
      for (const r of [await a.getWriteConfirmationOverviewAction(), await a.previewProductionWriteAction(QID), await a.confirmProductionWriteAction(QID, HASH, "a sufficient reason")]) { expect(r.ok).toBe(false); expect(r.error).toMatch(/Only a Manager/); }
    }
  });
  it("is unavailable in Demo Mode, even for a Manager identity", async () => {
    as("m@x.test", ["MANAGER"], true, { ownerEmail: "o@x.test", ownerUserId: "o", actorName: "d" });
    expect((await a.getWriteConfirmationOverviewAction()).error).toMatch(/Demo Mode/);
  });
  it("confirming needs a two-factor session", async () => {
    as("m@x.test", ["REP", "ESTIMATOR", "MANAGER"], true);
    vi.mocked(requireAal2).mockRejectedValue(new Error("Two-factor authentication is required"));
    expect((await a.confirmProductionWriteAction(QID, HASH, "a sufficient reason")).error).toMatch(/Two-factor/);
  });
  it("a Manager sees the overview and a preview, but outside Production no confirmation is issued", async () => {
    as("m@x.test", ["REP", "ESTIMATOR", "MANAGER"], true);
    const o = await a.getWriteConfirmationOverviewAction(); expect(o.ok).toBe(true); expect(o.data!.quotes.map((q) => q.id)).toEqual([QID]);
    const p = await a.previewProductionWriteAction(QID); expect(p.ok).toBe(true); expect(p.data!.control.state).toBe("NOT_APPLICABLE");
    const c = await a.confirmProductionWriteAction(QID, p.data!.payloadHash, "a sufficient reason"); expect(c.ok).toBe(false); expect(c.error).toMatch(/is needed here/i);
    expect(db.rows("newquip_write_confirmations") ?? []).toHaveLength(0);
  });
  it("rejects malformed ids and hashes before touching anything", async () => {
    as("m@x.test", ["MANAGER"], true);
    expect((await a.previewProductionWriteAction("../x")).ok).toBe(false);
    expect((await a.confirmProductionWriteAction(QID, "short", "a sufficient reason")).error).toMatch(/not valid/);
  });
});
