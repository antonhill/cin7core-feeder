import "server-only";
// E-sign send configuration (design record §10, §16.1 O1). Pure: reads only the env object passed in.

export interface EsignConfig {
  /** ESIGN_ENABLED=true. Off by default; off refuses every send. */
  enabled: boolean;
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
  return {
    enabled: env.ESIGN_ENABLED === "true",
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
