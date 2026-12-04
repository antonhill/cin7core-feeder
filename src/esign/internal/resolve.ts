import "server-only";
// The single internal operation the signing app may call (design record §5.2, SA-4). Pure and
// injected. The caller supplies only the token as received, the client IP and user agent; every
// id is derived from the token here. Refusals are uniform: one code for unknown, malformed,
// expired, terminal, disabled and rate-limited tokens. `quote_changed` and `retry_later` are
// returned only for a valid token, which the holder already possesses (256-bit).
import type { BrandingTokens, EmbedDescriptor, EnvelopeRef, SigningProvider } from "@/esign/provider";
import type { EsignConfig } from "@/esign/send/config";
import { configuredModeRefusals, sendGuardRefusals } from "@/esign/send/guards";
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
  // Counted only for requests that already passed the per-IP limit, so one host cannot spend it.
  // Defence in depth only: the signing app's own Vercel firewall rate rule is the first line.
  key: { windowSeconds: 60, max: 3000 },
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
  /** The request's own provider mode (stored at send); must match the configured profile (PR9). */
  providerMode: "test" | "live";
  /** Stored recipient source (PR9: a withdrawn manual-recipient approval also withdraws the link). */
  recipientSource: "cin7_contact" | "manual";
  envelopeId: string | null;
  signerId: string | null;
  expiresAt: Date;
}

export interface ResolveRepo {
  /** esign_rate_limit_hit: true while within the limit. */
  rateLimitHit(scope: "token" | "ip" | "key", subjectHash: string, windowSeconds: number, max: number): Promise<boolean>;
  /** True when a marker row for this subject exists. Read-only. */
  hasMarker(subjectHash: string): Promise<boolean>;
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
 * IPv6 addresses are limited per /64 (one host usually holds a whole /64); IPv4, and IPv4-mapped
 * IPv6, per address. Pure string handling (no network module in src/esign, boundary rule).
 * Anything unparseable is used as-is.
 */
export function ipSubject(ip: string): string {
  const t = ip.trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(t);
  if (mapped) return mapped[1];
  if (!t.includes(":") || !/^[0-9a-f:]+$/.test(t) || (t.match(/::/g) ?? []).length > 1) return t;
  const [head, tail = ""] = t.split("::");
  const h = head ? head.split(":") : [];
  const tl = tail ? tail.split(":") : [];
  const groups = t.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - tl.length)).fill("0"), ...tl] : h;
  if (groups.length !== 8 || groups.some((g) => g.length === 0 || g.length > 4)) return t;
  return `${groups.slice(0, 4).map((x) => x.padStart(4, "0")).join(":")}::/64`;
}

/**
 * Resolves one signing token. `keyId` is the verified SA-2 key id (rate-limited per key).
 * Never throws for an expected condition; an unexpected repo error propagates (the route maps it
 * to the uniform refusal).
 */
export async function resolveSigningToken(deps: ResolveDeps, input: ResolveInput, keyId: string): Promise<ResolveResult> {
  const { repo } = deps;
  if (!deps.config.enabled) return UNAVAILABLE;

  // Rate limits first, per client IP (/64 for IPv6) and only then per key, so a host over its own
  // limit cannot also exhaust the key's shared budget. Both run before anything about the token.
  if (!(await repo.rateLimitHit("ip", subjectHash("ip", ipSubject(input.clientIp)), LIMITS.ip.windowSeconds, LIMITS.ip.max))) return UNAVAILABLE;
  if (!(await repo.rateLimitHit("key", subjectHash("key", keyId), LIMITS.key.windowSeconds, LIMITS.key.max))) return UNAVAILABLE;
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
  if (sendGuardRefusals(deps.config, req.instanceId, req.recipientEmail, req.recipientSource).length) return UNAVAILABLE;
  // PR9: a request is only ever served under the profile it was sent with (a test-mode request is
  // never signable under the production profile, nor a live one under the sandbox).
  if (req.providerMode !== deps.config.providerMode) return UNAVAILABLE;
  // ...and the configured provider mode must suit the profile (production: live only).
  if (configuredModeRefusals(deps.config).length) return UNAVAILABLE;

  // Cin7 re-check, at most once per token per cooldown window. The window is fixed when the request
  // starts (this server's clock) and is part of both subjects, so a check is only ever credited to
  // its own window. Within a window a page is served only if THAT window's check succeeded;
  // otherwise (it failed, or is still running) "try again".
  const ref: EnvelopeRef = { provider: req.provider as EnvelopeRef["provider"], envelopeId: req.envelopeId, signerId: req.signerId };
  const W = LIMITS.cin7Cooldown.windowSeconds;
  const window = String(Math.floor(now.getTime() / 1000 / W));
  const okMarker = subjectHash("cin7-ok", `${tokenSha}:${window}`);
  // Rows live two windows so a marker written late in its window is still readable in it.
  const firstInWindow = await repo.rateLimitHit("token", subjectHash("cin7-check", `${tokenSha}:${window}`), 2 * W, 1);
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
    await repo.rateLimitHit("token", okMarker, 2 * W, 1_000_000);
  } else if (!(await repo.hasMarker(okMarker))) {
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
  // Close the time-of-check gap: a concurrent request may have superseded it meanwhile.
  const still = await repo.loadRequest(tok.orgId, tok.requestId);
  if (!still || (still.state !== "sent" && still.state !== "viewed")) return UNAVAILABLE;
  const expiresAt = new Date(Math.min(tok.expiresAt.getTime(), req.expiresAt.getTime())).toISOString();
  return { ok: true, branding: { orgName: org.orgName.slice(0, 120), primary: branding.primary, primaryText: branding.primaryText }, embed, expiresAt };
}
