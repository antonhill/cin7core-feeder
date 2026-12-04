import "server-only";
import { unstable_rethrow } from "next/navigation";
import { requireCurrentOrg, type CurrentOrg } from "@/lib/current-org";
import { requireOrgAdmin } from "@/lib/require-org-admin";
import { requireWriteAllowed } from "@/lib/billing";
import { createServiceRoleClient } from "@/supabase/server";
import { readEsignConfig } from "@/esign/send/config";

/** One message for every refusal, so the response never reveals which gate failed. */
export const ESIGN_UNAVAILABLE = "E-signing is not available for this organisation.";

/**
 * The e-sign gate (design record §7, §10). `requireModuleAccess` is NOT the gate: e-sign is not
 * in MODULES and that check allows unknown hrefs. Read: an org OWNER/ADMIN + the org's opt-in
 * row + ESIGN_ENABLED (independent review S3: matches the 0131 RLS; requests carry commercial
 * snapshots, recipients and signed evidence). Write additionally: the plan's write check. Every
 * refusal fails closed with one message.
 */
export async function requireEsignAccess(mode: "read" | "write", env: Record<string, string | undefined> = process.env): Promise<CurrentOrg> {
  if (!readEsignConfig(env).enabled) throw new Error(ESIGN_UNAVAILABLE);
  // Order: session -> opt-in row -> role -> plan. Every refusal (including sign-in, role and plan
  // errors) becomes the same message, so a caller cannot learn which gate failed or that e-sign
  // exists for an org that has not opted in.
  try {
    const current = await requireCurrentOrg();
    const db = createServiceRoleClient();
    const { data, error } = await db.from("esign_org_settings").select("enabled").eq("org_id", current.orgId).maybeSingle();
    if (error || !data || data.enabled !== true) throw new Error("not opted in");
    const admin = await requireOrgAdmin("use e-signature");
    if (admin.orgId !== current.orgId || admin.userId !== current.userId) throw new Error("session changed");
    if (mode === "read") return current;
    await requireWriteAllowed(current.orgId);
    return current;
  } catch (e) {
    // Never swallow Next.js control flow (dynamic-usage bailout, redirect, notFound).
    unstable_rethrow(e);
    throw new Error(ESIGN_UNAVAILABLE);
  }
}
