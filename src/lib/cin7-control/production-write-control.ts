// The PRODUCTION Cin7 write control for NewQuip (pure; no I/O). Fail closed: with nothing configured, NO write for a NewQuip organisation or instance leaves Production.
//
// Every condition below must hold, and any doubt denies:
//   1. the deployment is an unrestricted Production (VERCEL_ENV "production" and not the UAT credential store);
//   2. NEWQUIP_PRODUCTION_CIN7_WRITES_ENABLED is exactly "true" (this is a SEPARATE switch from the Preview/UAT one and from the Toolbox quote one);
//   3. the deployment is wired to the approved Supabase project, and Cin7 is not read-only (the gateway would refuse anyway);
//   4. NEWQUIP_PRODUCTION_CIN7_WRITE_ALLOWLIST (server-only) lists the exact orgId:instanceId:accountId triple. An empty list, or ANY malformed entry, denies everything;
//   5. the organisation has exactly one active instance, and it is the listed one;
//   6. the Cin7 account id on the stored credential equals the listed account id (company identity: a swapped instance or credential cannot ride an old approval).
// The caller must ALSO hold a single-use Manager confirmation for the exact write (write-confirmation.ts); this module only decides whether a write is permitted at all.
// Nothing here enables anything: the switch and the allowlist are not set in any environment.
import { cin7ReadOnly } from "@/cin7/read-only";
import { supabaseWiring } from "@/lib/projects/write-flag";
import { NEWQUIP_POC_CIN7_INSTANCE_ID, NEWQUIP_POC_ORG_IDS } from "@/newquip/access";

export const PRODUCTION_WRITES_FLAG = "NEWQUIP_PRODUCTION_CIN7_WRITES_ENABLED";
export const PRODUCTION_WRITE_ALLOWLIST = "NEWQUIP_PRODUCTION_CIN7_WRITE_ALLOWLIST";

type Env = Readonly<Record<string, string | undefined>>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCOUNT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; // Cin7 account ids are GUIDs

/** An unrestricted Production deployment: the only place a real NewQuip write could ever happen. Preview, local and the UAT deployment are governed by write-flag.ts. */
export const isUnrestrictedProduction = (env: Env): boolean => env.VERCEL_ENV === "production" && env.CIN7_CREDENTIAL_STORE !== "uat";

/** Is this organisation / instance one the Production control protects? The NewQuip organisation and instance, by their immutable ids (already public in this repository). */
export const isProtectedTarget = (t: { orgId?: string | null; instanceId?: string | null }): boolean =>
  (!!t.orgId && NEWQUIP_POC_ORG_IDS.includes(t.orgId)) || t.instanceId === NEWQUIP_POC_CIN7_INSTANCE_ID;

export interface AllowEntry { orgId: string; instanceId: string; accountId: string }
export type AllowList = { valid: true; entries: AllowEntry[] } | { valid: false; reason: string };

/** `orgId:instanceId:accountId,...`. Anything other than well-formed entries makes the whole list invalid (nothing is guessed or partially accepted). */
export function parseAllowlist(raw: string | undefined): AllowList {
  const text = (raw ?? "").trim();
  if (!text) return { valid: false, reason: "The Production write allowlist is empty." };
  const entries: AllowEntry[] = [];
  for (const part of text.split(",")) {
    const bits = part.trim().split(":");
    if (bits.length !== 3 || !UUID.test(bits[0]) || !UUID.test(bits[1]) || !ACCOUNT.test(bits[2])) return { valid: false, reason: "The Production write allowlist is malformed, so every entry is ignored." };
    entries.push({ orgId: bits[0].toLowerCase(), instanceId: bits[1].toLowerCase(), accountId: bits[2].toLowerCase() });
  }
  return { valid: true, entries };
}

export interface WriteTarget {
  orgId: string; instanceId: string;
  /** The Cin7 account id on the stored credential for that instance. null = unknown (denied). */
  accountId: string | null;
  /** Every ACTIVE instance id of the organisation. null = could not be read (denied). */
  activeInstanceIds: readonly string[] | null;
}
export type WriteDecision = { allowed: true } | { allowed: false; reason: string };
const deny = (reason: string): WriteDecision => ({ allowed: false, reason });

export function decideProductionWrite(env: Env, t: WriteTarget): WriteDecision {
  if (!isUnrestrictedProduction(env)) return deny("This is not an unrestricted Production deployment.");
  if (env[PRODUCTION_WRITES_FLAG] !== "true") return deny("Production Cin7 writes for NewQuip are switched off.");
  if (!supabaseWiring(env as Record<string, string | undefined>).ok) return deny("This deployment is not wired to the approved database.");
  if (cin7ReadOnly(env)) return deny("Cin7 is read-only on this deployment.");
  const list = parseAllowlist(env[PRODUCTION_WRITE_ALLOWLIST]);
  if (!list.valid) return deny(list.reason);
  if (!UUID.test(t.orgId) || !UUID.test(t.instanceId)) return deny("The organisation or instance could not be identified.");
  if (!t.accountId || !ACCOUNT.test(t.accountId)) return deny("The Cin7 company on the stored credential could not be identified.");
  const entry = list.entries.find((e) => e.orgId === t.orgId.toLowerCase() && e.instanceId === t.instanceId.toLowerCase());
  if (!entry) return deny("This organisation and instance are not on the Production write allowlist.");
  if (entry.accountId !== t.accountId.toLowerCase()) return deny("The Cin7 company on the stored credential is not the one that was approved.");
  if (!t.activeInstanceIds || t.activeInstanceIds.length !== 1 || t.activeInstanceIds[0].toLowerCase() !== t.instanceId.toLowerCase()) return deny("The organisation must have exactly one active Cin7 instance, and it must be the approved one.");
  return { allowed: true };
}
