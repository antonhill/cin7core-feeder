// Export overlay for src/newquip/profile-defaults.ts. A NewQuip deployment (DEPLOYMENT_PROFILE=newquip) reads its tenant
// ids and denylist from the environment; the shared-deployment defaults (which name other Spark customers) are not shipped.
// The org id below is NewQuip's own and is used only by the default profile, which the exported test-suite runs under.
export const TOOLBOX_PROFILE_NEWQUIP_ORG_IDS: readonly string[] = ["e1aea782-d095-47ad-90fb-4fa65c9bf855"];
export const TOOLBOX_PROFILE_OPERATIONAL_CUSTOMER_DENYLIST: readonly string[] = [];
