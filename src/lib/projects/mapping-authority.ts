import "server-only";
// WHO MAY MAP PROJECT EQUIPMENT TO CIN7 PRODUCTS (decision: the NewQuip functional MANAGER role, not organisation administrator).
//
// Narrow by design: this is ONLY the local, audited mapping of a project's scope item to existing Cin7 products. It is NOT a general "manager" upgrade:
// creating or reconciling a Cin7 Sale, excluding equipment, saving reusable mappings, billing-scope access and every other action still require an organisation
// owner/admin (WriteGates.isManager). Organisation owners/admins keep everything they had. The role is resolved server-side from the organisation's own assignments
// (strict in the NewQuip organisation: no tier fallback, honours the role switch), so a Rep or Estimator, and anyone in another organisation, never qualifies.
import type { createServiceRoleClient } from "@/supabase/server";
import { resolveRoles } from "@/lib/approvals/role-store";
import { isNewquipPocOrg } from "@/newquip/access";

type Db = ReturnType<typeof createServiceRoleClient>;

export async function callerHoldsNewquipManagerRole(db: Db, orgId: string, userId: string): Promise<boolean> {
  if (!isNewquipPocOrg(orgId)) return false;
  try { return (await resolveRoles(db, orgId, userId, false)).has("MANAGER"); } catch { return false; } // fail closed
}
