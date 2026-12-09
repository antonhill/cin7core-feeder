import { describe, expect, it, vi } from "vitest";
import { FakeDb } from "@/lib/projects/__tests__/fake-db";
import { consumeWriteConfirmation, issueWriteConfirmation, payloadHash, stableStringify } from "../write-confirmation";
import { guardProductionCin7Write } from "../production-write-guard";
import { currentWritePermit, runWithWritePermit, type WritePermit } from "../production-write-permit";
import { decideProductionWrite, PRODUCTION_WRITE_ALLOWLIST, PRODUCTION_WRITES_FLAG } from "../production-write-control";
import { NEWQUIP_POC_CIN7_INSTANCE_ID as INST, NEWQUIP_POC_ORG_IDS } from "@/newquip/access";
import { NEWQUIP_REQUIRED_SUPABASE_REF } from "@/lib/projects/write-flag";

vi.mock("server-only", () => ({}));
const ORG = NEWQUIP_POC_ORG_IDS[0], ACCT = "11111111-2222-3333-4444-555555555555";
const URL = `https://${NEWQUIP_REQUIRED_SUPABASE_REF}.supabase.co`;
const PROD = { VERCEL_ENV: "production", SUPABASE_URL: URL, NEXT_PUBLIC_SUPABASE_URL: URL, [PRODUCTION_WRITES_FLAG]: "true", [PRODUCTION_WRITE_ALLOWLIST]: `${ORG}:${INST}:${ACCT}` };
const payload = { quoteId: "q1", lines: [{ sku: "A", qty: 2 }] };
const T = { orgId: ORG, instanceId: INST, action: "quote.submit", payloadHash: payloadHash(payload) };
const WHY = "Approved by the owner for the pilot";
const err = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } return undefined; };
const withInstance = (db: FakeDb, over: Record<string, unknown> = {}) => (db.rows("cin7_instances") as unknown[]).push({ id: INST, org_id: ORG, account_id: ACCT, active: true, ...over });

describe("payload hash", () => {
  it("is independent of key order and changes with any value", () => {
    expect(payloadHash({ a: 1, b: { c: 2, d: [1, 2] } })).toBe(payloadHash({ b: { d: [1, 2], c: 2 }, a: 1 }));
    expect(payloadHash({ a: 1 })).not.toBe(payloadHash({ a: 2 }));
    expect(stableStringify({ a: undefined, b: 1 })).toBe('{"b":1}');
  });
});

describe("single-use Manager confirmation", () => {
  it("is spent once, by someone other than the confirming Manager, for exactly the confirmed write", async () => {
    const db = new FakeDb(); const id = await issueWriteConfirmation(db as never, T, { email: "Mgr@x.test" }, WHY);
    expect(await err(consumeWriteConfirmation(db as never, id, T, { email: "mgr@x.test" }))).toMatch(/different Manager/);
    expect(await err(consumeWriteConfirmation(db as never, id, { ...T, payloadHash: payloadHash({ other: 1 }) }, { email: "rep@x.test" }))).toMatch(/not valid for this write/);
    expect(await err(consumeWriteConfirmation(db as never, id, { ...T, action: "invoice.post" }, { email: "rep@x.test" }))).toMatch(/not valid for this write/);
    expect(await err(consumeWriteConfirmation(db as never, id, T, { email: "rep@x.test" }))).toBeUndefined();
    expect(await err(consumeWriteConfirmation(db as never, id, T, { email: "rep@x.test" }))).toMatch(/already used/);
    expect(db.rows("newquip_write_confirmations")[0]).toMatchObject({ confirmed_by_email: "mgr@x.test", consumed_by_email: "rep@x.test" });
  });
  it("expires, is org-scoped, and a missing or short reason is refused", async () => {
    const db = new FakeDb(); const t0 = new Date("2026-12-09T08:00:00Z");
    const id = await issueWriteConfirmation(db as never, T, { email: "mgr@x.test" }, WHY, t0);
    expect(await err(consumeWriteConfirmation(db as never, id, T, { email: "rep@x.test" }, new Date("2026-12-09T08:10:01Z")))).toMatch(/expired/);
    expect(await err(consumeWriteConfirmation(db as never, id, { ...T, orgId: "other-org" }, { email: "rep@x.test" }))).toMatch(/does not exist for this organisation/);
    expect(await err(consumeWriteConfirmation(db as never, "", T, { email: "rep@x.test" }))).toMatch(/needs a Manager confirmation/);
    expect(await err(issueWriteConfirmation(db as never, T, { email: "mgr@x.test" }, "short"))).toMatch(/reason/);
  });
});

