// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "@/lib/projects/__tests__/fake-db";
import { requireModuleAccess } from "@/lib/authorization";
import { requireOrgAdmin } from "@/lib/require-org-admin";
import { requireNewquipPocOrg } from "@/newquip/require-newquip-poc-org";
import { canSeeCosts, resolveRoles } from "@/lib/approvals/role-store";
import { createQuote, saveDraft } from "@/lib/newquip-quotes/quote-store";
import { rolesFor } from "@/newquip/quote/roles";
import { readyDraft } from "@/newquip/grower/__tests__/golden";
import { equivalentInputs } from "@/newquip/pricing/estimator/__tests__/helpers";
import type { EstimatorPricing } from "@/newquip/pricing/estimator";

// Cost & Verify workstream, rendered through the REAL Stage 2 page. A quotation with Phase 2 supplier pricing ON shows ONE supplier-pricing workspace and a next-action banner, and the legacy Cin7 cost
// capture / margin sheet leave the normal view (kept, collapsed, reachable). A quotation WITHOUT Phase 2 pricing (or with it off) renders exactly as before.

let db: FakeDb;
vi.mock("@/lib/authorization", () => ({ requireModuleAccess: vi.fn() }));
vi.mock("@/lib/require-org-admin", () => ({ requireOrgAdmin: vi.fn() }));
vi.mock("@/newquip/require-newquip-poc-org", () => ({ requireNewquipPocOrg: vi.fn() }));
vi.mock("@/lib/approvals/role-store", () => ({ resolveRoles: vi.fn(), canSeeCosts: vi.fn(), rolesAvailable: vi.fn(() => Promise.resolve(false)) }));
vi.mock("@/supabase/server", () => ({ createServiceRoleClient: () => db }));
vi.mock("@/lib/activity-log", () => ({ logActivity: vi.fn(() => Promise.resolve()) }));
vi.mock("../supplier-actions", async () => (await import("./cin7-supplier-ui")).supplierActionsMock());
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: (globalThis as { __QID?: string }).__QID }),
  useSearchParams: () => new URLSearchParams("stage=2&step=2"),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/newquip-grower/x",
}));

const ORG = "org-nq";
const SESSION = { orgId: ORG, userId: "u1", email: "u@nq" };
const member = rolesFor("member");
type Role = "REP" | "ESTIMATOR" | "MANAGER";
const g = globalThis as { __QID?: string };
const SUBMITTED = { state: "ESTIMATOR_REVIEW", row: { customer_confirmed_cents: 1000000000, customer_confirmed_by: "A Customer <a@c.co>", customer_confirmed_at: "2026-11-02T08:00:00Z", handoff_by_email: "rep@nq" } };

