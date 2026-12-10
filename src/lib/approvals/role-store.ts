import "server-only";
// Organisation-scoped functional roles and approval policies (migration 0112). Reads report "unavailable" (never "no roles") until the migration is applied, and
// every caller then keeps the Phase H tier behaviour. All writes are transactional database functions that also append the audit history.
import type { createServiceRoleClient } from "@/supabase/server";
import { DEFAULT_POLICIES, effectiveRoles, isFunctionalRole, validatePolicy, type FunctionalRole, type PolicySet, type StagePolicy } from "./roles";
import type { ApprovalDocType } from "./types";
import { activeSeesCosts, narrowToActive } from "./active-role";
import { resolveSwitchState } from "./role-switch-store";
import { roleRows, type RequestMemo } from "./request-memo";
import { isNewquipPocOrg } from "@/newquip/access";

type Db = ReturnType<typeof createServiceRoleClient>;
function fail(message: string): never { throw new Error(message); }
const missing = (m: string) => /does not exist|schema cache|relation|function .* does not exist|Could not find the function/i.test(m);
const PENDING = "Roles and approval policies are not available yet (database migration pending).";

export interface RoleAssignment { id: string; org_id: string; user_id: string; user_email: string; role: FunctionalRole; assigned_by_email: string; assigned_at: string }
export interface RoleEvent { id: string; user_id: string; user_email: string; role: string; action: "ASSIGNED" | "REMOVED"; actor_email: string; created_at: string }

/** Staged approvals and roles are available once migration 0112 is applied. */
export async function rolesAvailable(db: Db): Promise<boolean> {
  const r = await db.from("org_functional_roles").select("id").limit(1);
  if (!r.error) return true;
  if (missing(r.error.message)) return false;
  fail(`roles: ${r.error.message}`);
}

export async function listAssignments(db: Db, orgId: string, memo?: RequestMemo): Promise<RoleAssignment[] | null> {
  const r = await roleRows(db, orgId, memo);
  if (r.error) { if (missing(r.error.message)) return null; fail(r.error.message); }
  return ((r.data ?? []) as RoleAssignment[]).filter((a) => isFunctionalRole(a.role));
}

export async function strictRoles(db: Db, orgId: string): Promise<boolean> {
  // The NewQuip organisation is ALWAYS strict, in code: explicit assignments are the only source of roles, and a missing / unreadable / switched-off
  // approval_settings row can never fall back to the wide tier behaviour (member = Rep + Estimator, owner/admin = everything).
  if (isNewquipPocOrg(orgId)) return true;
  const r = await db.from("approval_settings").select("roles_enforced").eq("org_id", orgId).maybeSingle();
  if (r.error || !r.data) return false;
  return !!(r.data as { roles_enforced?: boolean }).roles_enforced;
}

/** The roles this person effectively holds in the organisation (server-side; never trusted from the client). A role-switch user holds only their ACTIVE process role. */
export async function resolveRoles(db: Db, orgId: string, userId: string, adminTier: boolean, memo?: RequestMemo): Promise<ReadonlySet<FunctionalRole>> {
  const all = await listAssignments(db, orgId, memo);
  // roles table unavailable: every other organisation keeps the Phase H tier behaviour; the NewQuip organisation gets NO process roles (fail closed).
  const roles = all === null ? effectiveRoles([], adminTier, isNewquipPocOrg(orgId)) : effectiveRoles(all.filter((a) => a.user_id === userId).map((a) => a.role), adminTier, await strictRoles(db, orgId));
  if (all === null) return roles;
  const sw = await resolveSwitchState(db, orgId, userId, memo);
  return sw ? narrowToActive(roles, sw.active) : roles;
}

/**
 * May this person see estimated costs and margins and make audited cost overrides? An organisation owner/admin, or someone EXPLICITLY given the Estimator or
 * Manager role. The tier fallback never grants it (otherwise every member would see cost), and Procurement / Rep / Project Manager / Administrator alone do not.
 * A role-switch user sees costs only while acting as Estimator or Manager: in Rep mode neither their admin tier nor their other roles reveal anything.
 */
