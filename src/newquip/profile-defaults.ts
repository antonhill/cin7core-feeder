// Defaults for the SHARED Toolbox deployment profile only. In a DEPLOYMENT_PROFILE=newquip deployment none of these are used:
// the tenant org ids come from NEWQUIP_ORG_IDS and the denylist from NEWQUIP_OPERATIONAL_CUSTOMER_DENYLIST.
// The filtered NewQuip export REPLACES this file with scripts/newquip-export-overlays/src/newquip/profile-defaults.ts so that
// no other Spark customer's name ships in the NewQuip deposit.

/** The shared deployment's NewQuip organisation (looked up read-only 2026-10-13). */
export const TOOLBOX_PROFILE_NEWQUIP_ORG_IDS: readonly string[] = ["e1aea782-d095-47ad-90fb-4fa65c9bf855"];

/** Operational customers of the shared deployment that a proof must never use. */
export const TOOLBOX_PROFILE_OPERATIONAL_CUSTOMER_DENYLIST: readonly string[] = ["AGRICO", "AFGRI", "AMANZIMNENGI"];