beforeEach(() => {
  db = new FakeDb();
  vi.clearAllMocks();
  vi.mocked(requireNewquipPocOrg).mockResolvedValue(SESSION as never);
  vi.mocked(requireModuleAccess).mockResolvedValue(SESSION as never);
  vi.mocked(requireOrgAdmin).mockRejectedValue(new Error("not admin"));
  vi.mocked(canSeeCosts).mockResolvedValue(true);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const fresh = () => new Date().toISOString();
/** Verified, complete supplier pricing with CURRENT exchange rates (so nothing is outstanding). */
const verified = (): EstimatorPricing => equivalentInputs({ pricingDate: fresh(), fxQuotes: { EUR: { rateMicro: 20_000_000, source: "Fixture spot", asOf: fresh() }, USD: { rateMicro: 20_000_000, source: "Fixture spot", asOf: fresh() } } }, "verified");
async function open(pricing: EstimatorPricing | undefined, roles: Role[] = ["ESTIMATOR"], o: { state?: string; commercials?: boolean; waitFor?: string; unmapped?: boolean; noWaiver?: boolean; quoteType?: "project" | "day_to_day"; revision?: number } = {}) {
  vi.mocked(canSeeCosts).mockResolvedValue(o.commercials ?? true);
  vi.mocked(resolveRoles).mockResolvedValue(new Set(roles) as never);
  const { id } = await createQuote(db as never, ORG, "rep@nq");
  const d0 = readyDraft();
  const d1 = o.noWaiver ? { ...d0, estimator: { ...d0.estimator, costBasis: {} } } : d0; // the golden fixture already carries an accepted incomplete-cost exception
  const dq = o.quoteType ? { ...d1, quoteType: o.quoteType } : d1;
  const d = o.unmapped ? { ...dq, estimator: { ...dq.estimator, priceResolutions: { ...dq.estimator.priceResolutions, feeder: { unitPriceExVat: 1000, reason: "" } } } } : dq;
  await saveDraft(db as never, ORG, member, id, pricing ? { ...d, estimator: { ...d.estimator, pricing } } : d);
  for (const row of db.rows("newquip_quotes") as Array<Record<string, unknown>>) if (row.id === id) { row.state = o.state ?? SUBMITTED.state; Object.assign(row, SUBMITTED.row); if (o.revision) row.revision = o.revision; }
  g.__QID = id;
  const { default: Page } = await import("../[id]/page");
  render(createElement(Page));
  await screen.findByTestId(o.waitFor ?? "disc-supplier-pricing", {}, { timeout: 15000 });
  return id;
}
const LEGACY_PHRASES = [/Costing is incomplete/, /no supplier cost selected/i, /Cin7 cost capture is checked/];

describe("legacy quotations (no Phase 2 pricing) render EXACTLY as before", () => {
  for (const [label, pricing] of [["no supplier pricing at all", undefined], ["supplier pricing present but switched OFF", { ...equivalentInputs({}, "verified"), enabled: false } as unknown as EstimatorPricing]] as const) {
    it(`${label}: the legacy Cin7 cost capture and margin detail render; no banner, no legacy disclosure; supplier pricing is the optional disclosure`, async () => {
      await open(pricing, ["ESTIMATOR"], { quoteType: "day_to_day" }); // the existing screens: day-to-day quotations never use the supplier-pricing workspace
      const cap = screen.getByTestId("disc-cost-capture");
      expect(cap.textContent).toMatch(/Cin7 cost capture and FX rates/);
      expect(screen.getByTestId("disc-margin").textContent).toMatch(/Margin detail/);
      expect(screen.queryByTestId("disc-legacy-costing")).toBeNull();
      expect(screen.queryByTestId("estimator-workspace")).toBeNull(); // the workspace only mounts when supplier pricing is ON
      expect(screen.queryByTestId("cost-next-action")).toBeNull();
      expect(document.querySelector('[data-supplier-pricing="optional"]')).toBeTruthy();
      expect(screen.getByTestId("disc-supplier-pricing").hasAttribute("open")).toBe(false); // still the collapsed, optional disclosure it always was
      expect(screen.getByText(/Supplier pricing \(Estimator workspace\)/)).toBeTruthy();
    }, 60000);
  }
});

const WS = "estimator-workspace";
const openWs = (pricing: EstimatorPricing | undefined, roles: Role[] = ["ESTIMATOR"], o: Parameters<typeof open>[2] = {}) => open(pricing, roles, { ...o, waitFor: WS });

describe("Phase 2 (supplier pricing ON): the Estimator workspace replaces the stacked costing forms", () => {
  it("mounts ONE workspace with the next action and the four separate checks; the legacy panels, margin sheet and old supplier-pricing form are not in the normal view", async () => {
    await openWs(verified());
    await screen.findByTestId("commercial-summary");
    expect(screen.getAllByTestId(WS)).toHaveLength(1);
    expect(screen.getByTestId("next-action")).toBeTruthy();
    expect(screen.getByTestId("four-checks").textContent).toMatch(/Mapping complete.*Selling price complete.*Supplier cost complete.*Independently verified/);
    for (const gone of ["disc-cost-capture", "disc-margin", "disc-supplier-pricing", "estimator-pricing-panel", "disc-legacy-costing", "cost-next-action"]) expect(screen.queryByTestId(gone), gone).toBeNull();
    expect(document.querySelector('[data-supplier-pricing="primary"]')).toBeNull();
  }, 60000);
  it("ALL FIVE essential Estimator actions are in this one workspace: tasks (mapping, packages, supplier costs, exceptions), itemised cost review, readiness blockers, sign-off and return to the Rep", async () => {
    await openWs(verified());
    await screen.findByTestId("commercial-summary");
    expect(screen.getByTestId("needs-you")).toBeTruthy(); // mapping, package confirmation, supplier costs, pricing exceptions as tasks
    await screen.findByTestId("cost-review"); // itemised cost review with margin and verification
    expect(screen.getByTestId("status-legend")).toBeTruthy();
    expect(screen.getByTestId("approval-readiness").textContent).toMatch(/Blocking sign-off|Ready/); // readiness: what blocks sign-off
    const so = document.getElementById("ws-signoff")!;
    expect(so).toBeTruthy(); // sign-off
    expect(within(so).getByTestId("return-section")).toBeTruthy(); // return to the Rep
    expect(screen.queryByTestId("step-rail")).toBeNull(); // none of it needs the older wizard
  }, 60000);

  it("no misleading legacy 'costing incomplete / no supplier cost selected / Cin7 cost capture is checked' text anywhere on the page", async () => {
    await openWs(verified());
    await screen.findByTestId("commercial-summary");
    const text = document.body.textContent ?? "";
    for (const re of LEGACY_PHRASES) expect(text, String(re)).not.toMatch(re);
  }, 60000);
  it("the sign-off and return actions stay on the page, below the workspace, with their gates", async () => {
    await openWs(verified());
    await screen.findByTestId("commercial-summary");
    expect(document.getElementById("ws-signoff")).toBeTruthy();
    expect(screen.getByTestId("return-section")).toBeTruthy();
  }, 60000);
  it("an editor holding unsaved typing guards the page's OTHER buttons (stage navigation, sign-off, return): leaving asks first", async () => {
    await openWs(verified());
    await screen.findByTestId("commercial-summary");
    fireEvent.click(screen.getAllByRole("button", { name: /^Edit$/ })[0]);
    const cost = await screen.findByLabelText("Unit cost (up to 7 decimals)");
    fireEvent.change(cost, { target: { value: "123" } });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const ws = screen.getByTestId("estimator-workspace");
    const outside = ws.querySelector<HTMLButtonElement>('[data-testid="phase-stepper"] button[data-phase]:not([aria-current])')!; // the phase navigation lives in the workspace header; leaving the stage must ask first
    expect(outside).toBeTruthy();
    fireEvent.click(outside);
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/unsaved changes in the Estimator workspace editor/)));
    expect(screen.getByTestId("estimator-workspace")).toBeTruthy();
  }, 60000);
  it("unverified costs: the workspace says verification is outstanding and the Estimator cannot verify (no legacy wording)", async () => {
    await openWs({ ...equivalentInputs({}, "unverified"), pricingDate: fresh(), fxQuotes: verified().fxQuotes });
    await screen.findByTestId("commercial-summary");
    expect(screen.getByTestId("four-checks").textContent).toMatch(/Independently verified\d+ of \d+/);
    expect(screen.getByTestId("four-checks").textContent).not.toMatch(/Independently verified(\d+) of \1\b/); // not all verified
    expect(screen.getByTestId("summary-margin").textContent).toMatch(/indicative, unverified/);
    expect(screen.queryByTestId("verify-block")).toBeNull(); // only a reviewer sees the verification block; the Estimator cannot verify
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/no supplier cost selected/i);
    expect(text).not.toMatch(/Costing is incomplete/);
  }, 60000);
  it("a SKU with no supplier cost entered is a task that names it", async () => {
    const p = verified(); delete p.skus.ERT053;
    await openWs(p);
    await screen.findByTestId("needs-you");
    expect(screen.getByTestId("needs-you").textContent).toMatch(/ERT053/);
  }, 60000);
});

