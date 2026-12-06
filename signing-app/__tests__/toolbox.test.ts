import { describe, expect, it } from "vitest";
import { createHmac, createHash } from "node:crypto";
import { clientIpFrom, resolveForPage, toPageModel, RESOLVE_PATH } from "../lib/toolbox";
import { REQ_HEADERS, RESP_HEADERS, requestSigningString } from "../lib/protocol";
import { EU_POLICY, US_POLICY, type RegionPolicy } from "../lib/embed-policy";

const key = Buffer.alloc(32, 9);
const env = { region: "com" as const, toolboxOrigin: "https://toolbox.example.test", keyId: "k1", key, toolboxBypass: null as string | null };
const TOKEN = "T".repeat(43);
const NOW = 1_796_000_000;

const goodOk = {
  ok: true,
  branding: { orgName: "Fictitious Trading", primary: "#112233", primaryText: "#FFFFFF" },
  embed: {
    scriptSrc: "https://cdn.docuseal.com/js/form.js",
    element: "docuseal-form",
    attributes: {
      "data-src": "https://docuseal.com/s/AbCdEf123456",
      "data-custom-css": "#submit_form_button{background-color:#112233;border-color:#112233;color:#FFFFFF} .base-button{background-color:#112233;border-color:#112233;color:#FFFFFF}",
      "data-with-title": "false",
    },
    cspOrigins: { script: [], connect: [], img: [], frame: [], style: [] },
  },
  expiresAt: "2026-12-11T10:00:00.000Z",
};

/** A fake Toolbox: checks the request is correctly signed, answers with `json`, signed as told. */
function fakeToolbox(json: unknown, opts: { sign?: "ok" | "none" | "otherNonce" | "stale"; status?: number; throws?: boolean } = {}) {
  const seen: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    if (opts.throws) throw new TypeError("redirect mode is set to error");
    const h = new Headers(init.headers as Record<string, string>);
    const body = init.body as Buffer;
    const expected = createHmac("sha256", key).update(requestSigningString("POST", RESOLVE_PATH, h.get(REQ_HEADERS.timestamp)!, h.get(REQ_HEADERS.nonce)!, body)).digest("hex");
    if (expected !== h.get(REQ_HEADERS.signature)) return new Response(null, { status: 401 });
    const out = Buffer.from(JSON.stringify(json));
    const nonce = opts.sign === "otherNonce" ? "e".repeat(32) : h.get(REQ_HEADERS.nonce)!;
    const ts = String(opts.sign === "stale" ? NOW - 120 : NOW);
    const sig = createHmac("sha256", key).update(`esign-resp-v1\n${nonce}\n${ts}\n${createHash("sha256").update(out).digest("hex")}`).digest("hex");
    const headers: Record<string, string> = opts.sign === "none" ? {} : { [RESP_HEADERS.timestamp]: ts, [RESP_HEADERS.signature]: sig };
    return new Response(out, { status: opts.status ?? 200, headers });
  }) as unknown as typeof fetch;
  return { f, seen };
}

const run = (fake: ReturnType<typeof fakeToolbox>, token = TOKEN) => resolveForPage(token, "203.0.113.9", "ua", { env, fetchImpl: fake.f, nowSeconds: () => NOW });

