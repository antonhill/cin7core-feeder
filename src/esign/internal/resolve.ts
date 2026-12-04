import "server-only";
// The single internal operation the signing app may call (design record §5.2, SA-4). Pure and
// injected. The caller supplies only the token as received, the client IP and user agent; every
// id is derived from the token here. Refusals are uniform: one code for unknown, malformed,
// expired, terminal, disabled and rate-limited tokens. `quote_changed` and `retry_later` are
// returned only for a valid token, which the holder already possesses (256-bit).
import type { BrandingTokens, EmbedDescriptor, EnvelopeRef, SigningProvider } from "@/esign/provider";
import type { EsignConfig } from "@/esign/send/config";
import { staticSandboxRefusals } from "@/esign/send/guards";
import { hashSigningToken } from "@/esign/send/tokens";
import type { QuoteValidationReport } from "@/esign/quote/validate";
import type { QuoteSnapshot } from "@/esign/quote/normalize";

export type ResolveInput = { token: string; clientIp: string; userAgent: string };

export type ResolveResult =
  | { ok: true; branding: { orgName: string; primary: string; primaryText: string }; embed: EmbedDescriptor; expiresAt: string }
  | { ok: false; code: "unavailable" | "quote_changed" | "retry_later" };

export const UNAVAILABLE: ResolveResult = { ok: false, code: "unavailable" };
const RETRY: ResolveResult = { ok: false, code: "retry_later" };
const CHANGED: ResolveResult = { ok: false, code: "quote_changed" };

/** Limits per window (§5.2 step 2, T9). Hashes only: no raw token or IP is stored. */
export const LIMITS = {
  token: { windowSeconds: 600, max: 30 },
  ip: { windowSeconds: 600, max: 60 },
  key: { windowSeconds: 60, max: 600 },
  /** At most one Cin7 re-check per token per window (reloads and link scanners, T9). */
  cin7Cooldown: { windowSeconds: 60 },
} as const;

export const DEFAULT_BRANDING: BrandingTokens = { primary: "#1F2937", primaryText: "#FFFFFF" };
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const COLOUR = /^#[0-9A-Fa-f]{6}$/;

