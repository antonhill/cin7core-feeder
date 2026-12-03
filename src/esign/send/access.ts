import "server-only";
import { requireCurrentOrg, type CurrentOrg } from "@/lib/current-org";
import { requireOrgAdmin } from "@/lib/require-org-admin";
import { requireWriteAllowed } from "@/lib/billing";
import { createServiceRoleClient } from "@/supabase/server";
import { readEsignConfig } from "@/esign/send/config";

/** One message for every refusal, so the response never reveals which gate failed. */
export const ESIGN_UNAVAILABLE = "E-signing is not available for this organisation.";

/**
 * The e-sign gate (design record §7, §10). `requireModuleAccess` is NOT the gate: e-sign is not
 * in MODULES and that check allows unknown hrefs. Read: an authenticated org member + the
 * org's opt-in row + ESIGN_ENABLED. Write additionally: owner/admin (pilot) + the plan's write
 * check. Every read fails closed.
 */
export async function requireEsignAccess(mode: "read" | "write", env: Record<string, string | undefined> = process.env): Promise<CurrentOrg> {
  if (!readEsignConfig(env).enabled) throw new Error(ESIGN_UNAVAILABLE);
  const current = mode === "write" ? await requireOrgAdmin("send quotes for e-signature") : await requireCurrentOrg();

  const db = createServiceRoleClient();
  const { data, error } = await db.from("esign_org_settings").select("enabled").eq("org_id", current.orgId).maybeSingle();
  if (error || !data || data.enabled !== true) throw new Error(ESIGN_UNAVAILABLE);

  if (mode === "write") await requireWriteAllowed(current.orgId);
  return current;
}