describe("Phase 2: viewers without cost visibility see nothing of it", () => {
  for (const [label, roles] of [["a Rep", ["REP"]], ["an Estimator who cannot see costs", ["ESTIMATOR"]]] as const) {
    it(`${label}: no banner, no legacy disclosure, no supplier-pricing workspace, no supplier data`, async () => {
      const rep = roles[0] === "REP"; // the Rep sees the read-only Phase 2 note; an Estimator without cost visibility keeps the steps
      await open(verified(), [...roles], { commercials: false, waitFor: rep ? "phase2-readonly" : "step-rail" });
      if (!rep) await waitFor(() => expect(screen.getByTestId("step-rail")).toBeTruthy());
      for (const id of ["cost-next-action", "disc-legacy-costing", "disc-cost-capture", "disc-supplier-pricing", "estimator-pricing-panel", "verify-block", "estimator-workspace", "commercial-summary"]) expect(screen.queryByTestId(id), id).toBeNull();
      expect(document.body.textContent ?? "").not.toMatch(/Fixture supplier|Supplier pricing and verification|Legacy costing/);
    }, 60000);
  }
});

describe("the banner never names an action the sign-off would refuse", () => {
  it("verified costs but the quotation is not READY: the workspace never offers sign-off or approval", async () => {
    await openWs(verified(), ["ESTIMATOR"], { unmapped: true });
    await screen.findByTestId("next-action");
    expect(screen.getByTestId("next-action").textContent).not.toMatch(/Sign off this quotation|Mark reviewed|Next: Manager approval/);
  }, 60000);
  it("an approved (final) quotation shows the frozen banner", async () => {
    await open(verified(), ["MANAGER"], { state: "MANAGER_APPROVED_FINAL", waitFor: "cost-next-action" });
    expect(screen.getByTestId("cost-next-action-headline").textContent).toMatch(/frozen/);
  }, 60000);
});

