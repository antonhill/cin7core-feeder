import { describe, expect, it } from "vitest";
import { REQUIRED_CAPABILITIES, type SigningProvider } from "@/esign/provider";
import { readEsignConfig } from "@/esign/send/config";
import { hashSigningToken } from "@/esign/send/tokens";
import { ipSubject, LIMITS, resolveSigningToken, subjectHash, type ResolveDeps, type ResolvableRequest, type TokenRow } from "@/esign/internal/resolve";
import type { QuoteSnapshot } from "@/esign/quote/normalize";

const ORG = "11111111-1111-4111-8111-111111111111";
const INST = "22222222-2222-4222-8222-222222222222";
const SALE = "33333333-3333-4333-8333-333333333333";
const REQ = "44444444-4444-4444-8444-444444444444";
const TOKEN = "Z".repeat(43);
const NOW = new Date("2026-12-05T10:00:00Z");
const ENV = {
  ESIGN_PROVIDER_MODE: "test",
  ESIGN_ENABLED: "true",
  VERCEL_ENV: "preview",
  ESIGN_SANDBOX_CIN7_INSTANCE_ID: INST,
  ESIGN_RECIPIENT_ALLOWLIST: "testing@sparkconsulting.co.za",
  ESIGN_SANDBOX_ATTESTATION: "owner-attestation-2026-12-04",
  ESIGN_SIGNING_APP_ORIGIN: "https://sign.example.test",
};
const input = { token: TOKEN, clientIp: "203.0.113.9", userAgent: "ua" };

type Over = {
  env?: Record<string, string | undefined>;
  token?: Partial<TokenRow> | null;
  request?: Partial<ResolvableRequest> | null;
  org?: { enabled: boolean; orgName: string; primary: string | null; primaryText: string | null } | null;
  limited?: "key" | "ip" | "token";
  cooldownUsed?: boolean;
  okMarker?: boolean;
  supersededMeanwhile?: boolean;
  cin7Throws?: boolean;
  verdict?: "PASS" | "BLOCKED";
  hash?: string;
  casWins?: boolean;
  embedThrows?: boolean;
};

function harness(o: Over = {}) {
  const log: string[] = [];
  const tokenSha = hashSigningToken(TOKEN);
  const win = String(Math.floor(NOW.getTime() / 1000 / LIMITS.cin7Cooldown.windowSeconds));
  let loads = 0;
  const deps: ResolveDeps = {
    config: readEsignConfig({ ...ENV, ...o.env }),
    now: () => NOW,
    repo: {
      rateLimitHit: async (scope, subject, _w, max) => {
        if (subject === subjectHash("cin7-check", `${tokenSha}:${win}`)) return log.push("cooldown"), !o.cooldownUsed;
        if (subject === subjectHash("cin7-ok", `${tokenSha}:${win}`)) return log.push("mark-ok"), true;
        log.push(`rl:${scope}:${max}`);
        return o.limited !== scope;
      },
      hasMarker: async (subject) => (log.push("read-ok"), subject === subjectHash("cin7-ok", `${tokenSha}:${win}`) && (o.okMarker ?? false)),
      findToken: async (sha) => (log.push("token"), sha !== tokenSha || o.token === null ? null : { orgId: ORG, requestId: REQ, expiresAt: new Date("2026-12-10T00:00:00Z"), revokedAt: null, ...o.token }),
      loadRequest: async (org, id) =>
        org !== ORG || id !== REQ || o.request === null
          ? null
          : { state: ++loads > 1 && o.supersededMeanwhile ? "superseded" : "sent", instanceId: INST, saleId: SALE, recipientEmail: "testing@sparkconsulting.co.za", commercialSha256: "c".repeat(64), provider: "docuseal", providerMode: "test" as const, recipientSource: "cin7_contact" as const, envelopeId: "123", signerId: "456", expiresAt: new Date("2026-12-09T00:00:00Z"), ...o.request },
      orgDisplay: async () => (o.org === undefined ? { enabled: true, orgName: "Fictitious Trading (Pty) Ltd", primary: "#0A7D4F", primaryText: null } : o.org),
      supersede: async (id, from) => (log.push(`supersede:${from}`), o.casWins ?? true),
    },
    provider: {
      id: "docuseal",
      capabilities: Object.fromEntries(REQUIRED_CAPABILITIES.map((k) => [k, true])),
      getEmbed: async (_ref: unknown, branding: { primary: string }) => {
        log.push(`embed:${branding.primary}`);
        if (o.embedThrows) throw new Error("provider");
        return { scriptSrc: "https://cdn.docuseal.com/js/form.js", element: "docuseal-form", attributes: { "data-src": "https://docuseal.com/s/abcdefgh" }, cspOrigins: { script: [], connect: [], img: [], frame: [], style: [] } };
      },
      archiveEnvelope: async (ref: { envelopeId: string }) => void log.push(`archive:${ref.envelopeId}`),
    } as unknown as SigningProvider,
    cin7GetSale: async (org, inst, sale) => {
      log.push(`cin7:${org === ORG}:${inst === INST}:${sale === SALE}`);
      if (o.cin7Throws) throw new Error("429");
      return {};
    },
    validate: () => ({ verdict: o.verdict ?? "PASS", checks: [], snapshot: { saleId: SALE } as QuoteSnapshot }),
    commercialHash: () => o.hash ?? "c".repeat(64),
  };
  return { deps, log };
}

