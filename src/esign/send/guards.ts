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
  | "PROVIDER_NOT_TEST_MODE"
  // Production profile (PR9)
  | "INVALID_PROFILE"
  | "PRODUCTION_PROFILE_ON_PREVIEW"
  | "DRILL_ON_PRODUCTION"
  | "SANDBOX_CONFIG_IN_PRODUCTION"
  | "PROVIDER_MODE_NOT_LIVE"
  | "PROVIDER_IN_TEST_MODE"
  | "RECIPIENT_MANUAL_NOT_APPROVED";

/**
 * The guard for the configured profile (PR9). The sandbox profile is the pilot's unchanged rules.
 * Production rules (ESIGN_PROFILE=production, never the default):
 *   - a Production deployment, or a Preview only with ESIGN_PRODUCTION_DRILL=true (a drill on a
 *     Production deployment is refused); development and unknown deployments are refused;
 *   - a drill keeps the sandbox limits: the Spark Demo instance and the recipient allow-list;
 *   - a real Production deployment must carry NO sandbox-only setting (attestation, sandbox
 *     instance, allow-list), so a sandbox configuration can never leak into production;
 *   - the signing-app origin is required; a manually typed recipient (not the quote's Cin7 contact)
 *     is refused unless ESIGN_ALLOW_MANUAL_RECIPIENTS=true (pass `recipientSource` when known).
 * The provider must be in LIVE mode for production (checked by the flow with providerModeRefusalsFor).
 */
export function sendGuardRefusals(config: EsignConfig, instanceId: string, recipientEmail: string, recipientSource?: "cin7_contact" | "manual"): GuardRefusal[] {
  if (config.profile === "sandbox") return staticSandboxRefusals(config, instanceId, recipientEmail);
  // Fail closed: only an explicit "production" reaches the production rules.
  if (config.profile !== "production") return ["INVALID_PROFILE"];
  const out: GuardRefusal[] = [];
  if (!config.enabled) out.push("ESIGN_DISABLED");
  if (config.deployEnv === "production") {
    if (config.productionDrill) out.push("DRILL_ON_PRODUCTION");
    if (config.sandboxSettingsPresent) out.push("SANDBOX_CONFIG_IN_PRODUCTION");
  } else if (config.deployEnv === "preview") {
    if (!config.productionDrill) out.push("PRODUCTION_PROFILE_ON_PREVIEW");
    else {
      if (!config.sandboxInstanceId) out.push("SANDBOX_INSTANCE_NOT_CONFIGURED");
      else if (instanceId !== config.sandboxInstanceId) out.push("NOT_SANDBOX_INSTANCE");
      if (!config.recipientAllowlist.has(recipientEmail.trim().toLowerCase())) out.push("RECIPIENT_NOT_ALLOWLISTED");
    }
  } else if (config.deployEnv === "development") out.push("NOT_PREVIEW_DEPLOYMENT");
  else out.push("UNKNOWN_DEPLOYMENT");
  if (!config.signingAppOrigin) out.push("SIGNING_APP_ORIGIN_MISSING");
  if (recipientSource === "manual" && !config.allowManualRecipients) out.push("RECIPIENT_MANUAL_NOT_APPROVED");
  return out;
}

/** Provider mode for the profile: sandbox = test mode with test markers; production = live mode, no test markers. */
export function providerModeRefusalsFor(config: EsignConfig, markers: TestModeMarkers): GuardRefusal[] {
  // Production fails closed on ANY test-mode signal (review: the all-signals threshold was designed
  // for the sandbox direction and would fail open here).
  if (config.profile === "production") return markers.result === "test_markers_present" || markers.signals.length > 0 ? ["PROVIDER_IN_TEST_MODE"] : [];
  return providerModeRefusals(markers);
}

/** The configured provider mode must match the profile before any provider call. */
export function configuredModeRefusals(config: EsignConfig): GuardRefusal[] {
  if (config.profile === "production") return config.providerMode === "live" ? [] : ["PROVIDER_MODE_NOT_LIVE"];
  return config.providerMode === "test" ? [] : ["PROVIDER_NOT_TEST_MODE"];
}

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