describe("the incomplete-costing waiver mirrors the server: Manager only, enabled for a Manager", () => {
  it("a Manager on a legacy quotation can use the waiver form (not under a disabled fieldset); the Estimator-only viewer gets no form and a note", async () => {
    await open(undefined, ["MANAGER"], { waitFor: "disc-cost-capture", noWaiver: true });
    fireEvent.click(screen.getByTestId("disc-cost-capture").querySelector("summary")!);
    const input = (await screen.findByLabelText(/Exception reason/, {}, { timeout: 15000 })) as HTMLInputElement;
    expect(input.disabled).toBe(false);
    expect(input.closest("fieldset[disabled]")).toBeNull();
    expect(screen.queryByRole("button", { name: /Capture latest costs from Cin7/ })).toBeNull(); // Estimator-only controls are not offered to a Manager
    cleanup();
    await open(undefined, ["ESTIMATOR"], { waitFor: "disc-cost-capture", noWaiver: true, quoteType: "day_to_day" });
    await screen.findByTestId("waiver-manager-only", {}, { timeout: 15000 });
    expect(screen.queryByLabelText(/Exception reason/)).toBeNull();
  }, 90000);
});

// ── UX correction pass: the new experience owns activation, and the legacy commercial summaries leave the primary Estimator view ─────────────────────────────────────────────────────────────────
describe("switching supplier pricing on is offered inside the new Estimator experience", () => {
  it("a submitted project quotation with supplier pricing OFF opens the Estimator on ONE first task (start supplier costing) in the workspace layout: no four-step wizard, no stacked technical panels", async () => {
    await open(undefined, ["ESTIMATOR"], { waitFor: "supplier-costing-start" });
    const panel = screen.getByTestId("activation-panel");
    expect(panel.textContent).toMatch(/Supplier costs to enter/);
    expect(screen.getByTestId("cost-queue").querySelectorAll("li").length).toBeGreaterThan(0); // the queue of items that need a supplier cost
    expect(screen.getByTestId("activation-preview").textContent).toMatch(/Before you save/); // the financial impact is shown BEFORE any cost is saved
    expect(screen.getByTestId("activation-preview").textContent).toMatch(/Estimated partial total before new costs/);
    expect(screen.getByTestId("reconfirm-note").textContent).toMatch(/Rep must reconfirm/);
    expect(screen.getAllByTestId("phase-header")).toHaveLength(1);
    expect(screen.getAllByTestId("next-action")).toHaveLength(1);
    expect(screen.getByTestId("next-action-headline").textContent).toMatch(/Enter supplier cost for/);
    for (const gone of ["step-rail", "disc-supplier-pricing", "disc-cost-capture", "disc-margin", "quote-summary-bar", "stage-nav-toggle", "estimator-workspace", "other-estimator-actions", "use-legacy-costing-link"]) expect(screen.queryByTestId(gone), gone).toBeNull();
    // ALL the Estimator's essential actions are sections of THIS screen, not the older wizard
    expect(screen.getByTestId("signoff-panel").tagName).toBe("SECTION"); // sign-off sits right after the work, not inside a collapsed section
    for (const id of ["mapping", "costs", "final"]) expect(screen.getByTestId(`est-section-${id}`).tagName, id).toBe("DETAILS");
    expect(screen.getByTestId("est-section-mapping").textContent).toMatch(/Products and packages/);
    expect(screen.getByTestId("est-section-costs").textContent).toMatch(/Supplier costs and pricing exceptions/);
    expect(screen.getByTestId("est-section-final").textContent).toMatch(/Final readiness review/);
    expect(screen.getByTestId("signoff-panel").textContent).toMatch(/Sign-off/);
    expect(within(screen.getByTestId("signoff-panel")).getByTestId("return-section")).toBeTruthy();
    expect(within(screen.getByTestId("est-section-mapping")).getByRole("button", { name: /Confirm source-backed mappings/ })).toBeTruthy();
    expect(document.querySelectorAll('[data-testid="phase-stepper"]')).toHaveLength(1); // one phase line, not a second set of phase cards
  }, 60000);
  it("an Estimator can map products, confirm packages, review readiness and sign off or return to the Rep from the modern screen: no link to an older panel is needed", async () => {
    await open(undefined, ["ESTIMATOR"], { waitFor: "supplier-costing-start" });
    expect(screen.getByTestId("estimator-checklist-intro").textContent).toMatch(/Readiness checks and supporting detail/);
    expect(screen.queryByTestId("use-legacy-costing-link")).toBeNull();
    const signoff = screen.getByTestId("signoff-panel");
    expect(within(signoff).getByTestId("return-section")).toBeTruthy();
    expect(within(signoff).getByRole("button", { name: /Return to rep/i })).toBeTruthy();
    expect(within(signoff).getByRole("button", { name: /^Sign off/i })).toBeTruthy(); // the sign-off action itself, with its existing gate
    // the section statuses are plain words
    expect(["Complete", "Needs attention", "Waiting"]).toContain(screen.getByTestId("est-section-status-mapping").textContent);
  }, 90000);
  it("COMPLETE WORKFLOW (disposable fixture): from the modern screen the Estimator returns the quotation to the Rep with a reason; it comes back as a new revision with the Rep", async () => {
    const id = await open(undefined, ["ESTIMATOR"], { waitFor: "supplier-costing-start" });
    const signoff = screen.getByTestId("signoff-panel");
    const btn = within(signoff).getByRole("button", { name: /Return to rep/i }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true); // no reason yet: the existing gate
    fireEvent.change(within(signoff).getByLabelText(/Return to rep — reason/), { target: { value: "Please confirm the delivery charge with the customer." } });
    await waitFor(() => expect(btn.disabled).toBe(false));
    fireEvent.click(btn);
    await waitFor(() => expect([...document.querySelectorAll('[data-testid="action-feedback"]')].map((e) => e.textContent).join(" | ")).toMatch(/[Rr]eturned|could not|not allowed|error/i), { timeout: 20000 });
    await waitFor(() => { const r = (db.rows("newquip_quotes") as Array<Record<string, unknown>>).find((x) => x.id === id)!; expect(r.state).toBe("REP_DRAFT"); expect(r.revision).toBe(2); }, { timeout: 20000 });
  }, 90000);

  it("COMPLETE WORKFLOW: the start screen has its own Save draft, so an edit made in Products and packages can be saved without any older panel", async () => {
    const id = await open(undefined, ["ESTIMATOR"], { waitFor: "supplier-costing-start" });
    const row = screen.getByTestId("start-save-row");
    const save = within(row).getByRole("button", { name: /^Save draft$/ }) as HTMLButtonElement;
    expect(save.disabled).toBe(true); // nothing to save yet
    const mapping = screen.getByTestId("est-section-mapping");
    fireEvent.click(mapping.querySelector("summary")!);
    // a pricing exception: a manual unit price with its reason, in the same section
    fireEvent.change(within(mapping).getByLabelText(/Unit price for Feed saver mat/), { target: { value: "1000" } });
    fireEvent.change(within(mapping).getByLabelText(/Reason for the manual price of Feed saver mat/), { target: { value: "Supplier quote by phone, ref UX-77" } });
    await waitFor(() => expect(save.disabled).toBe(false)); // the edit is unsaved: Save draft is now live
    expect(within(row).getByTestId("save-state").textContent).toMatch(/Unsaved changes/);
    expect(screen.getByTestId("activation-paused").textContent).toMatch(/Save them first/); // starting supplier costing reloads the quotation: unsaved edits are never discarded silently
    fireEvent.click(save);
    await waitFor(() => expect(JSON.stringify((db.rows("newquip_quotes") as Array<Record<string, unknown>>).find((r) => r.id === id)!.draft)).toContain("Supplier quote by phone, ref UX-77"), { timeout: 20000 }); // saved
  }, 90000);

  it("the queue is the one way in: no second set of section links; selecting an item highlights its row and opens its form; sign-off blockers link back to the queue", async () => {
    await open(undefined, ["ESTIMATOR"], { waitFor: "supplier-costing-start" });
    expect(screen.queryByTestId("estimator-section-index")).toBeNull();
    const rows = screen.getByTestId("cost-queue").querySelectorAll("li");
    expect(rows.length).toBe(2);
    expect(rows[0].getAttribute("aria-current")).toBe("true"); // the first item is selected
    const second = within(rows[1] as HTMLElement).getByRole("button", { name: /Enter cost for/ });
    fireEvent.click(second);
    await waitFor(() => expect(screen.getByTestId("cost-queue").querySelectorAll("li")[1].getAttribute("aria-current")).toBe("true"));
    expect(screen.getByTestId("cost-form-panel").textContent).toMatch(/PNQ082|CCM feeder/);
    const blockers = screen.getByTestId("signoff-blockers");
    expect(blockers.textContent).toMatch(/2 supplier costs to enter/);
    expect(within(screen.getByTestId("signoff-blockers-panel")).getByTestId("signoff-others").textContent).toMatch(/Manager:/);
    expect((screen.getByTestId("est-section-mapping") as HTMLDetailsElement).open).toBe(false); // no section is open by default: the first task is the page
  }, 90000);

  it("Save on the first-cost form is never treated as leaving the page: no 'unsaved changes' confirm, while sign-off still asks", async () => {
    await open(undefined, ["ESTIMATOR"], { waitFor: "supplier-costing-start" });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.change(await screen.findByLabelText("Where this cost comes from"), { target: { value: "x" } }); // the form is now dirty
    const panel = screen.getByTestId("cost-form-panel");
    fireEvent.click(within(panel).getByTestId("go-to-blocker")); // an ENABLED button inside the form (Save itself is disabled until a Cin7 supplier is chosen)
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByTestId("signoff-panel")).getByRole("button", { name: /Sign off for Manager approval/ }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    confirm.mockRestore();
  }, 90000);

  it("Estimator-priced lines are listed apart from the supplier-cost queue with their real status; the pricing impact uses the app's own figures; the form shows what is needed to save and takes the user to a blocked section", async () => {
    await open(undefined, ["ESTIMATOR"], { waitFor: "supplier-costing-start" });
    const queue = screen.getByTestId("cost-queue").textContent!;
    const priced = screen.getByTestId("estimator-priced").textContent!;
    const rows = [...screen.getByTestId("estimator-priced").querySelectorAll("li")];
    expect(priced).toMatch(/Priced by the Estimator/);
    for (const r of rows) expect(queue).not.toContain(r.querySelector("span")!.textContent!); // never in both lists
    // impact: current total - excluded = partial total (the same numbers the activation model computes)
    const parse = (t: string) => Number(t.replace(/[^\d,]/g, "").replace(",", "."));
    const cur = parse(screen.getByTestId("impact-current").textContent!); const ex = parse(screen.getByTestId("activation-excluded-total").textContent!); const after = parse(screen.getByTestId("activation-total-after").textContent!);
    expect(Math.round((cur - ex) * 100)).toBe(Math.round(after * 100));
    await waitFor(() => expect(screen.getByTestId("activation-form")).toBeTruthy(), { timeout: 20000 });
    expect(within(screen.getByTestId("activation-form")).getByTestId("save-why").textContent).toMatch(/^Needs: .*(\(and \d+ more\))?/);
    expect(screen.getByTestId("freight-blocker")).toBeTruthy(); // the empty freight factor is a blocker: its section is open and marked
    expect((screen.getByTestId("freight-section") as HTMLDetailsElement).open).toBe(true);
    fireEvent.click(screen.getByTestId("go-to-blocker")); // takes the user straight to the blocked field
    expect(screen.getByTestId("go-to-blocker").textContent).toMatch(/freight field/);
    expect((screen.getByRole("button", { name: /Save cost and switch on supplier pricing/ }) as HTMLButtonElement).disabled).toBe(true);
  }, 90000);

  it("Save draft says in visible words why it is disabled", async () => {
    await open(undefined, ["ESTIMATOR"], { waitFor: "supplier-costing-start" });
    expect(screen.getByTestId("start-save-why").textContent).toMatch(/Nothing to save: there are no unsaved changes/);
  }, 90000);

  it("is not offered to a Manager-only viewer, a viewer without cost visibility, a day-to-day quotation, or once supplier pricing is on", async () => {
    await open(undefined, ["MANAGER"], { waitFor: "stage2-status-line" });
    expect(screen.queryByTestId("activation-panel")).toBeNull();
    cleanup();
    await open(undefined, ["ESTIMATOR"], { commercials: false, waitFor: "stage2-status-line" });
    expect(screen.queryByTestId("activation-panel")).toBeNull();
    cleanup();
    await open(undefined, ["ESTIMATOR"], { quoteType: "day_to_day", waitFor: "stage2-status-line" });
    expect(screen.queryByTestId("activation-panel")).toBeNull();
    cleanup();
    await openWs(verified());
    expect(screen.queryByTestId("activation-panel")).toBeNull();
  }, 120000);
});