export interface TokenRow {
  orgId: string;
  requestId: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface ResolvableRequest {
  state: string;
  instanceId: string;
  saleId: string;
  recipientEmail: string;
  commercialSha256: string;
  provider: string;
  envelopeId: string | null;
  signerId: string | null;
  expiresAt: Date;
}

export interface ResolveRepo {
  /** esign_rate_limit_hit: true while within the limit. */
  rateLimitHit(scope: "token" | "ip" | "key", subjectHash: string, windowSeconds: number, max: number): Promise<boolean>;
  /** True when a marker row for this subject exists in a window that has not ended. Read-only. */
  hasLiveMarker(subjectHash: string): Promise<boolean>;
  findToken(tokenSha256: string): Promise<TokenRow | null>;
  loadRequest(orgId: string, requestId: string): Promise<ResolvableRequest | null>;
  orgDisplay(orgId: string): Promise<{ enabled: boolean; orgName: string; primary: string | null; primaryText: string | null } | null>;
  /** Compare-and-set from `from` to superseded. */
  supersede(requestId: string, from: string): Promise<boolean>;
}

export interface ResolveDeps {
  config: EsignConfig;
  repo: ResolveRepo;
  provider: SigningProvider;
  cin7GetSale(orgId: string, instanceId: string, saleId: string): Promise<unknown>;
  validate(raw: unknown): QuoteValidationReport;
  commercialHash(snapshot: QuoteSnapshot): string;
  now(): Date;
}

/** Domain-separated subject hashes, so the counters of one scope can never collide with another. */
export const subjectHash = (kind: string, value: string): string => hashSigningToken(`esign-rl-v1:${kind}:${value}`);

/**
 * Resolves one signing token. `keyId` is the verified SA-2 key id (rate-limited per key).
 * Never throws for an expected condition; an unexpected repo error propagates (the route maps it
 * to the uniform refusal).
 */
export async function resolveSigningToken(deps: ResolveDeps, input: ResolveInput, keyId: string): Promise<ResolveResult> {
  const { repo } = deps;
  if (!deps.config.enabled) return UNAVAILABLE;

  // Rate limits first: per key and per client IP, before anything about the token is looked up.
  if (!(await repo.rateLimitHit("key", subjectHash("key", keyId), LIMITS.key.windowSeconds, LIMITS.key.max))) return UNAVAILABLE;
  if (!(await repo.rateLimitHit("ip", subjectHash("ip", input.clientIp), LIMITS.ip.windowSeconds, LIMITS.ip.max))) return UNAVAILABLE;
  if (!TOKEN_SHAPE.test(input.token)) return UNAVAILABLE;
  const tokenSha = hashSigningToken(input.token);
  if (!(await repo.rateLimitHit("token", subjectHash("token", tokenSha), LIMITS.token.windowSeconds, LIMITS.token.max))) return UNAVAILABLE;

  const now = deps.now();
  const tok = await repo.findToken(tokenSha);
  if (!tok || tok.revokedAt || tok.expiresAt <= now) return UNAVAILABLE;
  const req = await repo.loadRequest(tok.orgId, tok.requestId);
  if (!req || (req.state !== "sent" && req.state !== "viewed") || req.expiresAt <= now) return UNAVAILABLE;
  if (!req.envelopeId || !req.signerId || req.provider !== deps.provider.id) return UNAVAILABLE;
  const org = await repo.orgDisplay(tok.orgId);
  if (!org || !org.enabled) return UNAVAILABLE;
  // The same kill switches as sending (§10): disabled, production, non-Demo instance, recipient
  // no longer allow-listed, attestation or signing origin withdrawn.
  if (staticSandboxRefusals(deps.config, req.instanceId, req.recipientEmail).length) return UNAVAILABLE;

  // Cin7 re-check, at most once per token per cooldown window. Within the window a page is served
  // only if this window's re-check succeeded; otherwise (failed, or still running) "try again".
  const ref: EnvelopeRef = { provider: req.provider as EnvelopeRef["provider"], envelopeId: req.envelopeId, signerId: req.signerId };
  const okMarker = subjectHash("cin7-ok", tokenSha);
  const firstInWindow = await repo.rateLimitHit("token", subjectHash("cin7-check", tokenSha), LIMITS.cin7Cooldown.windowSeconds, 1);
  if (firstInWindow) {
    let raw: unknown;
    try {
      raw = await deps.cin7GetSale(tok.orgId, req.instanceId, req.saleId);
    } catch {
      return RETRY; // a Cin7 failure is never "changed" (§5.2 step 3)
    }
    const report = deps.validate(raw);
    const unchanged = report.verdict === "PASS" && !!report.snapshot && report.snapshot.saleId === req.saleId && deps.commercialHash(report.snapshot) === req.commercialSha256;
    if (!unchanged) {
      if (await repo.supersede(tok.requestId, req.state)) {
        try {
          await deps.provider.archiveEnvelope(ref);
        } catch {
          // Unreachable without a token for a terminal request; the PR7 sweep retries the archive.
        }
      }
      return CHANGED;
    }
    await repo.rateLimitHit("token", okMarker, LIMITS.cin7Cooldown.windowSeconds, 1_000_000);
  } else if (!(await repo.hasLiveMarker(okMarker))) {
    return RETRY;
  }

  const branding: BrandingTokens = {
    primary: org.primary && COLOUR.test(org.primary) ? org.primary : DEFAULT_BRANDING.primary,
    primaryText: org.primaryText && COLOUR.test(org.primaryText) ? org.primaryText : DEFAULT_BRANDING.primaryText,
  };
  let embed: EmbedDescriptor;
  try {
    embed = await deps.provider.getEmbed(ref, branding);
  } catch {
    return RETRY;
  }
  const expiresAt = new Date(Math.min(tok.expiresAt.getTime(), req.expiresAt.getTime())).toISOString();
  return { ok: true, branding: { orgName: org.orgName.slice(0, 120), primary: branding.primary, primaryText: branding.primaryText }, embed, expiresAt };
}