describe("resolveForPage", () => {
  it("signs the request, posts only token/IP/UA to the one configured path with no redirects, and renders a verified embed", async () => {
    const t = fakeToolbox(goodOk);
    const m = await run(t);
    expect(m).toMatchObject({ kind: "sign", orgName: "Fictitious Trading", element: "docuseal-form" });
    // The rendered attributes are built locally, never copied.
    expect(m.kind === "sign" && Object.keys(m.attributes).sort()).toEqual(["data-custom-css", "data-src", "data-with-title"]);
    expect(t.seen[0].url).toBe("https://toolbox.example.test/api/esign/internal/resolve");
    expect(t.seen[0].init.redirect).toBe("error");
    expect(JSON.parse(String(t.seen[0].init.body))).toEqual({ token: TOKEN, clientIp: "203.0.113.9", userAgent: "ua" });
  });

  it("sends the bypass header only when configured, and only to the Toolbox origin; never the cookie variant", async () => {
    const t = fakeToolbox(goodOk);
    await resolveForPage(TOKEN, "ip", "ua", { env: { ...env, toolboxBypass: "A".repeat(32) }, fetchImpl: t.f, nowSeconds: () => NOW });
    const h = new Headers(t.seen[0].init.headers as Record<string, string>);
    expect(h.get("x-vercel-protection-bypass")).toBe("A".repeat(32));
    expect(h.has("x-vercel-set-bypass-cookie")).toBe(false);
    expect(t.seen[0].url.startsWith("https://toolbox.example.test/")).toBe(true);
    const u = fakeToolbox(goodOk);
    await run(u);
    expect(new Headers(u.seen[0].init.headers as Record<string, string>).has("x-vercel-protection-bypass")).toBe(false);
  });

  it.each([
    ["an unsigned response", { sign: "none" as const }],
    ["a response signed for another request", { sign: "otherNonce" as const }],
    ["a stale response", { sign: "stale" as const }],
  ])("refuses %s", async (_l, opts) => {
    expect(await run(fakeToolbox(goodOk, opts))).toEqual({ kind: "unavailable" });
  });

  it("Toolbox unreachable (network, timeout, redirect) or 5xx -> try again; 4xx -> unavailable", async () => {
    expect(await run(fakeToolbox(goodOk, { throws: true }))).toEqual({ kind: "retry_later" });
    expect(await run(fakeToolbox(goodOk, { status: 503 }))).toEqual({ kind: "retry_later" });
    expect(await run(fakeToolbox(goodOk, { status: 401 }))).toEqual({ kind: "unavailable" });
  });

  it("refuses an oversized response even without a Content-Length", async () => {
    const big = { ...goodOk, branding: { ...goodOk.branding, orgName: "x".repeat(70_000) } };
    expect(await run(fakeToolbox(big))).toEqual({ kind: "unavailable" });
  });

  it("never sends a token that cannot be ours, and refuses with no configuration", async () => {
    const t = fakeToolbox(goodOk);
    expect(await run(t, "short")).toEqual({ kind: "unavailable" });
    expect(await run(t, "x".repeat(42) + "/")).toEqual({ kind: "unavailable" });
    expect(t.seen).toHaveLength(0);
    expect(await resolveForPage(TOKEN, "ip", "ua", { env: null })).toEqual({ kind: "unavailable" });
  });

  it("passes the two valid-token refusals through", async () => {
    expect(await run(fakeToolbox({ ok: false, code: "quote_changed" }))).toEqual({ kind: "quote_changed" });
    expect(await run(fakeToolbox({ ok: false, code: "retry_later" }))).toEqual({ kind: "retry_later" });
    expect(await run(fakeToolbox({ ok: false, code: "anything else" }))).toEqual({ kind: "unavailable" });
  });
});

describe("toPageModel: a descriptor can never widen what the page renders", () => {
  const withEmbed = (e: object) => ({ ...goodOk, embed: { ...goodOk.embed, ...e } });
  it.each([
    ["another script", withEmbed({ scriptSrc: "https://evil.example/x.js" })],
    ["another element", withEmbed({ element: "script" })],
    ["an unknown attribute", withEmbed({ attributes: { ...goodOk.embed.attributes, onload: "alert(1)" } })],
    ["a data-src on another origin", withEmbed({ attributes: { ...goodOk.embed.attributes, "data-src": "https://evil.example/s/AbCdEf123456" } })],
    ["free-form CSS (not the fixed template for these tokens)", withEmbed({ attributes: { ...goodOk.embed.attributes, "data-custom-css": "#otp{display:none}" } })],
    ["a recipient email attribute", withEmbed({ attributes: { ...goodOk.embed.attributes, "data-email": "x@example.test" } })],
    ["a logo attribute", withEmbed({ attributes: { ...goodOk.embed.attributes, "data-logo": "https://docuseal.com/x.png" } })],
    ["a title turned on", withEmbed({ attributes: { ...goodOk.embed.attributes, "data-with-title": "true" } })],
    ["a data-src in another region", withEmbed({ attributes: { ...goodOk.embed.attributes, "data-src": "https://docuseal.eu/s/AbCdEf123456" } })],
    ["a data-src with a query", withEmbed({ attributes: { ...goodOk.embed.attributes, "data-src": "https://docuseal.com/s/AbCdEf123456?x=1" } })],
    ["a non-colour token", { ...goodOk, branding: { ...goodOk.branding, primary: "red;}" } }],
    ["an over-long org name", { ...goodOk, branding: { ...goodOk.branding, orgName: "x".repeat(121) } }],
    ["a bad expiry", { ...goodOk, expiresAt: "soon" }],
  ])("refuses %s", (_l, json) => {
    expect(toPageModel(json, US_POLICY)).toEqual({ kind: "unavailable" });
  });
});


// ---- EU compatibility (owner directive 2026-12-06): explicit region, fail closed, no US endpoint in EU mode.
// The EU policy is vendor-stated (2026-12-06); the real EU test-mode run is still to come.
const EU_TEST_POLICY: RegionPolicy = EU_POLICY;
const euOk = (over: object = {}) => ({
  ...goodOk,
  embed: {
    ...goodOk.embed,
    scriptSrc: EU_TEST_POLICY.scriptSrc,
    attributes: { ...goodOk.embed.attributes, "data-src": "https://docuseal.eu/s/AbCdEf123456", "data-host": "docuseal.eu" },
    ...over,
  },
});