describe("Phase 2 workspace mode: no conflicting legacy commercial summary in the primary view", () => {
  it("the banner's price-list margin/total are hidden, the legacy total-changed alert is gone, and the handoff comparison and evidence panels sit in a collapsed Record area", async () => {
    await openWs(verified());
    await screen.findByTestId("commercial-summary");
    expect(screen.queryByTestId("quote-summary-bar")).toBeNull(); // the legacy calculation strip is gone: ONE compact header replaces it
    expect(screen.queryByTestId("calc-banner-figures")).toBeNull();
    // the legacy calculation banner's price-list margin and total are absent from the whole primary view in workspace mode
    expect(screen.queryByText(/Indicative margin \(price-list basis\)/i)).toBeNull();
    expect(screen.queryByTestId("total-caption")).toBeNull();
    expect(screen.queryByTestId("total-changed")).toBeNull();
    const rec = screen.queryByTestId("ws-record");
    if (rec) expect(rec.hasAttribute("open")).toBe(false);
  }, 60000);
  it("the 'total changed, return to the Rep to reconfirm' explanation sits inside the closed Details AND is announced by a live status outside it", async () => {
    await openWs(verified());
    await screen.findByTestId("commercial-summary");
    const details = screen.getByTestId("header-details");
    expect(details.hasAttribute("open")).toBe(false);
    const detail = within(details).getByTestId("amount-change-detail");
    expect(detail.textContent).toMatch(/reconfirm/i);
    const live = screen.getByTestId("stage2-status-line");
    expect(details.contains(live)).toBe(false);
    expect(live.getAttribute("role")).toBe("status");
    expect(live.textContent).toContain(detail.textContent!);
  }, 60000);
});

describe("a quotation returned to the Rep: the Estimator lands on the read-only workspace, never the Rep's form", () => {
  it("REP_DRAFT revision 2, Estimator-only, no ?stage=: Cost & Verify mounts with a prominent 'awaiting the Rep' message and no edit actions", async () => {
    await openWs(verified(), ["ESTIMATOR"], { state: "REP_DRAFT", revision: 2 });
    const banner = await screen.findByTestId("awaiting-rep-banner");
    expect(banner.textContent).toMatch(/Awaiting the Rep/);
    expect(banner.textContent).toMatch(/read-only/);
    expect(screen.queryByTestId("step-rail-s1")).toBeNull();
    expect(screen.queryByRole("button", { name: /Record evidence|Save/ })).toBeNull();
  }, 60000);

  it("a Rep on the same returned quotation still lands on Stage 1 (no workspace, no banner)", async () => {
    await open(verified(), ["REP"], { state: "REP_DRAFT", revision: 2, waitFor: "stage-nav" });
    expect(screen.queryByTestId("awaiting-rep-banner")).toBeNull();
    expect(screen.queryByTestId(WS)).toBeNull();
  }, 60000);
});
