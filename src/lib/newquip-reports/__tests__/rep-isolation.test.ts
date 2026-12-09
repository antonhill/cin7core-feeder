import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const DATA = vi.hoisted(() => ({ d: null as unknown }));
vi.mock("../load", () => ({ COSTING_CAP: 300, loadCostingRows: vi.fn(), loadOperationalData: vi.fn(async () => DATA.d) }));
import { loadOperationalData } from "../service";

const q = (id: string, by: string, over: Record<string, unknown> = {}) => ({ id, quote_ref: id, revision: 1, state: "REP_DRAFT", created_by_email: by, handoff_by_email: null, project_id: null, ...over });
beforeEach(() => {
  vi.stubEnv("NEWQUIP_TEST_DISABLE_REP_ISOLATION", "");
  DATA.d = {
    quotes: [q("qa", "a@x.test", { project_id: "pa" }), q("qb", "b@x.test", { project_id: "pb" })],
    approvals: [{ doc_id: "qa" }, { doc_id: "qb" }], documents: [{ quote_id: "qa" }, { quote_id: "qb" }], sends: [{ quote_id: "qa" }, { quote_id: "qb" }],
    responses: [{ id: "ra", quote_id: "qa" }, { id: "rb", quote_id: "qb" }], reviews: [{ quote_id: "qa" }, { quote_id: "qb" }], evidence: new Map([["ra", 1], ["rb", 2]]),
    projects: [{ id: "pa" }, { id: "pb" }],
  };
});
afterEach(() => vi.unstubAllEnvs());
const viewer = (email: string, ...roles: string[]) => ({ orgId: "o1", email, roles: new Set(roles) as never, canSeeCost: false });

describe("reports are built from only the viewer's own quotations", () => {
  it("a Rep's data contains nothing of another Rep's quotation, approval, document, send, response, review, evidence or Project", async () => {
    const d = (await loadOperationalData({} as never, viewer("a@x.test", "rep"))) as unknown as { quotes: Array<{ id: string }>; approvals: unknown[]; documents: unknown[]; sends: unknown[]; responses: unknown[]; reviews: unknown[]; evidence: Map<string, number>; projects: Array<{ id: string }> };
    expect(d.quotes.map((x) => x.id)).toEqual(["qa"]);
    for (const k of ["approvals", "documents", "sends", "responses", "reviews"] as const) expect(d[k]).toHaveLength(1);
    expect([...d.evidence.keys()]).toEqual(["ra"]); expect(d.projects.map((p) => p.id)).toEqual(["pa"]);
    expect(JSON.stringify(d)).not.toContain("qb");
  });
  it("a Manager sees everything", async () => {
    const d = (await loadOperationalData({} as never, viewer("m@x.test", "manager"))) as unknown as { quotes: unknown[] };
    expect(d.quotes).toHaveLength(2);
  });
});