describe("the Production write guard", () => {
  const actor = { userId: "u", email: "rep@x.test" };
  const run = (db: FakeDb, env: Record<string, string | undefined>, confirmationId: string | null) => guardProductionCin7Write(db as never, env, { orgId: ORG, instanceId: INST, action: "quote.submit", payload, confirmationId, actor });
  it("does not apply outside Production, or to other organisations", async () => {
    const db = new FakeDb();
    expect(await run(db, { VERCEL_ENV: "preview" }, null)).toEqual({ ok: true, production: false });
    expect(await guardProductionCin7Write(db as never, PROD, { orgId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", instanceId: "cccccccc-cccc-cccc-cccc-cccccccccccc", action: "x", payload, confirmationId: null, actor })).toEqual({ ok: true, production: false });
  });
  it("with nothing configured (today's Production) every NewQuip write is refused and nothing is permitted", async () => {
    const db = new FakeDb(); withInstance(db);
    const r = await run(db, { VERCEL_ENV: "production", NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED: "true" }, "whatever");
    expect(r).toMatchObject({ ok: false }); expect((r as { error: string }).error).toMatch(/switched off.*Nothing was sent to Cin7/);
    expect(currentWritePermit()).toBeUndefined();
  });
  it("refuses without a confirmation, with someone else's, and for a different company, and records no permit", async () => {
    const db = new FakeDb(); withInstance(db);
    expect((await run(db, PROD, null) as { error: string }).error).toMatch(/needs a Manager confirmation/);
    const other = new FakeDb(); withInstance(other, { account_id: "99999999-2222-3333-4444-555555555555" });
    const id = await issueWriteConfirmation(other as never, T, { email: "mgr@x.test" }, WHY);
    expect((await run(other, PROD, id) as { error: string }).error).toMatch(/not the one that was approved/);
    expect(currentWritePermit()).toBeUndefined(); expect(db.rows("activity_log")).toHaveLength(0);
  });
  it("a second active instance blocks the write", async () => {
    const db = new FakeDb(); withInstance(db); (db.rows("cin7_instances") as unknown[]).push({ id: "cccccccc-cccc-cccc-cccc-cccccccccccc", org_id: ORG, account_id: ACCT, active: true });
    const id = await issueWriteConfirmation(db as never, T, { email: "mgr@x.test" }, WHY);
    expect((await run(db, PROD, id) as { error: string }).error).toMatch(/exactly one active/);
  });
  it("when everything holds: audits first, spends the confirmation, and holds the permit", async () => {
    const db = new FakeDb(); withInstance(db);
    const id = await issueWriteConfirmation(db as never, T, { email: "mgr@x.test" }, WHY);
    expect(decideProductionWrite(PROD, { orgId: ORG, instanceId: INST, accountId: ACCT, activeInstanceIds: [INST] }).allowed).toBe(true);
    const r = await run(db, PROD, id);
    expect(r).toEqual({ ok: true, production: true, permit: { orgId: ORG, instanceId: INST, action: "quote.submit", confirmationId: id } });
    expect(currentWritePermit()).toBeUndefined();   // the guard never enters the permit for its caller
    await runWithWritePermit((r as { permit: WritePermit }).permit, async () => expect(currentWritePermit()).toMatchObject({ action: "quote.submit" }));
    expect(db.rows("activity_log")[0]).toMatchObject({ action: "newquip.production_cin7_write_permitted" });
    expect(db.rows("newquip_write_confirmations")[0]).toMatchObject({ consumed_by_email: "rep@x.test" });
    expect(await err(consumeWriteConfirmation(db as never, id, T, { email: "rep@x.test" }))).toMatch(/already used/);
  });
});
