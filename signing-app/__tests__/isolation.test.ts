import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { deployTargetViolation, isolationViolations } from "../scripts/check-isolation.mjs";
import { buildCsp, US_POLICY } from "../lib/embed-policy";
import { securityHeaders } from "../proxy";

// SA-1 / SA-6: the signing app is a separate app root with no Toolbox code, no Supabase, no
// cookies and only its five named environment variables (four required including the explicit DocuSeal region; the O12 bypass optional). The same check runs as the app's `prebuild`,
// so its own build fails on a violation.
const ROOT = resolve(__dirname, "..");

function fakeApp(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "sa-iso-"));
  const base: Record<string, string> = {
    "lib/env.ts": "export const read = (env = process.env) => env.ESIGN_TOOLBOX_ORIGIN;",
    "next.config.ts": "export default {};",
    ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`lib/f${i}.ts`, "export const x = 1;"])),
    ...files,
  };
  for (const [rel, src] of Object.entries(base)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), src);
  }
  return root;
}

describe("signing app isolation (SA-1)", () => {
  it("the real app passes", () => {
    expect(isolationViolations(ROOT)).toEqual([]);
  });

  it("is built from its own root, and the check gates its build", () => {
    expect(readFileSync(join(ROOT, "next.config.ts"), "utf8")).toMatch(/turbopack:\s*\{\s*root:\s*__dirname\s*\}/);
    expect(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts.prebuild).toBe("node scripts/check-isolation.mjs");
  });

  it.each([
    ["a fourth variable read in env.ts", { "lib/env.ts": "export const r = (env = process.env) => env.SUPABASE_SERVICE_ROLE_KEY;" }],
    ["process.env outside env.ts", { "lib/a.ts": "export const k = process.env.ESIGN_SIGNING_APP_KEY;" }],
    ["destructuring process.env", { "lib/a.ts": "const { CRON_SECRET } = process.env; export { CRON_SECRET };" }],
    ["process['env']", { "lib/a.ts": "export const e = process['env'];" }],
    ["a Toolbox import by relative path", { "lib/a.ts": 'import { x } from "../../src/esign/send/flow";' }],
    ["an alias import", { "lib/a.ts": 'import { x } from "@/esign/send/flow";' }],
    ["a require of another package", { "lib/a.ts": 'const s = require("@supabase/supabase-js");' }],
    ["a non-literal dynamic import", { "lib/a.ts": "const m = await import(name);" }],
    ["cookies", { "app/a.tsx": 'import { cookies } from "next/headers"; export const c = () => cookies();' }],
    ["a .jsx file reading the environment", { "lib/x.jsx": "export const k = process.env.SUPABASE_SERVICE_ROLE_KEY;" }],
    ["a nested __tests__ folder imported by app code", { "lib/__tests__/x.ts": "export const k = process.env.CRON_SECRET;" }],
    ["indirect process access", { "lib/a.ts": "const p = process; export const k = p.env.X;" }],
    ["a non-literal require next to a literal one", { "lib/a.ts": 'const n = require("next"); const m = require(`${x}`);' }],
    ["a server action", { "app/a.ts": '"use server";\nexport async function f() {}' }],
  ])("detects %s", (_l, files) => {
    expect(isolationViolations(fakeApp(files)).length).toBeGreaterThan(0);
  });
});

describe("signing-origin headers (SA-1)", () => {
  const h = securityHeaders("bm9uY2U=", US_POLICY);
  it("strict CSP: default none, nonce + strict-dynamic scripts (no unsafe-inline), no framing", () => {
    const csp = h["Content-Security-Policy"];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toMatch(/script-src 'self' 'nonce-bm9uY2U=' 'strict-dynamic' https:\/\/cdn\.docuseal\.com;/);
    expect(csp.split(";").find((d) => d.trim().startsWith("script-src"))).not.toContain("unsafe");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toMatch(/supabase|vercel\.app/);
  });
  it("the other hardening headers", () => {
    expect(h).toMatchObject({
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store, max-age=0",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
    });
    expect(h["Permissions-Policy"]).toBe("camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  });
  it("a fresh nonce each call", () => {
    expect(buildCsp("a", US_POLICY)).not.toBe(buildCsp("b", US_POLICY));
  });
  it("O7: document page images from DocuSeal's file bucket only, and only as images", () => {
    const csp = buildCsp("n", US_POLICY);
    const dir = (name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";
    expect(dir("img-src")).toContain("https://docuseal.s3.amazonaws.com");
    for (const other of ["script-src", "connect-src", "frame-src", "form-action", "style-src", "font-src"]) {
      expect(dir(other)).not.toContain("amazonaws");
    }
    expect(csp).not.toMatch(/\*\.amazonaws|https:\/\/\*/);
  });
});

describe("deployment-target guard (owner directive 2026-12-04)", () => {
  it("allows local and CI builds and Vercel Preview builds", () => {
    expect(deployTargetViolation({})).toBeNull();
    expect(deployTargetViolation({ VERCEL_ENV: "production" })).toBeNull();
    expect(deployTargetViolation({ VERCEL: "1", VERCEL_ENV: "preview" })).toBeNull();
  });
  it("PR9: a production build passes only when ESIGN_SIGNING_APP_PRODUCTION names the building project itself", () => {
    const prod = { VERCEL: "1", VERCEL_ENV: "production", VERCEL_PROJECT_ID: "prj_ProdSigning123" };
    expect(deployTargetViolation({ ...prod, ESIGN_SIGNING_APP_PRODUCTION: "prj_ProdSigning123" })).toBeNull();
    expect(deployTargetViolation({ ...prod, ESIGN_SIGNING_APP_PRODUCTION: "true" })).toMatch(/Preview only/);
    expect(deployTargetViolation({ ...prod, ESIGN_SIGNING_APP_PRODUCTION: "prj_SomeOtherProject" })).toMatch(/Preview only/);
    expect(deployTargetViolation({ VERCEL: "1", VERCEL_ENV: "production", ESIGN_SIGNING_APP_PRODUCTION: "" })).toMatch(/Preview only/);
    // the sandbox project can never opt in, even with its own id
    expect(deployTargetViolation({ VERCEL: "1", VERCEL_ENV: "production", VERCEL_PROJECT_ID: "prj_plX9FlfDc4h6UCkm5MTeauj1Zmmn", ESIGN_SIGNING_APP_PRODUCTION: "prj_plX9FlfDc4h6UCkm5MTeauj1Zmmn" })).toMatch(/Preview only/);
    expect(deployTargetViolation({ VERCEL: "1", VERCEL_ENV: "staging", VERCEL_PROJECT_ID: "prj_ProdSigning123", ESIGN_SIGNING_APP_PRODUCTION: "prj_ProdSigning123" })).toMatch(/Preview only/);
  });

  it.each([["production"], ["staging"], [""], [undefined]])("refuses a Vercel build for VERCEL_ENV=%s", (target) => {
    expect(deployTargetViolation({ VERCEL: "1", VERCEL_ENV: target })).toMatch(/Preview only/);
  });
});
