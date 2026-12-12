// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-explicit-any */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "@/lib/projects/__tests__/fake-db";
import { requireModuleAccess } from "@/lib/authorization";
import { requireOrgAdmin } from "@/lib/require-org-admin";
import { requireNewquipPocOrg } from "@/newquip/require-newquip-poc-org";
import { canSeeCosts, resolveRoles } from "@/lib/approvals/role-store";
import { createQuote, saveDraft } from "@/lib/newquip-quotes/quote-store";
import { emptyDraft } from "@/newquip/grower/draft";
import { rolesFor } from "@/newquip/quote/roles";
import { readyDraft } from "@/newquip/grower/__tests__/golden";
import * as ca from "../customer-actions";
import { deliveryViewOf, documentsViewOf } from "../page-reads";

// FOUR-PHASE UX (project quotations), rendered through the REAL page: ONE shared header and phase line on every phase; Phase 1 for a reader is a read-only summary (never the Rep's form); Phase 3 is one decision
// screen; Phase 4 has an at-a-glance status over the existing steps. Roles, gates and server actions are the existing ones.
let db: FakeDb;
vi.mock("@/lib/authorization", () => ({ requireModuleAccess: vi.fn() }));
vi.mock("@/lib/require-org-admin", () => ({ requireOrgAdmin: vi.fn() }));
vi.mock("@/newquip/require-newquip-poc-org", () => ({ requireNewquipPocOrg: vi.fn() }));
vi.mock("@/lib/approvals/role-store", () => ({ resolveRoles: vi.fn(), canSeeCosts: vi.fn() }));
vi.mock("@/supabase/server", () => ({ createServiceRoleClient: () => db }));
vi.mock("../page-reads", () => ({ deliveryViewOf: vi.fn(), documentsViewOf: vi.fn() }));
vi.mock("@/lib/activity-log", () => ({ logActivity: vi.fn(() => Promise.resolve()) }));
vi.mock("../[id]/DeliveryPanel", () => ({ DeliveryPanel: () => null }));
vi.mock("../[id]/AcceptancePanel", () => ({ AcceptancePanel: () => null }));
vi.mock("../[id]/CustomerPanel", () => ({ CustomerPanel: (p: { onFacts?: (f: any) => void }) => { p.onFacts?.({ loaded: true, available: true, hasSnapshot: true, snapshotId: "s1", contactSelected: true, contactEmail: "a@b.co", currency: "ZAR", issues: [] }); return null; } }));

const ORG = "org-nq";
const SESSION = { orgId: ORG, userId: "u1", email: "u@nq" };
const member = rolesFor("member");
type Role = "REP" | "ESTIMATOR" | "MANAGER";
const g = globalThis as { __QID?: string; __SEARCH?: string };
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: g.__QID }),
  useSearchParams: () => new URLSearchParams(g.__SEARCH ?? ""),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/newquip-grower/x",
}));

