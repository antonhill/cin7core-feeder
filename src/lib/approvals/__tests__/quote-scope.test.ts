import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "@/lib/projects/__tests__/fake-db";
vi.mock("server-only", () => ({}));
vi.mock("../role-store", () => ({ resolveRoles: vi.fn() }));
import { resolveRoles } from "../role-store";
import { assertDocumentVisible, requestScope } from "../quote-scope";

let db: FakeDb;
const quote = (id: string, by: string, over: Record<string, unknown> = {}) => db.rows("newquip_quotes").push({ id, org_id: "o1", state: "REP_DRAFT", created_by_email: by, handoff_by_email: null, created_at: "2026-12-01", ...over } as never);
const ctx = (email: string, isManager = false) => ({ orgId: "o1", userId: "u", email, isManager });
const as = (...r: string[]) => vi.mocked(resolveRoles).mockResolvedValue(new Set(r) as never);
beforeEach(() => { vi.stubEnv("NEWQUIP_TEST_DISABLE_REP_ISOLATION", ""); db = new FakeDb(); quote("qa", "a@x.test"); quote("qb", "b@x.test"); quote("qe", "a@x.test", { state: "ESTIMATOR_REVIEW", handoff_by_email: "a@x.test" }); });
afterEach(() => vi.unstubAllEnvs());

describe("approval requests follow quotation visibility", () => {
  const reqs = [{ doc_type: "QUOTE", doc_id: "qa" }, { doc_type: "QUOTE", doc_id: "qb" }, { doc_type: "QUOTE", doc_id: "qe" }, { doc_type: "CLAIM", doc_id: "c1" }, { doc_type: "QUOTE", doc_id: "gone" }];
  it("a Rep sees requests for their own quotations and non-quote documents only", async () => {
    as("REP"); const ok = await requestScope(db as never, ctx("a@x.test"));
    expect(reqs.filter(ok).map((r) => r.doc_id)).toEqual(["qa", "qe", "c1"]);
    expect(reqs.filter(await requestScope(db as never, ctx("b@x.test"))).map((r) => r.doc_id)).toEqual(["qb", "c1"]);
  });
  it("an Estimator sees handed-off quotations; a Manager sees all (including ones that no longer exist)", async () => {
    as("ESTIMATOR"); expect(reqs.filter(await requestScope(db as never, ctx("e@x.test"))).map((r) => r.doc_id)).toEqual(["qe", "c1"]);
    as("MANAGER"); expect(reqs.filter(await requestScope(db as never, ctx("m@x.test", true))).length).toBe(5);
  });
  it("submitting or reading approval history for another Rep's quotation is 'not found'", async () => {
    as("REP");
    await expect(assertDocumentVisible(db as never, ctx("b@x.test"), "QUOTE", "qa")).rejects.toThrow(/not found/i);
    await expect(assertDocumentVisible(db as never, ctx("b@x.test"), "QUOTE", "nope")).rejects.toThrow(/not found/i);
    await expect(assertDocumentVisible(db as never, ctx("a@x.test"), "QUOTE", "qa")).resolves.toBeUndefined();
    await expect(assertDocumentVisible(db as never, ctx("b@x.test"), "CLAIM", "c1")).resolves.toBeUndefined();
  });
});