describe("EU region (fail closed, no US endpoint in EU mode)", () => {
  it("renders a descriptor for the matching verified region policy, with the host attribute built locally", () => {
    const m = toPageModel(euOk(), EU_TEST_POLICY);
    expect(m).toMatchObject({ kind: "sign", scriptSrc: "https://cdn.docuseal.eu/js/form.js" });
    expect(m.kind === "sign" && m.attributes["data-host"]).toBe("docuseal.eu");
    expect(m.kind === "sign" && m.attributes["data-src"]).toBe("https://docuseal.eu/s/AbCdEf123456");
  });
  it("EU mode never accepts a US script or a US signing URL, and US mode never accepts the EU ones", () => {
    expect(toPageModel(euOk({ scriptSrc: US_POLICY.scriptSrc }), EU_TEST_POLICY)).toEqual({ kind: "unavailable" });
    expect(toPageModel(euOk({ attributes: { ...euOk().embed.attributes, "data-src": "https://docuseal.com/s/AbCdEf123456" } }), EU_TEST_POLICY)).toEqual({ kind: "unavailable" });
    expect(toPageModel(euOk(), US_POLICY)).toEqual({ kind: "unavailable" });
    expect(toPageModel(goodOk, EU_TEST_POLICY)).toEqual({ kind: "unavailable" });
  });
  it("data-host may only repeat the region's own value; a region without one refuses it", () => {
    expect(toPageModel(euOk({ attributes: { ...euOk().embed.attributes, "data-host": "docuseal.com" } }), EU_TEST_POLICY)).toEqual({ kind: "unavailable" });
    expect(toPageModel({ ...goodOk, embed: { ...goodOk.embed, attributes: { ...goodOk.embed.attributes, "data-host": "docuseal.eu" } } }, US_POLICY)).toEqual({ kind: "unavailable" });
  });
  it("US rendering is unchanged: no data-host attribute", () => {
    const m = toPageModel(goodOk, US_POLICY);
    expect(m.kind === "sign" && Object.keys(m.attributes).sort()).toEqual(["data-custom-css", "data-src", "data-with-title"]);
  });
  it("an upper-case host or an explicit default port is rendered in normalised form, never as the raw string", () => {
    for (const raw of ["https://DOCUSEAL.COM/s/AbCdEf123456", "https://docuseal.com:443/s/AbCdEf123456"]) {
      const m = toPageModel({ ...goodOk, embed: { ...goodOk.embed, attributes: { ...goodOk.embed.attributes, "data-src": raw } } }, US_POLICY);
      expect(m.kind === "sign" && m.attributes["data-src"]).toBe("https://docuseal.com/s/AbCdEf123456");
    }
  });
  it("no verified policy (null): unavailable", () => {
    expect(toPageModel(goodOk, null)).toEqual({ kind: "unavailable" });
  });
  it("an EU deployment renders the EU descriptor end to end (signed resolve, EU host attribute, no US value)", async () => {
    const t = fakeToolbox(euOk());
    const m = await resolveForPage(TOKEN, "203.0.113.9", "ua", { env: { ...env, region: "eu" }, fetchImpl: t.f, nowSeconds: () => NOW });
    expect(m).toMatchObject({ kind: "sign", scriptSrc: "https://cdn.docuseal.eu/js/form.js" });
    expect(JSON.stringify(m)).not.toMatch(/docuseal\.com/);
  });
  it("an EU deployment refuses a US descriptor", async () => {
    const m = await resolveForPage(TOKEN, "203.0.113.9", "ua", { env: { ...env, region: "eu" }, fetchImpl: fakeToolbox(goodOk).f, nowSeconds: () => NOW });
    expect(m).toEqual({ kind: "unavailable" });
  });
  it("a Toolbox pointed at the other region cannot make this app render: US app, EU descriptor", async () => {
    const m = await run(fakeToolbox(euOk()));
    expect(m).toEqual({ kind: "unavailable" });
  });
});

describe("clientIpFrom", () => {
  it("prefers x-real-ip, else the first x-forwarded-for hop", () => {
    expect(clientIpFrom(new Headers({ "x-real-ip": "198.51.100.1", "x-forwarded-for": "1.1.1.1" }))).toBe("198.51.100.1");
    expect(clientIpFrom(new Headers({ "x-forwarded-for": "203.0.113.5, 10.0.0.1" }))).toBe("203.0.113.5");
    expect(clientIpFrom(new Headers())).toBe("unknown");
  });
});
