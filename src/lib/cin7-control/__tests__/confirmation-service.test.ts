import { describe, expect, it, vi } from "vitest";
import { FakeDb } from "@/lib/projects/__tests__/fake-db";
import { confirmToolboxQuoteWrite, listRecentConfirmations, previewToolboxQuoteWrite } from "../confirmation-service";
import { guardProductionCin7Write } from "../production-write-guard";
import { toolboxQuoteSubmitPayload, TOOLBOX_QUOTE_SUBMIT_ACTION } from "../toolbox-quote-payload";
import { PRODUCTION_WRITE_ALLOWLIST, PRODUCTION_WRITES_FLAG } from "../production-write-control";
import { NEWQUIP_POC_CIN7_INSTANCE_ID as INST, NEWQUIP_POC_ORG_IDS } from "@/newquip/access";
import { NEWQUIP_REQUIRED_SUPABASE_REF } from "@/lib/projects/write-flag";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/activity-log", () => ({ logActivityStrict: vi.fn(async () => undefined), logActivity: vi.fn(async () => undefined) }));
const ORG = NEWQUIP_POC_ORG_IDS[0], ACCT = "11111111-2222-3333-4444-555555555555", QID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const URL = `https://${NEWQUIP_REQUIRED_SUPABASE_REF}.supabase.co`;
const PROD = { VERCEL_ENV: "production", SUPABASE_URL: URL, NEXT_PUBLIC_SUPABASE_URL: URL, [PRODUCTION_WRITES_FLAG]: "true", [PRODUCTION_WRITE_ALLOWLIST]: `${ORG}:${INST}:${ACCT}` };
const WHY = "Approved by the owner for the pilot";
const err = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } return undefined; };
function world(over: { status?: string } = {}) {
  const db = new FakeDb();
  db.rows("cin7_instances").push({ id: INST, org_id: ORG, account_id: ACCT, active: true } as never);
  db.rows("quotes").push({ id: QID, org_id: ORG, status: over.status ?? "draft", instance_id: INST, customer_name: "Farm", location: "Main", updated_at: "2026-12-09" } as never);
  db.rows("quote_lines").push({ quote_id: QID, org_id: ORG, line_number: 1, line_type: "product", cin7_product_id: "p1", product_sku: "A", quantity: "2", unit_price: "100.5", discount_pct: 0, tax_rate_pct: 15 } as never);
  return db;
}

describe("Manager confirmation of one Production write", () => {
  it("is not needed (and not issued) outside an unrestricted Production", async () => {
    const db = world(); const p = await previewToolboxQuoteWrite(db as never, { VERCEL_ENV: "preview" }, ORG, QID);
    expect(p.control.state).toBe("NOT_APPLICABLE");
    expect(await err(confirmToolboxQuoteWrite(db as never, { VERCEL_ENV: "preview" }, ORG, QID, p.payloadHash, WHY, { email: "m@x.test" }))).toMatch(/No Manager confirmation is needed/);
    expect(db.rows("newquip_write_confirmations") ?? []).toHaveLength(0);
  });
  it("cannot be given while Production writes are off (the default), and giving one never turns them on", async () => {
    const db = world(); const env = { ...PROD, [PRODUCTION_WRITES_FLAG]: undefined };
    const p = await previewToolboxQuoteWrite(db as never, env, ORG, QID);
    expect(p.control).toMatchObject({ state: "BLOCKED" });
    expect(await err(confirmToolboxQuoteWrite(db as never, env, ORG, QID, p.payloadHash, WHY, { email: "m@x.test" }))).toMatch(/switched off/);
    expect(db.rows("newquip_write_confirmations") ?? []).toHaveLength(0);
  });
  it("when the control would permit it: confirms exactly the reviewed content; a changed quotation, a submitted one or a short reason is refused", async () => {
    const db = world(); const p = await previewToolboxQuoteWrite(db as never, PROD, ORG, QID);
    expect(p.control.state).toBe("READY"); expect(p.summary).toMatchObject({ lineCount: 1, totalExTax: 201 });
    expect(await err(confirmToolboxQuoteWrite(db as never, PROD, ORG, QID, p.payloadHash, "short", { email: "m@x.test" }))).toMatch(/reason/i);
    (db.rows("quote_lines")[0] as Record<string, unknown>).unit_price = "999";
    expect(await err(confirmToolboxQuoteWrite(db as never, PROD, ORG, QID, p.payloadHash, WHY, { email: "m@x.test" }))).toMatch(/changed since you reviewed/);
    (db.rows("quote_lines")[0] as Record<string, unknown>).unit_price = "100.5";
    (db.rows("quotes")[0] as Record<string, unknown>).status = "submitted";
    expect(await err(confirmToolboxQuoteWrite(db as never, PROD, ORG, QID, p.payloadHash, WHY, { email: "m@x.test" }))).toMatch(/cannot be submitted/);
  });
  it("end to end: a different person submits with the code once; the confirming Manager cannot spend it; it cannot be reused or used for changed content", async () => {
    const db = world(); const p = await previewToolboxQuoteWrite(db as never, PROD, ORG, QID);
    const c = await confirmToolboxQuoteWrite(db as never, PROD, ORG, QID, p.payloadHash, WHY, { email: "Mgr@x.test" });
    expect((await listRecentConfirmations(db as never, ORG))[0]).toMatchObject({ confirmed_by_email: "mgr@x.test" });
    const payload = () => toolboxQuoteSubmitPayload({ quoteId: QID, instanceId: INST, customer: "Farm", location: "Main" }, db.rows("quote_lines") as never);
    const w = (email: string) => ({ orgId: ORG, instanceId: INST, action: TOOLBOX_QUOTE_SUBMIT_ACTION, payload: payload(), confirmationId: c.confirmationId, actor: { userId: "u", email } });
    expect(await guardProductionCin7Write(db as never, PROD, w("mgr@x.test"))).toMatchObject({ ok: false, error: expect.stringMatching(/different Manager/) });
    (db.rows("quote_lines")[0] as Record<string, unknown>).quantity = "3";
    expect(await guardProductionCin7Write(db as never, PROD, w("rep@x.test"))).toMatchObject({ ok: false });   // changed content: the hash no longer matches
    (db.rows("quote_lines")[0] as Record<string, unknown>).quantity = "2";
    const ok = await guardProductionCin7Write(db as never, PROD, w("rep@x.test"));
    expect(ok).toMatchObject({ ok: true, production: true });
    expect(await guardProductionCin7Write(db as never, PROD, w("rep@x.test"))).toMatchObject({ ok: false });  // single use
  });
  it("the payload is canonical: line order, number formatting and extra row columns do not change it", () => {
    const a = toolboxQuoteSubmitPayload({ quoteId: "q", instanceId: "i", customer: "c", location: "l" }, [{ line_number: 2, line_type: "charge", quantity: 1, unit_price: "5", discount_pct: 0, tax_rate_pct: 15 }, { line_number: 1, line_type: "product", product_sku: "A", quantity: "2", unit_price: 10, discount_pct: "0", tax_rate_pct: 15 }]);
    const b = toolboxQuoteSubmitPayload({ quoteId: "q", instanceId: "i", customer: "c", location: "l" }, [{ line_number: 1, line_type: "product", product_sku: "A", quantity: 2, unit_price: "10", discount_pct: 0, tax_rate_pct: 15, id: "volatile", updated_at: "x" } as never, { line_number: "2", line_type: "charge", quantity: "1", unit_price: 5, discount_pct: 0, tax_rate_pct: "15" }]);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});
