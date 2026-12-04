import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { MAX_BODY_BYTES, readConfig, relay, UPSTREAM_PATH } from "../lib/relay";
import { deployTargetViolation, relayViolations } from "../scripts/check-isolation.mjs";

const BYPASS = "B".repeat(32);
const config = { toolboxOrigin: "https://toolbox.example.test", bypass: BYPASS };
const NOW = 1_796_000_000;
const SIG = `${NOW}.${"a".repeat(64)}`;
const body = JSON.stringify({ event_type: "form.completed", timestamp: "t", data: { id: 1 } });

function upstream(status = 200, throws = false) {
  const seen: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    if (throws) throw new TypeError("network");
    return new Response("upstream body must not be relayed", { status });
  }) as unknown as typeof fetch;
  return { f, seen };
}
const post = (b: string, headers: Record<string, string> = { "x-docuseal-signature": SIG }) => new Request("https://relay.test/api/docuseal", { method: "POST", body: b, headers: { "content-type": "application/json", ...headers } });

describe("webhook relay", () => {
  it("forwards the exact bytes and the signature to the one Toolbox path, with the bypass, nothing else", async () => {
    const u = upstream(200);
    const res = await relay(post(body, { "x-docuseal-signature": SIG, cookie: "a=b", origin: "https://evil.test", authorization: "Bearer x" }), config, u.f, NOW);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
    expect(u.seen[0].url).toBe(`https://toolbox.example.test${UPSTREAM_PATH}`);
    expect(u.seen[0].init.redirect).toBe("error");
    expect(Buffer.from(u.seen[0].init.body as Uint8Array).toString()).toBe(body);
    expect(u.seen[0].init.headers).toEqual({ "content-type": "application/json", "x-docuseal-signature": SIG, "x-vercel-protection-bypass": BYPASS });
  });

  it.each([401, 404, 503])("passes Toolbox's status %s through, without its body", async (s) => {
    const res = await relay(post(body), config, upstream(s).f, NOW);
    expect(res.status).toBe(s);
    expect(await res.text()).toBe("");
  });

  it("a protection redirect (bypass not honoured) is reported as a failure, and network errors are 502 (DocuSeal retries)", async () => {
    expect((await relay(post(body), config, upstream(307).f, NOW)).status).toBe(502);
    expect((await relay(post(body), config, upstream(200, true).f, NOW)).status).toBe(502);
  });

  it.each([
    ["no signature", {}],
    ["a malformed signature", { "x-docuseal-signature": "nope" }],
  ])("%s is refused locally (never forwarded)", async (_l, h) => {
    const u = upstream();
    expect((await relay(post(body, h as Record<string, string>), config, u.f, NOW)).status).toBe(401);
    expect(u.seen).toHaveLength(0);
  });

  it("a signature timestamp outside +-300 s is refused locally (stale replays and junk never reach Toolbox)", async () => {
    const u = upstream();
    for (const ts of [NOW - 301, NOW + 301]) expect((await relay(post(body, { "x-docuseal-signature": `${ts}.${"a".repeat(64)}` }), config, u.f, NOW)).status).toBe(401);
    expect(u.seen).toHaveLength(0);
  });

  it("only POST; bodies over 1 MB are refused before forwarding; no configuration = 404", async () => {
    const u = upstream();
    expect((await relay(new Request("https://relay.test/api/docuseal"), config, u.f, NOW)).status).toBe(405);
    expect((await relay(post("x".repeat(MAX_BODY_BYTES + 1)), config, u.f, NOW)).status).toBe(413);
    expect((await relay(post(body), null, u.f, NOW)).status).toBe(404);
    expect(u.seen).toHaveLength(0);
  });

  it("configuration fails closed", () => {
    expect(readConfig({ RELAY_TOOLBOX_ORIGIN: "https://t.example.test", RELAY_TOOLBOX_BYPASS: BYPASS })).toEqual({ toolboxOrigin: "https://t.example.test", bypass: BYPASS });
    for (const env of [
      { RELAY_TOOLBOX_ORIGIN: "http://t.example.test", RELAY_TOOLBOX_BYPASS: BYPASS },
      { RELAY_TOOLBOX_ORIGIN: "https://t.example.test/x", RELAY_TOOLBOX_BYPASS: BYPASS },
      { RELAY_TOOLBOX_ORIGIN: "https://t.example.test", RELAY_TOOLBOX_BYPASS: "short" },
      {},
    ]) expect(readConfig(env)).toBeNull();
  });

  it("the bypass never appears in a response", async () => {
    for (const s of [200, 401, 503]) {
      const res = await relay(post(body), config, upstream(s).f, NOW);
      expect(JSON.stringify([...res.headers]) + (await res.text())).not.toContain(BYPASS);
    }
  });
});

describe("relay isolation (build gate)", () => {
  const root = resolve(__dirname, "..");
  it("the real relay passes", () => {
    expect(relayViolations(root)).toEqual([]);
  });
  it.each([
    ["another env var", "export const k = process.env.SUPABASE_SERVICE_ROLE_KEY;"],
    ["a package import", 'import x from "@supabase/supabase-js";'],
    ["an import outside the relay", 'import x from "../../src/esign/provider";'],
    ["destructured env", "const { CRON_SECRET } = process.env;"],
    ["the whole environment", "export const all = JSON.stringify(process.env);"],
    ["bracket access", 'export const k = process.env["VERCEL_OIDC_TOKEN"];'],
  ])("detects %s", (_l, src) => {
    const dir = mkdtempSync(join(tmpdir(), "relay-iso-"));
    for (const [p, s] of [["api/a.ts", src], ["lib/b.ts", "export const b = 1;"]]) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), s);
    }
    expect(relayViolations(dir).length).toBeGreaterThan(0);
  });
});

describe("deployment-target guard (owner directive 2026-12-04)", () => {
  it("allows local and CI builds and Vercel Preview builds", () => {
    expect(deployTargetViolation({})).toBeNull();
    expect(deployTargetViolation({ VERCEL_ENV: "production" })).toBeNull();
    expect(deployTargetViolation({ VERCEL: "1", VERCEL_ENV: "preview" })).toBeNull();
  });
  it.each([["production"], ["staging"], [""], [undefined]])("refuses a Vercel build for VERCEL_ENV=%s", (target) => {
    expect(deployTargetViolation({ VERCEL: "1", VERCEL_ENV: target })).toMatch(/Preview only/);
  });
});
