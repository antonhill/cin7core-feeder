import { describe, expect, it, vi } from "vitest";
import { decideProductionWrite, isProtectedTarget, isUnrestrictedProduction, parseAllowlist, PRODUCTION_WRITE_ALLOWLIST, PRODUCTION_WRITES_FLAG, type WriteTarget } from "../production-write-control";
import { currentWritePermit, protectedWriteRefusal, runWithWritePermit } from "../production-write-permit";
import { NEWQUIP_POC_CIN7_INSTANCE_ID, NEWQUIP_POC_ORG_IDS } from "@/newquip/access";
import { NEWQUIP_REQUIRED_SUPABASE_REF } from "@/lib/projects/write-flag";

vi.mock("server-only", () => ({}));

const ORG = NEWQUIP_POC_ORG_IDS[0], INST = NEWQUIP_POC_CIN7_INSTANCE_ID, ACCT = "11111111-2222-3333-4444-555555555555";
const URL = `https://${NEWQUIP_REQUIRED_SUPABASE_REF}.supabase.co`;
const base = { VERCEL_ENV: "production", SUPABASE_URL: URL, NEXT_PUBLIC_SUPABASE_URL: URL, [PRODUCTION_WRITES_FLAG]: "true", [PRODUCTION_WRITE_ALLOWLIST]: `${ORG}:${INST}:${ACCT}` };
const target: WriteTarget = { orgId: ORG, instanceId: INST, accountId: ACCT, activeInstanceIds: [INST] };
const verdict = (env: Record<string, string | undefined>, t: WriteTarget = target) => decideProductionWrite(env, t);

describe("production write control: fail closed", () => {
  it("allows only when every condition holds", () => expect(verdict(base)).toEqual({ allowed: true }));
  it("is OFF with nothing configured, and with the switch anything other than exactly true", () => {
    expect(verdict({}).allowed).toBe(false);
    for (const v of [undefined, "", "TRUE", "1", "yes", " true", "false"]) expect(verdict({ ...base, [PRODUCTION_WRITES_FLAG]: v }).allowed, String(v)).toBe(false);
  });
  it("is never allowed outside an unrestricted Production (Preview, local, the UAT deployment)", () => {
    for (const env of [{ ...base, VERCEL_ENV: "preview" }, { ...base, VERCEL_ENV: undefined }, { ...base, CIN7_CREDENTIAL_STORE: "uat" }, { ...base, VERCEL_ENV: "Production" }]) expect(verdict(env).allowed).toBe(false);
    expect(isUnrestrictedProduction(base)).toBe(true);
  });
  it("needs the approved database and a not-read-only gateway", () => {
    expect(verdict({ ...base, SUPABASE_URL: "https://aaaaaaaaaaaaaaaaaaaa.supabase.co" }).allowed).toBe(false);
    expect(verdict({ ...base, NEXT_PUBLIC_SUPABASE_URL: undefined }).allowed).toBe(false);
    expect(verdict({ ...base, CIN7_READ_ONLY: "false" }).allowed).toBe(false);
  });
  it("an empty, missing or malformed allowlist denies everything, even when another entry is fine", () => {
    for (const raw of [undefined, "", "   ", "garbage", `${ORG}:${INST}`, `${ORG}:${INST}:not-a-guid`, `${ORG}:${INST}:${ACCT},oops`, `${ORG}:${INST}:${ACCT},`]) expect(verdict({ ...base, [PRODUCTION_WRITE_ALLOWLIST]: raw }).allowed, String(raw)).toBe(false);
    expect(parseAllowlist(`${ORG}:${INST}:${ACCT},${ORG}:${INST}:${ACCT}`).valid).toBe(true);
  });
  it("denies an unlisted organisation or instance", () => {
    expect(verdict(base, { ...target, instanceId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", activeInstanceIds: ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"] }).allowed).toBe(false);
    expect(verdict(base, { ...target, orgId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" }).allowed).toBe(false);
  });
  it("company identity: a credential for a different Cin7 company, or an unreadable one, is denied", () => {
    expect(verdict(base, { ...target, accountId: "99999999-2222-3333-4444-555555555555" }).allowed).toBe(false);
    expect(verdict(base, { ...target, accountId: null }).allowed).toBe(false);
    expect(verdict(base, { ...target, accountId: "not a guid" }).allowed).toBe(false);
    expect(verdict(base, { ...target, accountId: ACCT.toUpperCase() }).allowed).toBe(true);   // case is not identity
  });
  it("must be the organisation's ONLY active instance", () => {
    for (const active of [null, [], [INST, "cccccccc-cccc-cccc-cccc-cccccccccccc"], ["cccccccc-cccc-cccc-cccc-cccccccccccc"]]) expect(verdict(base, { ...target, activeInstanceIds: active }).allowed, JSON.stringify(active)).toBe(false);
  });
  it("protects the NewQuip organisation and instance by id", () => {
    expect(isProtectedTarget({ orgId: ORG })).toBe(true); expect(isProtectedTarget({ instanceId: INST })).toBe(true);
    expect(isProtectedTarget({ orgId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", instanceId: "cccccccc-cccc-cccc-cccc-cccccccccccc" })).toBe(false);
    expect(isProtectedTarget({})).toBe(false);
  });
});

describe("the gateway check", () => {
  const creds = { orgId: ORG, instanceId: INST };
  it("refuses a Production write for the NewQuip company without a permit, whatever the switches say", () => {
    expect(protectedWriteRefusal(base, creds)).toMatch(/need an approved, confirmed write/);
    expect(protectedWriteRefusal({ VERCEL_ENV: "production", NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED: "true", NEWQUIP_CIN7_WRITES_ENABLED: "true" }, creds)).not.toBeNull();   // the unknown Toolbox quote switch cannot open it
  });
  it("lets other organisations, untagged diagnostics, Preview and the UAT deployment through untouched", () => {
    expect(protectedWriteRefusal(base, { orgId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", instanceId: "cccccccc-cccc-cccc-cccc-cccccccccccc" })).toBeNull();
    expect(protectedWriteRefusal(base, {})).toBeNull();
    expect(protectedWriteRefusal({ ...base, VERCEL_ENV: "preview" }, creds)).toBeNull();
    expect(protectedWriteRefusal({ ...base, CIN7_CREDENTIAL_STORE: "uat" }, creds)).toBeNull();
  });
  it("a permit opens exactly its own target and only inside its scope", async () => {
    const permit = { orgId: ORG, instanceId: INST, action: "quote.submit", confirmationId: "c1" };
    await runWithWritePermit(permit, async () => {
      expect(currentWritePermit()).toEqual(permit);
      expect(protectedWriteRefusal(base, creds)).toBeNull();
      expect(protectedWriteRefusal(base, { orgId: ORG, instanceId: "dddddddd-dddd-dddd-dddd-dddddddddddd" })).not.toBeNull();   // another instance of the org is not covered
    });
    expect(currentWritePermit()).toBeUndefined();
    expect(protectedWriteRefusal(base, creds)).not.toBeNull();
  });
  it("a permit does not leak into a concurrent request", async () => {
    const permit = { orgId: ORG, instanceId: INST, action: "a", confirmationId: "c" };
    const [a, b] = await Promise.all([runWithWritePermit(permit, async () => { await new Promise((r) => setTimeout(r, 10)); return protectedWriteRefusal(base, creds); }), (async () => { await new Promise((r) => setTimeout(r, 5)); return protectedWriteRefusal(base, creds); })()]);
    expect(a).toBeNull(); expect(b).not.toBeNull();
  });
});
