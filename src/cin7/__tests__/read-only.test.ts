import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const acquire = vi.fn(async () => "granted" as const);
vi.mock("@/cin7/rate-limit", () => ({ acquireCin7Slot: () => acquire(), reportCin7RateLimitCooldown: vi.fn() }));

import { cin7RawRequest, cin7Request } from "@/cin7/http";
import { cin7ReadOnly } from "@/cin7/read-only";

const creds = { accountId: "a", applicationKey: "k", baseUrl: "https://inventory.dearsystems.com/ExternalApi/v2" };
const UAT = "https://bsjxshhpsvdecwtevrer.supabase.co";
const PROD = "https://pnzwjqjovxxdikxtfngq.supabase.co";
const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));

beforeEach(() => { vi.stubGlobal("fetch", fetchMock); fetchMock.mockClear(); acquire.mockClear(); vi.stubEnv("CIN7_READ_ONLY", ""); vi.stubEnv("SUPABASE_URL", PROD); vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", PROD); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("Cin7 read-only deployments", () => {
  it("is decided by the UAT database wiring or by any non-blank CIN7_READ_ONLY", () => {
    expect(cin7ReadOnly({ SUPABASE_URL: UAT })).toBe(true);
    expect(cin7ReadOnly({ NEXT_PUBLIC_SUPABASE_URL: UAT.toUpperCase() })).toBe(true);
    expect(cin7ReadOnly({ SUPABASE_URL: UAT, CIN7_READ_ONLY: "" })).toBe(true);
    for (const v of ["true", "1", "false", "0", "ture"]) expect(cin7ReadOnly({ SUPABASE_URL: PROD, CIN7_READ_ONLY: v })).toBe(true);
    expect(cin7ReadOnly({ SUPABASE_URL: PROD, NEXT_PUBLIC_SUPABASE_URL: PROD, CIN7_READ_ONLY: "  " })).toBe(false);
  });

  for (const [how, name, value] of [["UAT database", "SUPABASE_URL", UAT], ["switch", "CIN7_READ_ONLY", "true"]] as const) {
    it(`refuses every modifying method before any network or rate-limit call (${how})`, async () => {
      vi.stubEnv(name, value);
      for (const method of ["POST", "PUT", "DELETE", "PATCH", "HEAD", "get", ""]) {
        await expect(cin7Request(creds, "/sale", { method: method as "POST", body: {} })).rejects.toThrow(/read-only/);
      }
      expect(fetchMock).not.toHaveBeenCalled();
      expect(acquire).not.toHaveBeenCalled();
    });

    it(`still sends reads (${how})`, async () => {
      vi.stubEnv(name, value);
      await cin7Request(creds, "/supplier");
      await cin7Request(creds, "/supplier", { method: "GET" });
      await cin7RawRequest(creds, "/me");
      expect(fetchMock).toHaveBeenCalledTimes(3);
      for (const call of fetchMock.mock.calls as unknown as [string, RequestInit][]) expect(call[1].method).toBe("GET");
    });
  }

  it("leaves a deployment that is not read-only unchanged", async () => {
    await cin7Request(creds, "/sale", { method: "POST", body: {} });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
