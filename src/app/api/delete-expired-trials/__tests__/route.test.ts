import { beforeEach, describe, expect, it, vi } from "vitest";

const deleteOrganizationById = vi.fn();
const expired = [
  { id: "org-1", name: "Trial One", trial_ends_at: "2026-10-01T00:00:00Z" },
  { id: "org-held", name: "Trial Held", trial_ends_at: "2026-10-02T00:00:00Z" },
  { id: "org-3", name: "Trial Three", trial_ends_at: "2026-10-03T00:00:00Z" },
];

vi.mock("@/lib/internal-auth", () => ({
  assertInternalAuth: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("@/lib/delete-organization", () => ({ deleteOrganizationById: (...a: unknown[]) => deleteOrganizationById(...a) }));
vi.mock("@/supabase/server", () => ({
  createServiceRoleClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ lt: async () => ({ data: expired, error: null }) }) }) }),
  }),
}));

import { GET } from "../route";

describe("delete-expired-trials with e-sign retention", () => {
  beforeEach(() => deleteOrganizationById.mockReset());

  it("deletes every expired trial as before when nothing is held", async () => {
    deleteOrganizationById.mockResolvedValue({ ok: true });
    const body = await (await GET(new Request("http://x/api/delete-expired-trials"))).json();
    expect(deleteOrganizationById).toHaveBeenCalledTimes(3);
    expect(body.deletedCount).toBe(3);
    expect(body.skippedRetentionCount).toBe(0);
    expect(body.results.every((r: { skipped?: string }) => r.skipped === undefined)).toBe(true);
  });

  it("skips a held org and still deletes the others", async () => {
    deleteOrganizationById.mockImplementation(async (_db: unknown, id: string) =>
      id === "org-held" ? { ok: false, retained: true, error: "Signed e-sign evidence is retained until 2027-01-02, so nothing was deleted." } : { ok: true },
    );
    const body = await (await GET(new Request("http://x/api/delete-expired-trials"))).json();
    expect(deleteOrganizationById.mock.calls.map((c) => c[1])).toEqual(["org-1", "org-held", "org-3"]);
    expect(body.deletedCount).toBe(2);
    expect(body.skippedRetentionCount).toBe(1);
    const held = body.results.find((r: { orgId: string }) => r.orgId === "org-held");
    expect(held).toMatchObject({ ok: false, retained: true, skipped: "retention" });
  });

  it("reports an ordinary failure without marking it as a retention skip", async () => {
    deleteOrganizationById.mockImplementation(async (_db: unknown, id: string) => (id === "org-3" ? { ok: false, error: "boom" } : { ok: true }));
    const body = await (await GET(new Request("http://x/api/delete-expired-trials"))).json();
    expect(body.deletedCount).toBe(2);
    expect(body.skippedRetentionCount).toBe(0);
    expect(body.results.find((r: { orgId: string }) => r.orgId === "org-3").skipped).toBeUndefined();
  });
});