describe("resolveSigningToken", () => {
  it("valid token: rate limits (key, ip, token), one Cin7 re-check, then a branded embed", async () => {
    const h = harness();
    const r = await resolveSigningToken(h.deps, input, "k1");
    expect(r).toEqual({
      ok: true,
      branding: { orgName: "Fictitious Trading (Pty) Ltd", primary: "#0A7D4F", primaryText: "#FFFFFF" },
      embed: expect.objectContaining({ element: "docuseal-form" }),
      expiresAt: "2026-12-09T00:00:00.000Z",
    });
    expect(h.log).toEqual([
      `rl:ip:${LIMITS.ip.max}`,
      `rl:key:${LIMITS.key.max}`,
      `rl:token:${LIMITS.token.max}`,
      "token",
      "cooldown",
      "cin7:true:true:true",
      "mark-ok",
      "embed:#0A7D4F",
    ]);
  });

  it.each<[string, Over]>([
    ["e-sign disabled", { env: { ESIGN_ENABLED: undefined } }],
    ["rate-limited per key", { limited: "key" }],
    ["rate-limited per IP", { limited: "ip" }],
    ["rate-limited per token", { limited: "token" }],
    ["unknown token", { token: null }],
    ["revoked token", { token: { revokedAt: new Date("2026-12-01") } }],
    ["expired token", { token: { expiresAt: new Date("2026-12-05T09:59:59Z") } }],
    ["request gone", { request: null }],
    ["terminal request", { request: { state: "accepted" } }],
    ["unconfirmed request (no adopted envelope)", { request: { state: "create_unconfirmed" } }],
    ["request expired", { request: { expiresAt: new Date("2026-12-04") } }],
    ["no envelope recorded", { request: { envelopeId: null } }],
    ["another provider", { request: { provider: "other" } }],
    ["org opted out", { org: { enabled: false, orgName: "x", primary: null, primaryText: null } }],
    ["recipient no longer allow-listed", { env: { ESIGN_RECIPIENT_ALLOWLIST: "someone@else.test" } }],
    ["production deployment", { env: { VERCEL_ENV: "production" } }],
    ["not the sandbox instance any more", { env: { ESIGN_SANDBOX_CIN7_INSTANCE_ID: "99999999-9999-4999-8999-999999999999" } }],
  ])("uniform refusal: %s (no Cin7 call, no embed)", async (_l, over) => {
    const h = harness(over);
    expect(await resolveSigningToken(h.deps, input, "k1")).toEqual({ ok: false, code: "unavailable" });
    expect(h.log.some((l) => l.startsWith("cin7") || l.startsWith("embed"))).toBe(false);
  });

  it("a malformed token is refused before any lookup", async () => {
    const h = harness();
    expect(await resolveSigningToken(h.deps, { ...input, token: "short" }, "k1")).toEqual({ ok: false, code: "unavailable" });
    expect(h.log).not.toContain("token");
  });

  it("a Cin7 failure is 'try again', never superseded", async () => {
    const h = harness({ cin7Throws: true });
    expect(await resolveSigningToken(h.deps, input, "k1")).toEqual({ ok: false, code: "retry_later" });
    expect(h.log.some((l) => l.startsWith("supersede"))).toBe(false);
  });

  it.each<[string, Over]>([
    ["the commercial hash changed", { hash: "d".repeat(64) }],
    ["the quote no longer passes the contract or status policy", { verdict: "BLOCKED" }],
  ])("%s -> superseded (compare-and-set from the current state) + envelope archived", async (_l, over) => {
    const h = harness({ ...over, request: { state: "viewed" } });
    expect(await resolveSigningToken(h.deps, input, "k1")).toEqual({ ok: false, code: "quote_changed" });
    expect(h.log).toContain("supersede:viewed");
    expect(h.log).toContain("archive:123");
    expect(h.log.some((l) => l.startsWith("embed"))).toBe(false);
  });

  it("a lost supersede race archives nothing", async () => {
    const h = harness({ hash: "d".repeat(64), casWins: false });
    expect(await resolveSigningToken(h.deps, input, "k1")).toEqual({ ok: false, code: "quote_changed" });
    expect(h.log.some((l) => l.startsWith("archive"))).toBe(false);
  });

  it("cooldown: within the window, no Cin7 call; served only if this window's re-check succeeded", async () => {
    const ok = harness({ cooldownUsed: true, okMarker: true });
    expect(await resolveSigningToken(ok.deps, input, "k1")).toMatchObject({ ok: true });
    expect(ok.log.some((l) => l.startsWith("cin7"))).toBe(false);
    const pending = harness({ cooldownUsed: true, okMarker: false });
    expect(await resolveSigningToken(pending.deps, input, "k1")).toEqual({ ok: false, code: "retry_later" });
    expect(pending.log.some((l) => l.startsWith("cin7") || l.startsWith("embed"))).toBe(false);
  });

  it("a provider embed failure is 'try again'; invalid colour tokens fall back to the defaults", async () => {
    expect(await resolveSigningToken(harness({ embedThrows: true }).deps, input, "k1")).toEqual({ ok: false, code: "retry_later" });
    const h = harness({ org: { enabled: true, orgName: "Org", primary: "red;}body{", primaryText: "#000000" } });
    expect(await resolveSigningToken(h.deps, input, "k1")).toMatchObject({ ok: true, branding: { primary: "#1F2937", primaryText: "#000000" } });
  });

  it("a request superseded by a concurrent call between the check and the embed is refused", async () => {
    expect(await resolveSigningToken(harness({ supersededMeanwhile: true }).deps, input, "k1")).toEqual({ ok: false, code: "unavailable" });
  });

  it("an IP over its limit never spends the key's shared budget", async () => {
    const h = harness({ limited: "ip" });
    await resolveSigningToken(h.deps, input, "k1");
    expect(h.log).toEqual([`rl:ip:${LIMITS.ip.max}`]);
  });

  it("IPv6 is limited per /64; IPv4 per address", () => {
    expect(ipSubject("2001:db8:1:2:aaaa::1")).toBe("2001:0db8:0001:0002::/64");
    expect(ipSubject("2001:db8:1:2:ffff:ffff:ffff:ffff")).toBe(ipSubject("2001:db8:1:2::9"));
    expect(ipSubject("2001:db8:1:3::1")).not.toBe(ipSubject("2001:db8:1:2::1"));
    expect(ipSubject("::1")).toBe("0000:0000:0000:0000::/64");
    expect(ipSubject("203.0.113.9")).toBe("203.0.113.9");
    expect(ipSubject("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(ipSubject("::ffff:203.0.113.10")).not.toBe(ipSubject("::ffff:203.0.113.9"));
    expect(ipSubject("unknown")).toBe("unknown");
  });

  it("the result never carries ids, hashes, prices or the recipient", async () => {
    const r = JSON.stringify(await resolveSigningToken(harness().deps, input, "k1"));
    for (const s of [ORG, INST, SALE, REQ, "c".repeat(64), "testing@sparkconsulting.co.za", TOKEN]) expect(r).not.toContain(s);
  });
});

describe("PR9: a request is served only under the profile it was sent with", () => {
  const PROD = { ESIGN_PROFILE: "production", ESIGN_PROVIDER_MODE: "live", VERCEL_ENV: "production", ESIGN_SANDBOX_CIN7_INSTANCE_ID: undefined, ESIGN_RECIPIENT_ALLOWLIST: undefined, ESIGN_SANDBOX_ATTESTATION: undefined };
  it("a sandbox (test-mode) request is unavailable under the production profile", async () => {
    expect(await resolveSigningToken(harness({ env: PROD }).deps, input, "k1")).toEqual({ ok: false, code: "unavailable" });
  });
  it("a live request is served under the production profile", async () => {
    expect((await resolveSigningToken(harness({ env: PROD, request: { providerMode: "live" } }).deps, input, "k1")).ok).toBe(true);
  });
  it("a live request is unavailable under the sandbox profile", async () => {
    expect(await resolveSigningToken(harness({ request: { providerMode: "live" } }).deps, input, "k1")).toEqual({ ok: false, code: "unavailable" });
  });
  it("production with ESIGN_PROVIDER_MODE=test serves nothing, not even a matching test-mode request", async () => {
    expect(await resolveSigningToken(harness({ env: { ...PROD, ESIGN_PROVIDER_MODE: "test" } }).deps, input, "k1")).toEqual({ ok: false, code: "unavailable" });
  });
  it("review S1: a manual-recipient link is withdrawn with ESIGN_ALLOW_MANUAL_RECIPIENTS", async () => {
    expect(await resolveSigningToken(harness({ env: PROD, request: { providerMode: "live", recipientSource: "manual" } }).deps, input, "k1")).toEqual({ ok: false, code: "unavailable" });
    expect((await resolveSigningToken(harness({ env: { ...PROD, ESIGN_ALLOW_MANUAL_RECIPIENTS: "true" }, request: { providerMode: "live", recipientSource: "manual" } }).deps, input, "k1")).ok).toBe(true);
  });
  it("an invalid profile makes every link unavailable", async () => {
    expect(await resolveSigningToken(harness({ env: { ESIGN_PROFILE: "prod" } }).deps, input, "k1")).toEqual({ ok: false, code: "unavailable" });
  });
});
