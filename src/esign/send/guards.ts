import "server-only";
// Sandbox guards (design record §10, §16.1 O1). Pure. Every refusal is a stable code; no secrets,
// recipients or ids are echoed back in messages.
import type { TestModeMarkers } from "@/esign/provider";
import type { EsignConfig } from "@/esign/send/config";

export type GuardRefusal =
  | "ESIGN_DISABLED"
  | "PRODUCTION_DEPLOYMENT"
  | "UNKNOWN_DEPLOYMENT"
  | "NOT_PREVIEW_DEPLOYMENT"
  | "SANDBOX_INSTANCE_NOT_CONFIGURED"
  | "NOT_SANDBOX_INSTANCE"
  | "RECIPIENT_NOT_ALLOWLISTED"
  | "NO_OWNER_ATTESTATION"
  | "SIGNING_APP_ORIGIN_MISSING"
  | "PROVIDER_NOT_TEST_MODE";

/** Checks that need no network call. Run first. */
export function staticSandboxRefusals(config: EsignConfig, instanceId: string, recipientEmail: string): GuardRefusal[] {
  const out: GuardRefusal[] = [];
  if (!config.enabled) out.push("ESIGN_DISABLED");
  if (config.deployEnv === "production") out.push("PRODUCTION_DEPLOYMENT");
  if (config.deployEnv === "unknown") out.push("UNKNOWN_DEPLOYMENT");
  // Sandbox pilot: Preview only (branch-scoped secrets, §16.1 O1); a laptop's `vercel dev` is refused.
  if (config.deployEnv === "development") out.push("NOT_PREVIEW_DEPLOYMENT");
  if (!config.sandboxInstanceId) out.push("SANDBOX_INSTANCE_NOT_CONFIGURED");
  else if (instanceId !== config.sandboxInstanceId) out.push("NOT_SANDBOX_INSTANCE");
  if (!config.recipientAllowlist.has(recipientEmail.trim().toLowerCase())) out.push("RECIPIENT_NOT_ALLOWLISTED");
  if (!config.sandboxAttestation) out.push("NO_OWNER_ATTESTATION");
  if (!config.signingAppOrigin) out.push("SIGNING_APP_ORIGIN_MISSING");
  return out;
}

/** The provider heuristic (O1): necessary, never sufficient on its own. */
export function providerModeRefusals(markers: TestModeMarkers): GuardRefusal[] {
  return markers.result === "test_markers_present" ? [] : ["PROVIDER_NOT_TEST_MODE"];
}