beforeEach(() => {
  db = new FakeDb();
  vi.clearAllMocks();
  vi.mocked(requireNewquipPocOrg).mockResolvedValue(SESSION as never);
  vi.mocked(requireModuleAccess).mockResolvedValue(SESSION as never);
  vi.mocked(requireOrgAdmin).mockRejectedValue(new Error("not admin"));
  vi.mocked(deliveryViewOf).mockResolvedValue({ available: true, requiresAcceptance: true, accepted: false, status: "APPROVED_INTERNALLY", latestDocumentId: null, links: { state: "NONE" } } as any);
  vi.mocked(documentsViewOf).mockResolvedValue({ available: true, documents: [], blockers: [], canIssue: false } as any);
  try { window.localStorage.clear(); } catch { /* storage unavailable */ }
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const row = (id: string) => db.rows("newquip_quotes").find((r) => r.id === id) as Record<string, any>;
const SUBMITTED = (r: Record<string, any>) => { Object.assign(r, { state: "ESTIMATOR_REVIEW", customer_confirmed_cents: 1000000000, customer_confirmed_by: "A Customer <a@c.co>", customer_confirmed_at: "2026-11-02T08:00:00Z", handoff_by_email: "rep@nq" }); };
const RETURNED = (r: Record<string, any>) => { r.state = "REP_DRAFT"; r.revision = 2; };
const FINAL = (r: Record<string, any>) => { Object.assign(r, { state: "MANAGER_APPROVED_FINAL", requires_customer_acceptance: true, accepted_baseline: { contractCents: 1000000, internalMargin: null, template: { name: "Grower", version: "1", rulesetVersion: "1" }, quote: { revision: 1 }, pricing: { source: { label: "x" }, basis: "x" }, overrides: [], exclusions: [], priceResolutions: [], exceptions: [] } }); };

async function openQuote(o: { roles: Role[]; commercials: boolean; search: string; patch: (r: Record<string, any>) => void; waitFor: string }) {
  g.__SEARCH = o.search;
  vi.mocked(resolveRoles).mockResolvedValue(new Set(o.roles) as never);
  vi.mocked(canSeeCosts).mockResolvedValue(o.commercials);
  vi.spyOn(ca, "getQuoteCustomerAction").mockResolvedValue({ ok: true, data: { available: true, snapshot: null, snapshotId: null, seq: null, issues: [], currency: null, selectedContactIndex: null } } as never);
  const { id } = await createQuote(db as never, ORG, "rep@nq");
  await saveDraft(db as never, ORG, member, id, { ...emptyDraft(), ...readyDraft(), quoteType: "project", customerName: "Acme Pigs", siteName: "Farm 1" } as any);
  o.patch(row(id));
  g.__QID = id;
  const { default: Page } = await import("../[id]/page");
  render(createElement(Page));
  await screen.findByTestId(o.waitFor, {}, { timeout: 15000 });
  return id;
}
const LEAK = /Landed|Freight|markup|Supplier cost|Fixture supplier|Estimated cost|Cin7 latest cost/i;

describe("every phase carries the same header and phase line", () => {
  for (const [label, search, roles, patch, wait] of [
    ["Phase 1 (Rep)", "stage=1", ["REP"], () => undefined, "step-rail"],
    ["Phase 1 (Rep, after submission)", "stage=1", ["REP"], SUBMITTED, "phase1-readonly"],
    ["Phase 1 (Estimator, read-only)", "stage=1", ["ESTIMATOR"], SUBMITTED, "phase1-readonly"],
    ["Phase 3 (Manager)", "stage=3", ["MANAGER"], SUBMITTED, "manager-decision"],
    ["Phase 4", "stage=4", ["MANAGER"], FINAL, "phase4-heading"],
  ] as Array<[string, string, Role[], (r: Record<string, any>) => void, string]>) {
    it(`${label}: one compact header, one four-phase line with the current phase marked, no old stage strips`, async () => {
      await openQuote({ roles, commercials: roles[0] !== "REP", search, patch, waitFor: wait });
      expect(screen.getAllByTestId("phase-header")).toHaveLength(1);
      const nav = screen.getByTestId("phase-stepper");
      expect(nav.querySelectorAll("[data-phase]")).toHaveLength(4);
      expect(nav.querySelector('[aria-current="step"]')).toBeTruthy();
      expect(screen.queryByTestId("stage-nav-toggle")).toBeNull();
      expect(screen.queryByTestId("quote-summary-bar")).toBeNull();
      expect(screen.getByTestId("phase-header-status").textContent).toBeTruthy();
    }, 60000);
  }
});

describe("the Rep after submission", () => {
  it("reads With the Estimator, the submitted revision and total in a read-only summary and no cost data", async () => {
    await openQuote({ roles: ["REP"], commercials: false, search: "stage=1", patch: SUBMITTED, waitFor: "phase1-readonly" });
    expect(screen.getByTestId("role-where").textContent).toMatch(/With the Estimator/);
    expect(screen.getByTestId("role-youcan").textContent).toMatch(/^Nothing needed from you/);
    expect(screen.getByTestId("role-owner").textContent).toMatch(/the Estimator/);
    expect(screen.getByTestId("primary-amount").textContent).toMatch(/Amount submitted for approval \(ex VAT\).*R/);
    expect(screen.getByTestId("phase1-readonly").textContent).toMatch(/Revision \d+/);
    expect(screen.queryByTestId("step-rail")).toBeNull();
    expect(screen.queryByRole("button", { name: /Submit to Estimator/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(LEAK);
  }, 60000);
});

describe("the Rep opening a quotation that is with the Estimator", () => {
  it("lands on the read-only submitted summary (not the Phase 2 stub): owner, what brings it back, no internal-costs sentence", async () => {
    await openQuote({ roles: ["REP"], commercials: false, search: "", patch: SUBMITTED, waitFor: "phase1-readonly" });
    const t = screen.getByTestId("phase1-readonly").textContent ?? "";
    const strip = screen.getByTestId("role-status").textContent ?? "";
    expect(strip).toMatch(/With the Estimator/);
    expect(t).toMatch(/Amount submitted for approval/);
    expect(t).toMatch(/Revision \d+/);
    expect(strip).toMatch(/Estimator signs it off or returns it/);
    expect(strip).toMatch(/only if you need to act/);
    expect(screen.queryByTestId("phase2-readonly")).toBeNull();
    expect(screen.queryByTestId("stage1-shell")).toBeNull(); // no stray "Preparing your quotation steps"
    expect(document.body.textContent).not.toMatch(/internal and are not shown to you/);
  }, 60000);
});

describe("Phase 1 for the Estimator and Manager is a read-only summary", () => {
  it("shows the included products with selling amounts and the selling totals, with no editable form, no Rep actions and no supplier or cost data", async () => {
    await openQuote({ roles: ["ESTIMATOR"], commercials: true, search: "stage=1", patch: SUBMITTED, waitFor: "phase1-readonly" });
    expect(screen.queryByTestId("step-rail")).toBeNull();
    expect(screen.queryByTestId("stage1-layout")).toBeNull();
    expect(within(screen.getByTestId("phase1-lines")).getAllByRole("row").length).toBeGreaterThan(1);
    expect(screen.getByTestId("phase1-customer").textContent).toContain("Acme Pigs");
    expect(screen.getByTestId("phase1-total-ex").textContent).toMatch(/^R\u00a0[\d\u00a0]+,\d\d$/); // the application's one South African money presentation
    expect(screen.getByTestId("phase1-status").textContent).toMatch(/belongs to the Rep/);
    expect(screen.getByTestId("role-where").textContent).toMatch(/With the Estimator/);
    expect(document.querySelectorAll("main input, main textarea").length).toBe(0);
    for (const name of [/Save draft/, /Submit to Estimator/, /Load sample/, /Load whole demonstration/]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(document.body.textContent).not.toMatch(LEAK);
  }, 60000);

  it("a Manager reads it too and can go straight to the approval decision", async () => {
    await openQuote({ roles: ["MANAGER"], commercials: true, search: "stage=1", patch: SUBMITTED, waitFor: "phase1-readonly" });
    fireEvent.click(screen.getByTestId("phase1-next"));
    await screen.findByTestId("manager-decision");
    expect(screen.queryByTestId("phase1-readonly")).toBeNull();
  }, 60000);

  it("a returned quotation says it is waiting for the Rep, not for the reader", async () => {
    await openQuote({ roles: ["ESTIMATOR"], commercials: true, search: "stage=1", patch: RETURNED, waitFor: "phase1-readonly" });
    expect(screen.getByTestId("role-where").textContent).toMatch(/Returned to the Rep \(revision 2\)/);
    expect(screen.getByTestId("role-owner").textContent).toMatch(/the Rep/);
    expect(screen.queryByTestId("next-action")).toBeNull(); // not the Estimator's turn: no banner; the phase rail says whose turn it is
    expect(screen.getByTestId("phase-stepper").textContent).toContain("Returned to Rep");
  }, 60000);
});

describe("Phase 1 for a Rep on a returned quotation leads with reconfirming the selling price", () => {
  it("shows the prominent reconfirm steps (one banner, with the amount sentence the Rep already had)", async () => {
    await openQuote({ roles: ["REP"], commercials: false, search: "stage=1&step=1", patch: RETURNED, waitFor: "returned-banner" });
    expect(screen.getByTestId("returned-banner").textContent).toMatch(/Returned to the Rep \(revision 2\)/);
    expect(screen.getAllByTestId("next-action")).toHaveLength(1);
    expect(screen.getByTestId("next-action-headline").textContent).toMatch(/Rep/);
    expect(document.body.textContent).not.toMatch(LEAK);
  }, 60000);
});

describe("Phase 3 is one decision screen", () => {
  it("a Manager sees totals, supplier-cost verification, margin, the sign-off state and what is outstanding, then the existing approve and return controls", async () => {
    await openQuote({ roles: ["MANAGER"], commercials: true, search: "stage=3", patch: SUBMITTED, waitFor: "manager-decision" });
    for (const id of ["decision-status", "decision-totals", "decision-verification", "decision-margin", "decision-signoff", "decision-open"]) expect(screen.getByTestId(id), id).toBeTruthy();
    expect(screen.getByTestId("decision-totals").textContent).toMatch(/Quote total \(ex VAT\).*R\u00a0[\d\u00a0]+,\d\d.*VAT.*R\u00a0[\d\u00a0]+,\d\d.*Total inc VAT.*R\u00a0[\d\u00a0]+,\d\d/);
    expect(screen.getByTestId("decision-signoff").textContent).toMatch(/Not signed off yet/);
    expect(screen.getByTestId("decision-margin").textContent).toMatch(/Not verified/); // supplier costing is off here: the price-list margin is never presented as a verified result
    expect(screen.getByTestId("decision-margin").textContent).not.toMatch(/\d+(\.\d+)?%/);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull(); // the Estimator has not signed off: no empty or disabled approval box, the status strip says who has it
    expect(screen.getByTestId("role-youcan").textContent).toMatch(/Waiting for Estimator sign-off/);
    expect(screen.queryByTestId("stage3-owner")).toBeNull();
    expect(screen.getByTestId("decision-supporting").tagName).toBe("DETAILS"); // the Estimator result, evidence and Rep submission stay available, collapsed
  }, 60000);

  it("a Rep previewing it sees no margin and no verification detail", async () => {
    await openQuote({ roles: ["REP"], commercials: false, search: "stage=3", patch: SUBMITTED, waitFor: "manager-decision" });
    expect(screen.queryByTestId("decision-margin")).toBeNull();
    expect(screen.getByTestId("decision-verification").textContent).toMatch(/Not applicable/);
    expect(document.body.textContent).not.toMatch(LEAK);
  }, 60000);
});

describe("Phase 4 shows its status at a glance and keeps its three steps reachable", () => {
  it("an approved quotation: the three steps are status rows, each opening only once it has something to show", async () => {
    await openQuote({ roles: ["MANAGER"], commercials: true, search: "stage=5", patch: FINAL, waitFor: "phase4-substeps" });
    const steps = screen.getByTestId("phase4-substeps");
    for (const id of ["quotation", "acceptance", "handover"]) expect(within(steps).getByTestId(`p4-${id}`), id).toBeTruthy();
    expect(screen.queryByTestId("handover-overview")).toBeNull();
    // Customer quotation is available once approved; an unsent quotation keeps the next two as plain rows that say what unlocks them.
    expect(within(steps).getByRole("button", { name: "Customer quotation" })).toBeTruthy();
  }, 60000);

  it("Customer & Handover (stage 4) before approval: the first unmet prerequisite, a disabled Generate and disabled delivery buttons, acceptance not started", async () => {
    await openQuote({ roles: ["MANAGER"], commercials: true, search: "stage=4", patch: SUBMITTED, waitFor: "handover-readiness" });
    expect(screen.queryByTestId("handover-overview")).toBeNull();
    expect(within(screen.getByTestId("phase4-substeps")).queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByTestId("handover-readiness").textContent).toMatch(/Waiting for (the Rep to submit the quotation|Estimator review and sign-off|Manager approval)/);
    expect((screen.getByTestId("generate-final-quotation") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("send-to-customer") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("download-final-quotation") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("customer-acceptance")).toBeNull(); // locked: one status row (Phase4Steps), no second Customer acceptance section
  }, 60000);

  it("an unapproved quotation: all three are plain status rows (no tab-like buttons) and each says what unlocks it", async () => {
    await openQuote({ roles: ["MANAGER"], commercials: true, search: "stage=5", patch: SUBMITTED, waitFor: "phase4-substeps" });
    const steps = screen.getByTestId("phase4-substeps");
    expect(within(steps).queryAllByRole("button")).toHaveLength(0);
    for (const id of ["quotation", "acceptance", "handover"]) { expect(within(steps).getByTestId(`p4-${id}`).getAttribute("data-available")).toBe("false"); expect(within(steps).getByTestId(`p4-${id}-unlock`).textContent).toMatch(/Unlocks/); }
    expect(within(steps).getByTestId("p4-quotation-status").textContent).toBe("Waiting for approval");
    expect(within(steps).getByTestId("p4-acceptance-status").textContent).toBe("Not started");
  }, 60000);
});

describe("final presentation pass", () => {
  it("a returned Rep quotation opens ONLY on the active step even when Show all steps is remembered; the Rep can still open them all for this visit", async () => {
    vi.stubGlobal("localStorage", { getItem: () => "1", setItem: () => undefined }); // Show all steps is remembered as ON
    await openQuote({ roles: ["REP"], commercials: false, search: "stage=1", patch: RETURNED, waitFor: "returned-banner" });
    const panel = (id: string) => document.querySelector(`[data-step-panel="${id}"]`) as HTMLElement;
    const active = document.querySelector('[data-testid="step-rail"] [aria-current="step"]')!.getAttribute("data-step")!;
    await waitFor(() => expect(panel(active).hasAttribute("hidden")).toBe(false));
    const others = ["customer", "site", "equipment", "review", "submit"].filter((x) => x !== active);
    for (const id of others) expect(panel(id).hasAttribute("hidden"), id).toBe(true); // ONE form, not five
    fireEvent.click(screen.getByRole("checkbox", { name: /Show all steps/ }));
    await waitFor(() => { for (const id of others) expect(panel(id).hasAttribute("hidden"), id).toBe(false); });
  }, 60000);

  it("no Next action banner on a phase the viewer does not act in, and the badge describes THAT phase (Phase 4 never says 'returned to the Rep')", async () => {
    await openQuote({ roles: ["ESTIMATOR"], commercials: true, search: "stage=4", patch: RETURNED, waitFor: "handover-readiness" });
    expect(screen.queryByTestId("next-action")).toBeNull(); // no separate banner on Phase 4: the phase rail carries the status
    expect(screen.getByTestId("phase-header-status").textContent).toBe("Returned to the Rep (revision 2)"); // the same status for every login, whichever phase is being viewed
  }, 60000);

  it("the Manager's decision badge says what the decision waits for", async () => {
    await openQuote({ roles: ["MANAGER"], commercials: true, search: "stage=3", patch: SUBMITTED, waitFor: "manager-decision" });
    expect(screen.getByTestId("phase-header-status").textContent).toBe("With the Estimator");
    expect(screen.queryByTestId("next-action")).toBeNull(); // not the Manager's turn yet
    expect(screen.getByTestId("phase-stepper").textContent).toContain("Waiting for Estimator sign-off");
    expect(screen.getByTestId("decision-status").textContent).not.toMatch(/Next/); // a state, not a second instruction
  }, 60000);

  it("the supporting-detail heading is neutral for a role that cannot see costs", async () => {
    await openQuote({ roles: ["REP"], commercials: false, search: "stage=3", patch: SUBMITTED, waitFor: "manager-decision" });
    expect(screen.getByTestId("decision-supporting").textContent).toContain("Supporting detail: Rep submission and sign-off");
    expect(screen.getByTestId("decision-supporting").querySelector("summary")!.textContent).not.toMatch(/evidence|cost|margin/i);
  }, 60000);

  it("the Rep's Phase 2 note carries no second next action", async () => {
    await openQuote({ roles: ["REP"], commercials: false, search: "stage=2", patch: SUBMITTED, waitFor: "phase2-readonly" });
    expect(screen.queryByTestId("next-action")).toBeNull();
    expect(screen.getByTestId("phase2-readonly").textContent).not.toMatch(/Next responsible role/);
  }, 60000);
});