export async function canSeeCosts(db: Db, orgId: string, userId: string, adminTier: boolean, opts?: { adminTierOverridesAssignments?: boolean; memo?: RequestMemo }): Promise<boolean> {
  const sw = await resolveSwitchState(db, orgId, userId, opts?.memo);
  if (sw) return activeSeesCosts(sw.active);
  const all = await listAssignments(db, orgId, opts?.memo);
  const mine = (all ?? []).filter((a) => a.user_id === userId);
  // Explicit assignments are authoritative in the NewQuip organisation: an owner/admin whose assignments do not include Estimator or Manager (Administrator only,
  // Rep, or no assignment at all) does NOT see cost just because of their tier. Only a caller that has itself verified admin and asks for the override (the
  // read-only Cin7 diagnostic) keeps the tier rule.
  if (adminTier && (!isNewquipPocOrg(orgId) || opts?.adminTierOverridesAssignments === true)) return true;
  return mine.some((a) => a.role === "ESTIMATOR" || a.role === "MANAGER");
}

/**
 * Admin-tier gates in the Projects module (internal costs, costing report, claim / variation / commercial-progress approval). Outside the NewQuip organisation the tier alone
 * passes, as before. In NewQuip the tier is NOT a Manager: the person must ALSO hold the explicit Manager role (an Administrator-only owner is refused). This only narrows.
 */
export async function tierHoldsManagerRole(db: Db, orgId: string, userId: string): Promise<boolean> {
  if (!isNewquipPocOrg(orgId)) return true;
  return (await resolveRoles(db, orgId, userId, true)).has("MANAGER");
}

/**
 * May this person record "Approve commercial progress" on a Project stage? (UAT finding 2026-11-26: the combined "organisation owner/admin tier AND Manager role"
 * rule was met by nobody, because the NewQuip Managers are plain members.) In the NewQuip organisation the EXPLICIT Manager role is the only thing that matters:
 * a member who holds it may approve, an owner/admin who does not hold it may not, and a person with no assignment in THIS organisation (another organisation,
 * or none) never can. Elsewhere the organisation owner/admin tier alone decides, exactly as before, and is checked by the caller. Never widens another gate.
 */
export async function holdsManagerRoleForCommercialApproval(db: Db, orgId: string, userId: string): Promise<boolean> {
  if (!isNewquipPocOrg(orgId)) return false; // the caller keeps the unchanged owner/admin-tier rule outside NewQuip
  const m = await db.from("org_members").select("role").eq("org_id", orgId).eq("user_id", userId).maybeSingle();
  if (m.error || !m.data) return false; // not a member of THIS organisation
  // adminTier here only ever adds ADMINISTRATOR (never MANAGER) in the always-strict NewQuip organisation, so the role-switch narrowTier is not needed; do not rely on it for more.
  const adminTier = (m.data as { role: string }).role === "owner" || (m.data as { role: string }).role === "admin";
  return (await resolveRoles(db, orgId, userId, adminTier)).has("MANAGER");
}

export interface OrgUser { userId: string; email: string; tier: "owner" | "admin" | "member"; roles: FunctionalRole[] }

export async function listOrgUsers(db: Db, orgId: string): Promise<OrgUser[]> {
  const m = await db.from("org_members").select("user_id, role").eq("org_id", orgId);
  if (m.error) fail(m.error.message);
  const assignments = (await listAssignments(db, orgId)) ?? [];
  const out: OrgUser[] = [];
  for (const row of (m.data ?? []) as Array<{ user_id: string; role: string }>) {
    const u = await db.auth.admin.getUserById(row.user_id);
    const email = u.data?.user?.email?.toLowerCase();
    if (!email) continue;
    out.push({ userId: row.user_id, email, tier: row.role === "owner" ? "owner" : row.role === "admin" ? "admin" : "member", roles: assignments.filter((a) => a.user_id === row.user_id).map((a) => a.role) });
  }
  return out.sort((a, b) => a.email.localeCompare(b.email));
}

/** Emails of the people who can act at a stage: explicit holders of the role, or (strict roles OFF and nobody holds it yet) the Phase H tier default. */
export async function emailsWithRole(db: Db, orgId: string, role: FunctionalRole): Promise<string[]> {
  const users = await listOrgUsers(db, orgId);
  const strict = await strictRoles(db, orgId);
  const holders = users.filter((u) => effectiveRoles(u.roles, u.tier !== "member", strict).has(role)).map((u) => u.email);
  return holders;
}

export async function assignRole(db: Db, gates: { canAdminister: boolean }, actorEmail: string, input: { orgId: string; userId: string; role: FunctionalRole }): Promise<boolean> {
  if (!gates.canAdminister) fail("Only an administrator can assign roles.");
  if (!isFunctionalRole(input.role)) fail("Unknown role.");
  const u = await db.auth.admin.getUserById(input.userId);
  const email = u.data?.user?.email;
  if (!email) fail("That user could not be found.");
  const r = await db.rpc("org_role_assign", { p_org: input.orgId, p_user: input.userId, p_email: email, p_role: input.role, p_actor: actorEmail });
  if (r.error) fail(missing(r.error.message) ? PENDING : r.error.message.replace(/^org_role: /, ""));
  return r.data === true;
}

