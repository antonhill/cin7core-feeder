import "server-only";
// WHO IS A BUSINESS MANAGER IN THE PROJECTS MODULE (one definition, used by every Projects authorisation check, server and display).
//
//  - NewQuip organisation: the EXPLICIT functional Manager role, whatever the person's organisation tier (member, admin or owner). An owner/admin WITHOUT the role is
//    not a business Manager (organisation admin = system administration: members, credentials, configuration). Strict, membership of THIS organisation required,
//    honours the role switch, fails closed.
//  - Every other organisation: unchanged - an organisation owner/admin (requireOrgAdmin, which also lets a super-admin through).
//
// Organisation owner/admin still gates system administration elsewhere; it is deliberately NOT a Manager here. Rep / Estimator / Project Manager / Administrator alone never qualify.
import { requireCurrentOrg, type CurrentOrg } from "@/lib/current-org";
import { requireOrgAdmin } from "@/lib/require-org-admin";
import { assertNoDemoImpersonation } from "@/lib/demo-mode/context";
import { holdsManagerRoleForCommercialApproval } from "@/lib/approvals/role-store";
import { createServiceRoleClient } from "@/supabase/server";
import { isNewquipPocOrg } from "@/newquip/access";

/** Throws unless the caller is a business Manager of their own organisation. The action text names the thing refused. */
export async function requireBusinessManager(action: string): Promise<CurrentOrg> {
  const current = await requireCurrentOrg();
  if (!isNewquipPocOrg(current.orgId)) return requireOrgAdmin(action); // unchanged outside NewQuip
  await assertNoDemoImpersonation(`This Manager action (${action})`);
  let ok = false;
  try { ok = await holdsManagerRoleForCommercialApproval(createServiceRoleClient(), current.orgId, current.userId); } catch { ok = false; } // fail closed
  if (!ok) throw new Error(`This needs the Manager role: only a NewQuip Manager can ${action}.`);
  return current;
}

/** Display / branching form of the same decision. Fails closed (no session, no organisation, a lookup error: false). */
export async function callerIsBusinessManager(action = "act as a Manager"): Promise<boolean> {
  try { await requireBusinessManager(action); return true; } catch { return false; }
}
