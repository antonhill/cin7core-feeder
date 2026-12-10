import "server-only";
// The effective NewQuip actor for the customer / document actions: the same identity resolution as actions.ts (NewQuip org check, Quotes module access, Demo Mode
// effective user, tier, functional roles) - re-established inside EVERY action. Kept here (not in a "use server" file) so several action files can share it.
import { requireModuleAccess } from "@/lib/authorization";
import { requireOrgAdmin } from "@/lib/require-org-admin";
import { logActivity } from "@/lib/activity-log";
import { createServiceRoleClient } from "@/supabase/server";
import { QUOTES_MODULE } from "@/app/module-nav";
import { requireNewquipPocOrg } from "@/newquip/require-newquip-poc-org";
import { type OrgTier, type QuoteRole } from "@/newquip/quote/roles";
import { toQuoteRoles } from "@/lib/approvals/roles";
import { canSeeCosts, resolveRoles } from "@/lib/approvals/role-store";
import { narrowTier, resolveSwitchState } from "@/lib/approvals/role-switch-store";
import { RequestMemo } from "@/lib/approvals/request-memo";
import type { SwitchRole } from "@/lib/approvals/active-role";
import { assertQuoteAccess } from "@/lib/newquip-quotes/quote-store";
import type { QuoteAccessActor } from "@/lib/newquip-quotes/quote-access";
import { demoAuditDetail, resolveActing, type DemoInfo } from "@/lib/demo-mode/context";

export interface Actor {
  /** The EFFECTIVE user (under Demo Mode, the allowlisted test account). Permissions evaluate this one. */
  orgId: string; userId: string; email: string; tier: OrgTier; roles: ReadonlySet<QuoteRole>; canSeeCost: boolean;
  /** Set only for a role-switch user: the ONE process role they are acting as (their real identity is still userId / email). */
  activeRole: SwitchRole | null;
  /** Set only while the owner is impersonating a demo identity. */
  demo: DemoInfo | null;
}
export type Db = ReturnType<typeof createServiceRoleClient>;

export async function authoriseActor(): Promise<Actor> {
  const current = await requireNewquipPocOrg();
  const { orgId } = current;
  const memo = new RequestMemo(); // this authorisation only: the role rows are read once instead of 3-4 times
  const access = await requireModuleAccess(QUOTES_MODULE.href, { allowDemo: true, current });
  const acting = await resolveActing(access, QUOTES_MODULE.href);
  let tier: OrgTier = "member";
  if (acting.demo) {
    tier = acting.tier === "admin" ? "admin" : "member";
  } else {
    try { await requireOrgAdmin("act as a NewQuip manager", { current: access }); tier = "admin"; } catch { tier = "member"; } // fail closed
  }
  const db = createServiceRoleClient();
  if (tier === "admin" && !(await narrowTier(db, orgId, acting.userId, true, memo))) tier = "member";
  const switchState = await resolveSwitchState(db, orgId, acting.userId, memo);
  const functional = await resolveRoles(db, orgId, acting.userId, tier === "admin", memo);
  return { orgId, userId: acting.userId, email: acting.email, tier, roles: toQuoteRoles(functional), canSeeCost: await canSeeCosts(db, orgId, acting.userId, tier === "admin", { memo }), demo: acting.demo, activeRole: switchState?.active ?? null };
}

/** The authenticated OWNER email when a Demo identity is active, else null. Recorded next to the effective user on every audited write. */
export const ownerEmailOf = (a: Actor): string | null => a.demo?.ownerEmail ?? null;

/** Audit record: the REAL owner is the actor; the effective user and the DEMO marker are in the detail. */
export async function auditActor(db: Db, a: Actor, i: { action: string; summary: string; detail: Record<string, unknown> }): Promise<void> {
  await logActivity(db, a.demo
    ? { orgId: a.orgId, actor: { userId: a.demo.ownerUserId, email: a.demo.ownerEmail }, action: i.action, summary: `[DEMO] ${i.summary}`, detail: { ...demoAuditDetail(a.demo, i.detail), ...(a.activeRole ? { effectiveRole: a.activeRole } : {}) } }
    : { orgId: a.orgId, actor: { userId: a.userId, email: a.email }, action: i.action, summary: i.summary, detail: { ...i.detail, ...(a.activeRole ? { effectiveRole: a.activeRole } : {}) } });
}

/** For the NewQuip layout: the role-switch state of the signed-in person (null for everyone who has no switch). Kept here so no new file needs service-role access. */
export async function currentSwitchState(orgId: string, userId: string) {
  return resolveSwitchState(createServiceRoleClient(), orgId, userId).catch(() => null);
}

export const errText = (e: unknown): string => (e instanceof Error ? e.message : "Unexpected error");

/** Rep isolation (see src/lib/newquip-quotes/quote-access.ts): the effective actor may act on this quotation, or it is "not found". Call inside EVERY action that takes a quotation id. */
export async function assertQuoteAccessFor(a: QuoteAccessActor, quoteId: string): Promise<void> {
  await assertQuoteAccess(createServiceRoleClient(), a, quoteId);
}
