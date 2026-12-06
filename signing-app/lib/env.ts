// The ONLY environment this app reads (SA-1). A test fails if any other variable is referenced.
//   ESIGN_TOOLBOX_ORIGIN      https origin of the Toolbox deployment serving /api/esign/internal/resolve
//   ESIGN_SIGNING_APP_KEY_ID  key id (rotation)
//   ESIGN_SIGNING_APP_KEY     base64url, >= 32 bytes (SA-2)
//   ESIGN_DOCUSEAL_REGION     "com" or "eu": which DocuSeal system signs (explicit; unset or any other
//                             value fails closed, so the app serves nothing that reaches the provider)
//   ESIGN_TOOLBOX_BYPASS      optional: a dedicated Vercel deployment-protection bypass secret for
//                             the protected Toolbox Preview (O12). Server-side only: sent solely as
//                             a request header to ESIGN_TOOLBOX_ORIGIN, never to a browser.
import { parseRegion, type Region } from "./embed-policy";

export interface SigningAppEnv {
  region: Region;
  toolboxOrigin: string;
  keyId: string;
  key: Buffer;
  toolboxBypass: string | null;
}

/** The explicit region setting alone (the CSP needs it even when the rest of the setup is wrong). */
export function readRegion(env: Record<string, string | undefined> = process.env): Region | null {
  return parseRegion(env.ESIGN_DOCUSEAL_REGION);
}

export function readEnv(env: Record<string, string | undefined> = process.env): SigningAppEnv | null {
  const origin = env.ESIGN_TOOLBOX_ORIGIN;
  const keyId = env.ESIGN_SIGNING_APP_KEY_ID ?? "";
  const rawKey = env.ESIGN_SIGNING_APP_KEY ?? "";
  const bypass = env.ESIGN_TOOLBOX_BYPASS ?? "";
  const region = parseRegion(env.ESIGN_DOCUSEAL_REGION);
  if (!region) return null;
  // Vercel bypass secrets are 32 alphanumerics; anything else is a misconfiguration (fail closed).
  if (bypass && !/^[A-Za-z0-9]{32}$/.test(bypass)) return null;
  if (!origin || !/^[A-Za-z0-9_-]{1,64}$/.test(keyId) || !/^[A-Za-z0-9_-]+$/.test(rawKey)) return null;
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.pathname !== "/" || u.search || u.hash) return null;
  const key = Buffer.from(rawKey, "base64url");
  if (key.length < 32) return null;
  return { region, toolboxOrigin: u.origin, keyId, key, toolboxBypass: bypass || null };
}