export async function removeRole(db: Db, gates: { canAdminister: boolean }, actorEmail: string, input: { orgId: string; userId: string; role: FunctionalRole }): Promise<boolean> {
  if (!gates.canAdminister) fail("Only an administrator can remove roles.");
  const r = await db.rpc("org_role_remove", { p_org: input.orgId, p_user: input.userId, p_role: input.role, p_actor: actorEmail });
  if (r.error) fail(missing(r.error.message) ? PENDING : r.error.message);
  return r.data === true;
}

export async function roleHistory(db: Db, orgId: string, limit = 100): Promise<RoleEvent[]> {
  const r = await db.from("org_functional_role_events").select("*").eq("org_id", orgId);
  if (r.error) { if (missing(r.error.message)) return []; fail(r.error.message); }
  return ((r.data ?? []) as RoleEvent[]).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
}

// ── policies ────────────────────────────────────────────────────────────────

export async function loadPolicies(db: Db, orgId: string): Promise<PolicySet> {
  const r = await db.from("approval_policies").select("*").eq("org_id", orgId);
  const out: PolicySet = { QUOTE: [...DEFAULT_POLICIES.QUOTE], CLAIM: [...DEFAULT_POLICIES.CLAIM], VARIATION: [...DEFAULT_POLICIES.VARIATION] };
  if (r.error) { if (missing(r.error.message)) return out; fail(r.error.message); }
  for (const row of (r.data ?? []) as Array<{ doc_type: ApprovalDocType; stages: StagePolicy[] }>) {
    if (validatePolicy(row.doc_type, row.stages).length === 0) out[row.doc_type] = row.stages.map((s) => ({ stage: s.stage, role: s.role, approverEmail: s.approverEmail ? s.approverEmail.toLowerCase() : null }));
  }
  return out;
}

export async function savePolicy(db: Db, gates: { canAdminister: boolean }, actorEmail: string, input: { orgId: string; docType: ApprovalDocType; stages: StagePolicy[] }): Promise<void> {
  if (!gates.canAdminister) fail("Only an administrator can change approval policies.");
  const stages = input.stages.map((s) => ({ stage: s.stage, role: s.role, approverEmail: s.approverEmail ? s.approverEmail.trim().toLowerCase() : null }));
  const errors = validatePolicy(input.docType, stages);
  if (errors.length) fail(errors.join(" "));
  // A named approver must actually be able to act at that stage.
  for (const s of stages) {
    if (!s.approverEmail) continue;
    if (!(await emailsWithRole(db, input.orgId, s.role)).includes(s.approverEmail)) fail(`${s.approverEmail} does not hold the ${s.role.toLowerCase().replace("_", " ")} role, so cannot be the named approver for that stage.`);
  }
  const r = await db.rpc("approval_policy_save", { p_org: input.orgId, p_doc_type: input.docType, p_stages: stages, p_actor: actorEmail });
  if (r.error) fail(missing(r.error.message) ? PENDING : r.error.message.replace(/^approval_policy: /, ""));
}

export async function setStrictRoles(db: Db, gates: { canAdminister: boolean }, actorEmail: string, input: { orgId: string; strict: boolean }): Promise<void> {
  if (!gates.canAdminister) fail("Only an administrator can change this setting.");
  if (input.strict) {
    const a = (await listAssignments(db, input.orgId)) ?? [];
    if (!a.some((x) => x.role === "MANAGER")) fail("Assign the Manager role to at least one person before switching on strict roles, or nobody could approve.");
    if (!a.some((x) => x.role === "ESTIMATOR")) fail("Assign the Estimator role to at least one person before switching on strict roles, or no quotation could be signed off.");
  }
  const r = await db.from("approval_settings").upsert({ org_id: input.orgId, roles_enforced: input.strict, updated_by_email: actorEmail, updated_at: new Date().toISOString() }, { onConflict: "org_id" });
  if (r.error) fail(r.error.message);
}

/** Adds an ORDINARY member (never owner/admin, no module restriction) to the organisation. Returns false when the person was already a member. */
export async function addOrdinaryMember(db: Db, orgId: string, userId: string): Promise<boolean> {
  const r = await db.from("org_members").insert({ org_id: orgId, user_id: userId, role: "member", allowed_modules: null });
  if (r.error) { if (r.error.code === "23505") return false; fail(r.error.message); }
  return true;
}
