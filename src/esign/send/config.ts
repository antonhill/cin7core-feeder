import "server-only";
// E-sign send configuration (design record §10, §16.1 O1). Pure: reads only the env object passed in.

export interface EsignConfig {
  /** ESIGN_ENABLED=true. Off by default; off refuses every send. */
  enabled: boolean;
  /**
   * ESIGN_PROFILE. Unset = "sandbox" (the pilot rules, unchanged). "production" enables the
   * production rules (guards.ts productionRefusals); any other value is "invalid" and refuses all.
   */
  profile: "sandbox" | "production" | "invalid";
  /** ESIGN_PRODUCTION_DRILL=true: production rules on a PREVIEW, still Spark Demo + allow-list only. */
  productionDrill: boolean;
  /** ESIGN_ALLOW_MANUAL_RECIPIENTS=true: production may send to an address that is not the quote's Cin7 contact. Off by default. */
  allowManualRecipients: boolean;
  /** Any sandbox-only variable is set at all (raw presence, even if malformed). Refused on Production. */
  sandboxSettingsPresent: boolean;
  /** ESIGN_PROVIDER_MODE: "test" or "live" (anything else is treated as live and refused by the sandbox). */
  providerMode: "test" | "live";
  /** VERCEL_ENV. The pilot refuses to send from production. */
  deployEnv: "production" | "preview" | "development" | "unknown";
  /** ESIGN_SANDBOX_CIN7_INSTANCE_ID: the Spark Demo instance id (checked by id, never by name). */
  sandboxInstanceId: string | null;
  /** ESIGN_RECIPIENT_ALLOWLIST: comma-separated, lower-cased exact addresses. */
  recipientAllowlist: ReadonlySet<string>;
  /** ESIGN_SANDBOX_ATTESTATION: reference to the owner's recorded test-mode-key attestation (O1). */
  sandboxAttestation: string | null;
  /** ESIGN_SIGNING_APP_ORIGIN: https origin of the separate signing app (Option A, SA-1). */
  signingAppOrigin: string | null;
  /** ESIGN_REQUEST_TTL_DAYS (1..30, default 7). */
  requestTtlDays: number;
}

type Env = Record<string, string | undefined>;

function httpsOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.pathname !== "/" || u.search || u.hash) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** A reference to the owner's recorded attestation: at least 12 characters including a YYYY-MM-DD date. */
function attestation(raw: string | undefined): string | null {
  const t = raw?.trim() ?? "";
  return t.length >= 12 && t.length <= 200 && /\b\d{4}-\d{2}-\d{2}\b/.test(t) ? t : null;
}

export function readEsignConfig(env: Env = process.env): EsignConfig {
  const v = env.VERCEL_ENV;
  const deployEnv = v === "production" || v === "preview" || v === "development" ? v : "unknown";
  const ttl = Number.parseInt(env.ESIGN_REQUEST_TTL_DAYS ?? "", 10);
  const profileRaw = env.ESIGN_PROFILE?.trim() ?? "";
  return {
    enabled: env.ESIGN_ENABLED === "true",
    profile: profileRaw === "" || profileRaw === "sandbox" ? "sandbox" : profileRaw === "production" ? "production" : "invalid",
    productionDrill: env.ESIGN_PRODUCTION_DRILL === "true",
    allowManualRecipients: env.ESIGN_ALLOW_MANUAL_RECIPIENTS === "true",
    providerMode: env.ESIGN_PROVIDER_MODE === "test" ? "test" : "live",
    sandboxSettingsPresent: ["ESIGN_SANDBOX_ATTESTATION", "ESIGN_SANDBOX_CIN7_INSTANCE_ID", "ESIGN_RECIPIENT_ALLOWLIST"].some((k) => (env[k] ?? "").trim() !== ""),
    deployEnv,
    sandboxInstanceId: env.ESIGN_SANDBOX_CIN7_INSTANCE_ID?.trim() || null,
    recipientAllowlist: new Set(
      (env.ESIGN_RECIPIENT_ALLOWLIST ?? "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)),
    ),
    sandboxAttestation: attestation(env.ESIGN_SANDBOX_ATTESTATION),
    signingAppOrigin: httpsOrigin(env.ESIGN_SIGNING_APP_ORIGIN),
    requestTtlDays: Number.isInteger(ttl) && ttl >= 1 && ttl <= 30 ? ttl : 7,
  };
}
