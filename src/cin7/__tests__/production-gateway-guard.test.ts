import { afterEach, describe, expect, it, vi } from "vitest";
import { cin7Request } from "../http";
import { runWithWritePermit } from "@/lib/projects/production-write-permit";
import { NEWQUIP_POC_CIN7_INSTANCE_ID as INST, NEWQUIP_POC_ORG_IDS } from "@/newquip/access";

vi.mock("server-only", () => ({}));
vi.mock("@/cin7/rate-limit", () => ({ acquireCin7Slot: vi.fn(async () => "granted"), reportCin7RateLimitCooldown: vi.fn(async () => undefined) }));
const ORG = NEWQUIP_POC_ORG_IDS[0];
const base = { accountId: "11111111-2222-3333-4444-555555555555", applicationKey: "k", baseUrl: "https://example.invalid" };
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("Cin7 gateway: Production writes for the NewQuip company", () => {
  it("a POST/PUT/DELETE with NewQuip credentials is refused before any network call, even with every Toolbox switch on", async () => {
    vi.stubEnv("VERCEL_ENV", "production"); vi.stubEnv("NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED", "true"); vi.stubEnv("NEWQUIP_CIN7_WRITES_ENABLED", "true");
    const fetchSpy = vi.fn(); vi.stubGlobal("fetch", fetchSpy);
    for (const method of ["POST", "PUT", "DELETE", "PATCH"] as const) {
      await expect(cin7Request({ ...base, orgId: ORG, instanceId: INST }, "/sale", { method, body: {} })).rejects.toThrow(/need an approved, confirmed write/);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("other organisations' credentials are unaffected, and so is the same company outside Production", async () => {
    const ok = () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    vi.stubEnv("VERCEL_ENV", "production");
    const f1 = vi.fn(async () => ok()); vi.stubGlobal("fetch", f1);
    await cin7Request({ ...base, orgId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", instanceId: "cccccccc-cccc-cccc-cccc-cccccccccccc" }, "/sale", { method: "POST", body: {} });
    expect(f1).toHaveBeenCalledTimes(1);
    vi.stubEnv("VERCEL_ENV", "preview");
    const f2 = vi.fn(async () => ok()); vi.stubGlobal("fetch", f2);
    await cin7Request({ ...base, orgId: ORG, instanceId: INST }, "/sale", { method: "POST", body: {} });
    expect(f2).toHaveBeenCalledTimes(1);
  });
  it("reads are never blocked, and a matching permit opens the write", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })); vi.stubGlobal("fetch", f);
    await cin7Request({ ...base, orgId: ORG, instanceId: INST }, "/sale");
    expect(f).toHaveBeenCalledTimes(1);
    await runWithWritePermit({ orgId: ORG, instanceId: INST, action: "x", confirmationId: "c" }, () => cin7Request({ ...base, orgId: ORG, instanceId: INST }, "/sale", { method: "POST", body: {} }));
    expect(f).toHaveBeenCalledTimes(2);
  });
});
