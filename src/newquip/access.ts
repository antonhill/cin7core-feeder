import { resolveDeploymentProfile, parseOrgIdList, parseNameList } from "@/lib/deployment-profile";
import { TOOLBOX_PROFILE_NEWQUIP_ORG_IDS, TOOLBOX_PROFILE_OPERATIONAL_CUSTOMER_DENYLIST } from "./profile-defaults";

// Who can see the NewQuip Grower POC. Deliberately client-safe (no server-only imports) so the
// guard in require-newquip-poc-org.ts and any client check share ONE list.
//
// This follows the existing single-client precedent (a single immutable org id),
// not a hostname/email/name. Chosen over a new MODULES entry because a module toggle is ON by default
// for every org and would need a migration (disabled_modules seed) to hide — and migrations are out of
// scope for this interim build. If this POC is productised, replace with a per-org flag.
//
// Looked up read-only on 2026-10-13: two organisations are named "NewQuip POC"; only this one has a
// connected Cin7 instance (also named "NewQuip POC"). The other (1a1a7fd8-…) has none and is NOT listed.
//
// DEPLOYMENT PROFILE (src/lib/deployment-profile.ts): in a DEPLOYMENT_PROFILE=newquip deployment the list comes ONLY from
// NEWQUIP_ORG_IDS (comma-separated uuids). Unset or malformed => empty list => nobody is a NewQuip org (fail closed).
// The shared Toolbox profile keeps the constant from profile-defaults.ts, unchanged.

const PROFILE = resolveDeploymentProfile();
export const NEWQUIP_POC_ORG_IDS: readonly string[] =
  PROFILE === "newquip" ? parseOrgIdList(process.env.NEWQUIP_ORG_IDS) : TOOLBOX_PROFILE_NEWQUIP_ORG_IDS;

export function isNewquipPocOrg(orgId: string): boolean {
  return NEWQUIP_POC_ORG_IDS.includes(orgId);
}

/**
 * The ONE Cin7 instance ("NewQuip POC") the acceptance proofs may use. P0 refuses to run against any other instance, and never picks one for
 * you: if the org has zero, several, or a different active instance, P0 fails with the facts.
 */
export const NEWQUIP_POC_CIN7_INSTANCE_ID: string =
  PROFILE === "newquip" ? (parseOrgIdList(process.env.NEWQUIP_CIN7_INSTANCE_ID)[0] ?? "") : "30eac8f2-d55c-486c-be70-a5f2d778a761"; // "" never matches an instance: fail closed

/** Customers that must never be used by a proof (operational customers). Matched case-insensitively as a substring of the name. */
export const OPERATIONAL_CUSTOMER_DENYLIST: readonly string[] =
  PROFILE === "newquip" ? parseNameList(process.env.NEWQUIP_OPERATIONAL_CUSTOMER_DENYLIST) : TOOLBOX_PROFILE_OPERATIONAL_CUSTOMER_DENYLIST;

// A dedicated NewQuip deployment that is missing its tenant configuration is a misconfiguration, not a valid state. Fail closed is already
// guaranteed above (empty list = nobody is NewQuip); this makes it loud in the server log instead of silent.
if (PROFILE === "newquip" && typeof window === "undefined") {
  if (NEWQUIP_POC_ORG_IDS.length === 0) console.warn("[deployment-profile] DEPLOYMENT_PROFILE=newquip but NEWQUIP_ORG_IDS is empty or malformed: no organisation is treated as NewQuip.");
  if (OPERATIONAL_CUSTOMER_DENYLIST.length === 0) console.warn("[deployment-profile] DEPLOYMENT_PROFILE=newquip but NEWQUIP_OPERATIONAL_CUSTOMER_DENYLIST is empty: the operational-customer protection for P0 proof projects is OFF. Set it to the names of real customers that proofs must never use.");
}
