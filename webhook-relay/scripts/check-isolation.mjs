// Runs as the relay's build: fails the deployment if the relay reads any env var other than its
// two, imports anything but its own files and node builtins, or touches cookies.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ALLOWED_ENV = new Set(["RELAY_TOOLBOX_ORIGIN", "RELAY_TOOLBOX_BYPASS"]);
function sources(root, dir = root, out = []) {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === ".vercel" || (dir === root && e === "__tests__")) continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) sources(root, p, out);
    else if (/\.(?:c|m)?(?:j|t)sx?$/.test(e) && !/\.d\.m?ts$/.test(e) && p !== fileURLToPath(import.meta.url)) out.push(p);
  }
  return out;
}
export function relayViolations(root) {
  const v = [];
  const files = sources(root);
  if (files.length < 2) v.push("scan found too few files");
  for (const f of files) {
    const rel = relative(root, f);
    const src = readFileSync(f, "utf8");
    if (/process\s*\[|\{[^}]*\}\s*=\s*process\.env/.test(src)) v.push(`${rel}: indirect process.env access`);
    // Every process.env use must be `process.env.<ALLOWED>`; bare or bracket use is refused.
    for (const m of src.matchAll(/process\s*\.\s*env(\s*\.\s*([A-Za-z0-9_]+))?/g)) if (!m[2] || !ALLOWED_ENV.has(m[2])) v.push(`${rel}: process.env use other than an allowed name`);
    if (/globalThis\s*[.[]\s*["']?process/.test(src)) v.push(`${rel}: globalThis.process`);
    for (const m of src.matchAll(/\benv\.([A-Z][A-Za-z0-9_]+)/g)) if (!ALLOWED_ENV.has(m[1])) v.push(`${rel}: reads env.${m[1]}`);
    for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["']([^"']+)["']/g)) {
      const s = m[1];
      if (s.startsWith(".")) {
        if (!resolve(dirname(f), s).startsWith(root + "/")) v.push(`${rel}: imports ${s} outside the relay`);
      } else if (!/^node:[a-z/]+$/.test(s)) v.push(`${rel}: imports ${s}`);
    }
    if (/cookie/i.test(src)) v.push(`${rel}: mentions cookies`);
  }
  return v;
}

// Deployment-target guard (owner directive 2026-12-04). This app must only ever be built as a Vercel Preview.
// Vercel assigns a project's FIRST CLI deployment to production even with `--target preview` (the CLI sends
// no target for preview), and the project's deployment policy did not stop it. So any build on Vercel whose
// VERCEL_ENV is not "preview" (production, a custom environment, or a missing value) fails here and is never
// served. Local and CI builds (VERCEL unset) are unaffected. The platform control is the project's firewall
// rule denying all production traffic; this is the in-repo second layer.
export function deployTargetViolation(env) {
  if (env.VERCEL !== "1") return null;
  return env.VERCEL_ENV === "preview" ? null : `refusing to build for VERCEL_ENV=${JSON.stringify(env.VERCEL_ENV ?? null)}: Preview only`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = deployTargetViolation(process.env);
  if (target) {
    console.error("relay deployment-target guard FAILED: " + target);
    process.exit(1);
  }
  const v = relayViolations(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
  if (v.length) {
    console.error("relay isolation check FAILED:\n" + v.map((x) => "  - " + x).join("\n"));
    process.exit(1);
  }
  console.log("relay isolation check passed");
}
