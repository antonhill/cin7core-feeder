import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, dirname } from "node:path";
import { buildCsp } from "../lib/embed-policy";
import { securityHeaders } from "../proxy";

// SA-1 / SA-6: the signing app is a separate app root with no Toolbox code, no Supabase, no
// cookies and exactly three environment variables.
const ROOT = resolve(__dirname, "..");
function sources(dir = ROOT, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === ".next" || e === "__tests__") continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(e) && e !== "next-env.d.ts") out.push(p);
  }
  return out;
}
const files = sources();
const ALLOWED_ENV = new Set(["ESIGN_TOOLBOX_ORIGIN", "ESIGN_SIGNING_APP_KEY_ID", "ESIGN_SIGNING_APP_KEY"]);
const ALLOWED_PACKAGES = /^(?:next(?:\/[a-z/-]+)?|react|react-dom|node:[a-z/]+)$/;

describe("signing app isolation (SA-1)", () => {
  it("finds its sources", () => {
    expect(files.length).toBeGreaterThan(8);
  });

  it("references no environment variable except its three", () => {
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/process\.env(?:\.([A-Z0-9_]+)|\[\s*["'`]?([^\]"'`]*))/g)) {
        const name = m[1] ?? m[2];
        expect(ALLOWED_ENV.has(name), `${relative(ROOT, f)} reads process.env.${name}`).toBe(true);
      }
      expect(src, relative(ROOT, f)).not.toMatch(/NEXT_PUBLIC_|SUPABASE|CIN7_|DOCUSEAL_|CRON_SECRET|RECONCILE_SECRET|RESEND_/);
    }
  });

  it("imports only its own files, next, react and node builtins (never Toolbox code)", () => {
    for (const f of files) {
      for (const m of readFileSync(f, "utf8").matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
        const spec = m[1];
        if (spec.startsWith(".")) {
          const target = resolve(dirname(f), spec);
          expect(target.startsWith(ROOT + "/") , `${relative(ROOT, f)} imports ${spec} outside the app root`).toBe(true);
        } else {
          expect(ALLOWED_PACKAGES.test(spec), `${relative(ROOT, f)} imports ${spec}`).toBe(true);
        }
      }
    }
  });

  it("sets no cookies, has no server actions and no Supabase client", () => {
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src, relative(ROOT, f)).not.toMatch(/cookies\(|set-cookie|Set-Cookie|\.cookies\.|["']use server["']|@supabase/);
    }
  });

  it("is built from its own root (turbopack.root is this directory)", () => {
    expect(readFileSync(join(ROOT, "next.config.ts"), "utf8")).toMatch(/turbopack:\s*\{\s*root:\s*__dirname\s*\}/);
  });
});

describe("signing-origin headers (SA-1)", () => {
  const h = securityHeaders("bm9uY2U=");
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
    expect(buildCsp("a")).not.toBe(buildCsp("b"));
  });
});
