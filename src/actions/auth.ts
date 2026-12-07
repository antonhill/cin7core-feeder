"use server";

import { redirect } from "next/navigation";
import { createSessionClient } from "@/supabase/server-session";
import { createServiceRoleClient } from "@/supabase/server";
import { getImpersonatedOrgId } from "@/lib/org-switch";
import { getActiveOrgCookie, resolveActiveOrgId } from "@/lib/active-org";
import { computeEffectiveDisabledModules, MODULES } from "@/app/module-nav";
import { isNewquipOnlyUser } from "@/newquip/route-guard";
import { isNewquipPocOrg } from "@/newquip/access";
import { newquipOnlyAllowList, toolboxGrantsOf } from "@/newquip/toolbox-access";

export async function signOutAction() {
  const supabase = await createSessionClient();
  await supabase.auth.signOut();
  redirect("/login");
}

/** Sign-out for the NewQuip shell: returns the user to the NewQuip sign-in rather than the Toolbox /login. */
export async function signOutNewquipAction() {
  const supabase = await createSessionClient();
  await supabase.auth.signOut();
  redirect("/newquip/login");
}

export interface CurrentUserInfo {
  email: string | null;
  isSuperAdmin: boolean;
  orgId: string | null;
  orgName: string | null;
  orgLogoUrl: string | null;
  /** True when a super-admin is currently viewing as an org other than one they're a real member of — drives the persistent "Viewing as" banner. */
  isImpersonating: boolean;
  /** True for a super-admin, or an org_members row with role 'owner'/'admin' — drives visibility of the Team settings icon and gates /settings/members server-side via requireOrgAdmin(). */
  isOrgAdmin: boolean;
  /** Module hrefs (e.g. "/reports") hidden from THIS USER — the org-wide gate (set by a super-admin on /admin) merged with this user's own allow-list (set by their org's owner/admin on /settings/members, see computeEffectiveDisabledModules). Empty means every module is visible to them. */
  disabledModules: string[];
  /** NewQuip-only users: the main Toolbox modules (hrefs) this person has been explicitly granted. Always [] for everyone else and for a NewQuip-only user with no grant. Navigation only: middleware and every action re-check. */
  toolboxGrants: string[];
  /** Profile-aware: true when the current org is a NewQuip organisation. Computed here (server) because the client nav cannot read DEPLOYMENT_PROFILE / NEWQUIP_ORG_IDS. */
  isNewquipOrg: boolean;
  /** Drives the trial banner in layout.tsx — kept as plain scalars rather than a nested BillingStatus object to minimize churn on this widely-called function. */
  subscriptionStatus: "trialing" | "active" | "past_due" | "canceled" | null;
  trialEndsAt: string | null;
  /** Security re-audit P1-8: true when this user has more than one org_members row — drives whether AppNav renders the active-org switcher at all (most users have exactly one, so this stays false for them and no extra org-list fetch happens). */
  hasMultipleOrgs: boolean;
}

/** Current user's email, super-admin status, org branding, and enabled modules — used to render the nav/home tiles. */
export async function getCurrentUserInfo(): Promise<CurrentUserInfo> {
  const supabase = await createSessionClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return {
      email: null,
      isSuperAdmin: false,
      orgId: null,
      orgName: null,
      orgLogoUrl: null,
      isImpersonating: false,
      isOrgAdmin: false,
      disabledModules: [],
      toolboxGrants: [],
      isNewquipOrg: false,
      subscriptionStatus: null,
      trialEndsAt: null,
      hasMultipleOrgs: false,
    };
  }

  const db = createServiceRoleClient();
  const { data: superAdminRow } = await db.from("super_admins").select("user_id").eq("user_id", user.id).maybeSingle();
  const isSuperAdmin = Boolean(superAdminRow);

  let orgId: string | null = null;
  let isImpersonating = false;
  // Impersonating super-admins have no org_members row for the impersonated
  // org (that's the whole point of the escape hatch) — allowedModules stays
  // null (unrestricted) and isOrgAdmin stays true for them below, same as
  // every other org-scoped check in this app bypasses membership for them.
  let allowedModules: string[] | null = null;
  let isOrgAdmin = isSuperAdmin;
  if (isSuperAdmin) {
    const impersonatedOrgId = await getImpersonatedOrgId();
    if (impersonatedOrgId) {
      orgId = impersonatedOrgId;
      isImpersonating = true;
    }
  }

  // Security re-audit P1-8: uses the SAME shared resolveActiveOrgId rule
  // requireCurrentOrg does, so the nav and every Server Action can never
  // disagree about which org is "current" for a multi-org member. Non-
  // throwing (unlike requireCurrentOrg) — the nav renders for super-admins
  // and not-yet-invited users too, who may have no org membership at all.
  let hasMultipleOrgs = false;
  if (!orgId) {
    const { data: memberships } = await db.from("org_members").select("org_id, role, allowed_modules").eq("user_id", user.id);
    hasMultipleOrgs = (memberships?.length ?? 0) > 1;
    const cookieOrgId = await getActiveOrgCookie();
    orgId = resolveActiveOrgId(cookieOrgId, (memberships ?? []).map((m) => m.org_id));
    const activeMembership = memberships?.find((m) => m.org_id === orgId);
    allowedModules = activeMembership?.allowed_modules ?? null;
    // Don't let a super-admin's own (possibly nonexistent) org_members row
    // downgrade isOrgAdmin — a super-admin not currently impersonating any
    // org (e.g. Anton's own account, with no membership row at all) must
    // stay true here, same as the impersonating branch above already does.
    if (!isSuperAdmin) isOrgAdmin = activeMembership?.role === "owner" || activeMembership?.role === "admin";
  }

  let orgName: string | null = null;
  let orgLogoUrl: string | null = null;
  let disabledModules: string[] = [];
  let toolboxGrants: string[] = [];
  let subscriptionStatus: CurrentUserInfo["subscriptionStatus"] = null;
  let trialEndsAt: string | null = null;
  if (orgId) {
    const { data: org } = await db
      .from("organizations")
      .select("name, logo_url, disabled_modules, subscription_status, trial_ends_at")
      .eq("id", orgId)
      .maybeSingle();
    orgName = org?.name ?? null;
    orgLogoUrl = org?.logo_url ?? null;
    if (isNewquipOnlyUser(orgId, isSuperAdmin)) {
      // NewQuip-only: allowed_modules is the explicit main-Toolbox grant list (null/[] = none); NewQuip's own workspace links stay on. See src/newquip/toolbox-access.ts.
      const registryHrefs = MODULES.map((m) => m.href);
      toolboxGrants = toolboxGrantsOf(allowedModules, registryHrefs).filter((h) => !(org?.disabled_modules ?? []).includes(h));
      disabledModules = computeEffectiveDisabledModules(org?.disabled_modules ?? [], newquipOnlyAllowList(allowedModules, registryHrefs, { toolbox: false }));
    } else {
      disabledModules = computeEffectiveDisabledModules(org?.disabled_modules ?? [], allowedModules);
    }
    subscriptionStatus = org?.subscription_status ?? null;
    trialEndsAt = org?.trial_ends_at ?? null;
  }

  return {
    email: user.email ?? null,
    isSuperAdmin,
    orgId,
    orgName,
    orgLogoUrl,
    isImpersonating,
    isOrgAdmin,
    disabledModules,
    toolboxGrants,
    isNewquipOrg: orgId != null && isNewquipPocOrg(orgId),
    subscriptionStatus,
    trialEndsAt,
    hasMultipleOrgs,
  };
}
