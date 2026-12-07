import { describe, it, expect, vi, afterEach } from "vitest";
import { resolveDeploymentProfile, parseOrgIdList, parseNameList } from "@/lib/deployment-profile";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
async function loadAccess() { vi.resetModules(); return await import("@/newquip/access"); }

describe("resolveDeploymentProfile", () => {
  it("defaults to toolbox when unset or blank", () => {
    expect(resolveDeploymentProfile({})).toBe("toolbox");
    expect(resolveDeploymentProfile({ DEPLOYMENT_PROFILE: " " })).toBe("toolbox");
  });
  it("accepts the two known profiles", () => {
    expect(resolveDeploymentProfile({ DEPLOYMENT_PROFILE: "toolbox" })).toBe("toolbox");
    expect(resolveDeploymentProfile({ DEPLOYMENT_PROFILE: "newquip" })).toBe("newquip");
  });
  it("fails closed on anything else (typos, case)", () => {
    expect(() => resolveDeploymentProfile({ DEPLOYMENT_PROFILE: "NewQuip" })).toThrow(/Unknown DEPLOYMENT_PROFILE/);
    expect(() => resolveDeploymentProfile({ DEPLOYMENT_PROFILE: "newqiup" })).toThrow();
  });
});

describe("list parsing", () => {
  it("keeps only well-formed uuids, lower-cased", () => {
    expect(parseOrgIdList(` ${A.toUpperCase()}, not-a-uuid ,${B},`)).toEqual([A, B]);
    expect(parseOrgIdList(undefined)).toEqual([]);
  });
  it("splits names", () => { expect(parseNameList("a, b ,,c")).toEqual(["a", "b", "c"]); expect(parseNameList(undefined)).toEqual([]); });
});

describe("newquip/access under each profile", () => {
  it("toolbox profile (default) is unchanged: the built-in org is NewQuip, denylist present", async () => {
    const m = await loadAccess();
    expect(m.isNewquipPocOrg("e1aea782-d095-47ad-90fb-4fa65c9bf855")).toBe(true);
    expect(m.isNewquipPocOrg(A)).toBe(false);
  });
  it("newquip profile reads org ids only from NEWQUIP_ORG_IDS and ignores the built-in id", async () => {
    vi.stubEnv("DEPLOYMENT_PROFILE", "newquip"); vi.stubEnv("NEWQUIP_ORG_IDS", A);
    const m = await loadAccess();
    expect(m.isNewquipPocOrg(A)).toBe(true);
    expect(m.isNewquipPocOrg("e1aea782-d095-47ad-90fb-4fa65c9bf855")).toBe(false);
    expect(m.OPERATIONAL_CUSTOMER_DENYLIST).toEqual([]);
  });
  it("newquip profile with no or malformed NEWQUIP_ORG_IDS: nobody is a NewQuip org (fail closed)", async () => {
    vi.stubEnv("DEPLOYMENT_PROFILE", "newquip");
    let m = await loadAccess();
    expect(m.NEWQUIP_POC_ORG_IDS).toEqual([]);
    expect(m.isNewquipPocOrg(A)).toBe(false);
    expect(m.NEWQUIP_POC_CIN7_INSTANCE_ID).toBe("");
    vi.stubEnv("NEWQUIP_ORG_IDS", "garbage");
    m = await loadAccess();
    expect(m.NEWQUIP_POC_ORG_IDS).toEqual([]);
  });
  it("newquip profile warns (server log) when org ids or the operational-customer denylist are empty", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("DEPLOYMENT_PROFILE", "newquip");
    await loadAccess();
    const msgs = warn.mock.calls.map((c) => String(c[0]));
    expect(msgs.some((m) => m.includes("NEWQUIP_ORG_IDS"))).toBe(true);
    expect(msgs.some((m) => m.includes("NEWQUIP_OPERATIONAL_CUSTOMER_DENYLIST"))).toBe(true);
    warn.mockClear();
    vi.stubEnv("NEWQUIP_ORG_IDS", A); vi.stubEnv("NEWQUIP_OPERATIONAL_CUSTOMER_DENYLIST", "Foo");
    await loadAccess();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
  it("an unknown profile makes the module refuse to load", async () => {
    vi.stubEnv("DEPLOYMENT_PROFILE", "typo");
    await expect(loadAccess()).rejects.toThrow(/Unknown DEPLOYMENT_PROFILE/);
  });
  it("newquip profile takes instance id and denylist from the environment", async () => {
    vi.stubEnv("DEPLOYMENT_PROFILE", "newquip"); vi.stubEnv("NEWQUIP_ORG_IDS", A); vi.stubEnv("NEWQUIP_CIN7_INSTANCE_ID", B); vi.stubEnv("NEWQUIP_OPERATIONAL_CUSTOMER_DENYLIST", "Foo, Bar");
    const m = await loadAccess();
    expect(m.NEWQUIP_POC_CIN7_INSTANCE_ID).toBe(B);
    expect(m.OPERATIONAL_CUSTOMER_DENYLIST).toEqual(["Foo", "Bar"]);
  });
});
