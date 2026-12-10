import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireModuleAccess } from "@/lib/authorization";
import { requireOrgAdmin } from "@/lib/require-org-admin";
import { requireCurrentOrg } from "@/lib/current-org";
import { holdsManagerRoleForCommercialApproval } from "@/lib/approvals/role-store";
import { NEWQUIP_POC_ORG_IDS } from "@/newquip/access";
import * as projectStore from "@/lib/projects/project-store";
import * as actions from "../actions";
import * as delivery from "../delivery-actions";
import * as profit from "../profitability-actions";
import * as vb from "../variation-billing-actions";

// REAL business-manager gate (no shim) through the changed server actions, in the NewQuip organisation.
vi.mock("server-only", () => ({}));
vi.mock("@/lib/authorization", () => ({ requireModuleAccess: vi.fn() }));
vi.mock("@/lib/require-org-admin", () => ({ requireOrgAdmin: vi.fn() }));
vi.mock("@/lib/current-org", () => ({ requireCurrentOrg: vi.fn() }));
vi.mock("@/lib/demo-mode/context", () => ({ assertNoDemoImpersonation: vi.fn(async () => undefined) }));
vi.mock("@/lib/approvals/role-store", async (orig) => ({ ...(await orig<typeof import("@/lib/approvals/role-store")>()), holdsManagerRoleForCommercialApproval: vi.fn() }));
vi.mock("@/lib/approvals/approval-store", () => ({ approvalsAvailable: vi.fn(async () => false), decideDocument: vi.fn(), legacyCtx: vi.fn(() => ({})), submitForApproval: vi.fn(), withdrawPendingFor: vi.fn() }));
vi.mock("@/lib/projects/scope-access", async (orig) => ({ ...(await orig<typeof import("@/lib/projects/scope-access")>()), guardBillingScope: vi.fn(async () => undefined) }));
vi.mock("@/lib/activity-log", () => ({ logActivity: vi.fn(async () => undefined) }));
vi.mock("@/supabase/server", () => ({ createServiceRoleClient: () => ({ __db: true }) }));
vi.mock("@/lib/projects/project-store", () => ({ approveClaim: vi.fn(), setOpeningCommitments: vi.fn(), listProjectViews: vi.fn(async () => []), loadProjectView: vi.fn(async () => null) }));
vi.mock("@/lib/projects/variation-store", () => ({ approveVariation: vi.fn(), rejectVariation: vi.fn(), raiseVariation: vi.fn(), repriceVariation: vi.fn() }));
vi.mock("@/lib/projects/project-details-store", () => ({ loadProjectDetails: vi.fn(async () => null), updateProjectDetails: vi.fn() }));
vi.mock("@/lib/projects/delivery-allocation-store", async (orig) => ({ ...(await orig<typeof import("@/lib/projects/delivery-allocation-store")>()), createDelivery: vi.fn(async () => ({ id: "d", label: "x" })), setAllocation: vi.fn(), setDeliveryStatus: vi.fn(), confirmMilestone: vi.fn() }));

const NQ = NEWQUIP_POC_ORG_IDS[0];
const as = (tier: "member" | "admin" | "owner", manager: boolean) => {
  vi.mocked(requireModuleAccess).mockResolvedValue({ orgId: NQ, userId: "u", email: "u@x" } as never);
  vi.mocked(requireCurrentOrg).mockResolvedValue({ orgId: NQ, userId: "u" } as never);
  vi.mocked(requireOrgAdmin).mockImplementation(async () => { if (tier === "member") throw new Error("not admin"); return { orgId: NQ, userId: "u" } as never; });
  vi.mocked(holdsManagerRoleForCommercialApproval).mockResolvedValue(manager);
};
beforeEach(() => vi.clearAllMocks());

const CALLS: Array<[string, () => Promise<{ ok: boolean; error?: string }>]> = [
  ["approveClaimAction", () => actions.approveClaimAction("p", "c")],
  ["approveVariationAction", () => actions.approveVariationAction("p", "v")],
  ["rejectVariationAction", () => actions.rejectVariationAction("p", "v", "no")],
  ["setOpeningCommitmentsAction", () => actions.setOpeningCommitmentsAction("p", [{ stageId: "s", rands: "1" }], "r")],
  ["createDeliveryAction", () => delivery.createDeliveryAction("p", "L")],
  ["confirmMilestoneAction", () => delivery.confirmMilestoneAction("p", "s", "n")],
  ["getProfitabilityAction", () => profit.getProfitabilityAction("p")],
  ["searchVariationProductsAction", () => vb.searchVariationProductsAction("x")],
  ["startVariationBillingAction", () => vb.startVariationBillingAction("p", "v", [])],
];

describe("real Manager gate through the changed actions", () => {
  it.each(CALLS)("%s: a Manager who is a plain org MEMBER passes the gate", async (_n, run) => {
    as("member", true);
    const r = await run();
    expect(r.error ?? "").not.toMatch(/Manager role|not admin|Only an org owner/);
  });
  it.each(CALLS)("%s: an org OWNER without the Manager role is refused", async (_n, run) => {
    as("owner", false);
    const r = await run();
    expect(r.ok).toBe(false); expect(r.error).toMatch(/Manager role/);
  });
  it.each(CALLS)("%s: a member without the role (Rep / Estimator / Administrator-only) is refused", async (_n, run) => {
    as("member", false);
    expect((await run()).ok).toBe(false);
  });
  it("a refused caller causes no store write", async () => {
    as("admin", false);
    await actions.approveClaimAction("p", "c"); await actions.setOpeningCommitmentsAction("p", [], "r");
    expect(projectStore.approveClaim).not.toHaveBeenCalled(); expect(projectStore.setOpeningCommitments).not.toHaveBeenCalled();
  });
});
