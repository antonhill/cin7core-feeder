// Deployment profile: ONE codebase, several deployments. `DEPLOYMENT_PROFILE` selects which tenant configuration a
// deployment runs with. It is read once, server-side only (it is deliberately not NEXT_PUBLIC_*).
//
//   unset / "toolbox"  -> the shared Spark Toolbox deployment (behaviour unchanged from before this module existed)
//   "newquip"          -> a dedicated NewQuip deployment: tenant ids and operational lists come ONLY from the environment
//   anything else      -> throws (fail closed: a typo must never silently select a different tenant model)
export type DeploymentProfile = "toolbox" | "newquip";

export function resolveDeploymentProfile(env: Record<string, string | undefined> = process.env): DeploymentProfile {
  const raw = env.DEPLOYMENT_PROFILE?.trim();
  if (raw === undefined || raw === "" || raw === "toolbox") return "toolbox";
  if (raw === "newquip") return "newquip";
  throw new Error(`Unknown DEPLOYMENT_PROFILE "${raw}" (expected "toolbox" or "newquip")`);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Parses a comma-separated list of organisation ids. Malformed entries are dropped, never guessed (fail closed: empty = nobody). */
export function parseOrgIdList(raw: string | undefined): string[] {
  return (raw ?? "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => UUID.test(s));
}

/** Comma-separated, case-insensitive customer-name substrings a proof must never use. Newquip profile: environment only. */
export function parseNameList(raw: string | undefined): string[] {
  return (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}
