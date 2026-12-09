import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { canAccessQuote, filterVisibleQuotes } from "../quote-access";
import { rolesFor } from "@/newquip/quote/roles";

// The bypass exists only for the other suites; these tests prove the real rules.
beforeEach(() => { vi.stubEnv("NEWQUIP_TEST_DISABLE_REP_ISOLATION", ""); });
afterEach(() => { vi.unstubAllEnvs(); });

const rep = (email: string) => ({ orgId: "o1", email, tier: "member", roles: new Set(["rep"] as const) });
const est = (email: string) => ({ orgId: "o1", email, tier: "member", roles: new Set(["estimator"] as const) });
const mgr = { orgId: "o1", email: "m@x.test", tier: "member", roles: new Set(["manager"] as const) };
const q = (over: Record<string, unknown> = {}) => ({ org_id: "o1", state: "REP_DRAFT", created_by_email: "a@x.test", handoff_by_email: null, ...over });

describe("Rep isolation policy", () => {
  it("a Rep sees only what they created or handed off", () => {
    expect(canAccessQuote(rep("a@x.test"), q())).toBe(true);
    expect(canAccessQuote(rep("A@X.test"), q())).toBe(true);                       // case-insensitive
    expect(canAccessQuote(rep("b@x.test"), q())).toBe(false);                      // another Rep's draft
    expect(canAccessQuote(rep("b@x.test"), q({ state: "ESTIMATOR_REVIEW", handoff_by_email: "a@x.test" }))).toBe(false);
    expect(canAccessQuote(rep("b@x.test"), q({ state: "MANAGER_APPROVED_FINAL", handoff_by_email: "a@x.test" }))).toBe(false);
    expect(canAccessQuote(rep("b@x.test"), q({ created_by_email: "a@x.test", handoff_by_email: "b@x.test" }))).toBe(true); // handed off BY b
  });
  it("an Estimator sees quotations that reached the estimating stage, never another Rep's draft", () => {
    expect(canAccessQuote(est("e@x.test"), q())).toBe(false);
    expect(canAccessQuote(est("e@x.test"), q({ state: "ESTIMATOR_REVIEW", handoff_by_email: "a@x.test" }))).toBe(true);
    expect(canAccessQuote(est("e@x.test"), q({ state: "REP_DRAFT", revision: 2, handoff_by_email: "a@x.test" }))).toBe(true); // returned to the Rep after a hand-off
    expect(canAccessQuote(est("e@x.test"), q({ created_by_email: "e@x.test" }))).toBe(true);
  });
  it("a Manager or organisation admin sees every quotation in their own organisation only", () => {
    expect(canAccessQuote(mgr, q())).toBe(true);
    expect(canAccessQuote({ ...mgr, roles: new Set() , tier: "admin" }, q())).toBe(true);
    expect(canAccessQuote(mgr, q({ org_id: "o2" }))).toBe(false);
    expect(canAccessQuote(rep("a@x.test"), q({ org_id: "o2" }))).toBe(false);
  });
  it("fails closed: no identity, no roles, a legacy quotation with no creator", () => {
    expect(canAccessQuote(rep(""), q({ created_by_email: "" }))).toBe(false);
    expect(canAccessQuote(rep("unknown"), q({ created_by_email: "unknown" }))).toBe(false);
    expect(canAccessQuote({ orgId: "o1", email: "a@x.test", tier: "member", roles: rolesFor("none") }, q())).toBe(false);
    expect(canAccessQuote(rep("a@x.test"), q({ created_by_email: null }))).toBe(false);
    expect(canAccessQuote(est("e@x.test"), q({ created_by_email: null }))).toBe(false);
  });
  it("a person holding Rep and Estimator gets the union", () => {
    const both = { orgId: "o1", email: "e@x.test", tier: "member", roles: new Set(["rep", "estimator"] as const) };
    expect(canAccessQuote(both, q({ created_by_email: "e@x.test" }))).toBe(true);
    expect(canAccessQuote(both, q({ state: "ESTIMATOR_REVIEW", handoff_by_email: "a@x.test" }))).toBe(true);
    expect(canAccessQuote(both, q())).toBe(false);
  });
  it("filterVisibleQuotes keeps only the visible ones", () => {
    const rows = [q(), q({ created_by_email: "b@x.test" }), q({ created_by_email: "b@x.test", state: "ESTIMATOR_REVIEW", handoff_by_email: "b@x.test" })];
    expect(filterVisibleQuotes(rep("a@x.test"), rows)).toHaveLength(1);
    expect(filterVisibleQuotes(est("e@x.test"), rows)).toHaveLength(1);
    expect(filterVisibleQuotes(mgr, rows)).toHaveLength(3);
  });
  it("the test bypass works only under NODE_ENV=test", () => {
    vi.stubEnv("NEWQUIP_TEST_DISABLE_REP_ISOLATION", "1");
    expect(canAccessQuote(rep("b@x.test"), q())).toBe(true);
    vi.stubEnv("NODE_ENV", "production");
    expect(canAccessQuote(rep("b@x.test"), q())).toBe(false);
    vi.stubEnv("NODE_ENV", "development");
    expect(canAccessQuote(rep("b@x.test"), q())).toBe(false);
  });
});
