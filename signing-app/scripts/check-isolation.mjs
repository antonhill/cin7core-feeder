// SA-1 / SA-6 isolation check. A guard against drift and accidental widening, not against a
// deliberately obfuscated change (code review is that control). Runs before every `npm run build` of the signing app (prebuild), so
// the app's own build fails on a violation, and from the Toolbox test suite.
//   - environment: only lib/env.ts may touch process.env, and only its five named variables (four required including the explicit DocuSeal region, the O12 bypass optional);
//     no `process[...]`, no destructuring of process.env, no other `env.X` names in env.ts;
//   - imports: own files, next, react and node builtins only (import, export-from, dynamic import, require);
//   - no cookies, server actions or Supabase client.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ALLOWED_ENV = new Set(["ESIGN_TOOLBOX_ORIGIN", "ESIGN_SIGNING_APP_KEY_ID", "ESIGN_SIGNING_APP_KEY", "ESIGN_DOCUSEAL_REGION", "ESIGN_TOOLBOX_BYPASS"]);
const ALLOWED_PACKAGES = /^(?:next(?:\/[a-z/-]+)?|react|react-dom|node:[a-z/]+)$/;
const ENV_FILE = join("lib", "env.ts");

function sources(root, dir = root, out = []) {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === ".next" || (dir === root && e === "__tests__")) continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) sources(root, p, out);
    else if (/\.(?:c|m)?(?:j|t)sx?$/.test(e) && !/\.d\.m?ts$/.test(e) && e !== "next-env.d.ts" && p !== fileURLToPath(import.meta.url)) out.push(p);
  }
  return out;
}

export function isolationViolations(root) {
  const v = [];
  const files = sources(root);
  if (files.length < 8) v.push(`only ${files.length} source files found (scan broken?)`);
  for (const f of files) {
    const rel = relative(root, f);
    const src = readFileSync(f, "utf8");
    if (/process\s*\[/.test(src)) v.push(`${rel}: process[...] access`);
    if (/\{[^}]*\}\s*=\s*process\.env/.test(src)) v.push(`${rel}: destructures process.env`);
    if (rel === ENV_FILE) {
      for (const m of src.matchAll(/\benv\s*(?:\.\s*([A-Za-z0-9_]+)|\[\s*["'`]?([^\]"'`]*))/g)) {
        const name = m[1] ?? m[2];
        if (!ALLOWED_ENV.has(name)) v.push(`${rel}: reads env.${name}`);
      }
    } else if (/\bprocess\b/.test(src)) {
      v.push(`${rel}: references process (only ${ENV_FILE} may)`);
    }
    for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g)) {
      const spec = m[1];
      if (spec.startsWith(".")) {
        if (!resolve(dirname(f), spec).startsWith(root + "/")) v.push(`${rel}: imports ${spec} outside the app root`);
      } else if (!ALLOWED_PACKAGES.test(spec)) v.push(`${rel}: imports ${spec}`);
    }
    if (/\brequire\s*\(\s*[^"'\s]/.test(src)) v.push(`${rel}: non-literal require`);
    if (/\bimport\s*\(\s*[^"'\s]/.test(src)) v.push(`${rel}: non-literal dynamic import`);
    if (/cookies\(|set-cookie|\.cookies\b|["']use server["']|@supabase/i.test(src)) v.push(`${rel}: cookies, server action or Supabase`);
  }
  return v;
}


// Deployment-target guard (owner directive 2026-12-04). This app must only ever be built as a Vercel Preview.
// Vercel assigns a project's FIRST CLI deployment to production even with `--target preview` (the CLI sends
// no target for preview), and the project's deployment policy did not stop it. So any build on Vercel whose
// VERCEL_ENV is not "preview" (production, a custom environment, or a missing value) fails here and is never
// served. Local and CI builds (VERCEL unset) are unaffected. The platform control is the project's firewall
// rule denying all production traffic; this is the in-repo second layer.
// PR9: the PRODUCTION signing-app project (a separate Vercel project, never the sandbox one) opts in
// by setting ESIGN_SIGNING_APP_PRODUCTION to ITS OWN project id (Vercel's VERCEL_PROJECT_ID). A copied
// or "all environments" value on another project therefore does nothing, and the known sandbox
// project can never opt in. Any other target (custom environments, a missing value) is refused.
export const SANDBOX_SIGNING_APP_PROJECT_IDS = new Set(["prj_plX9FlfDc4h6UCkm5MTeauj1Zmmn"]);
export function deployTargetViolation(env) {
  if (env.VERCEL !== "1") return null;
  if (env.VERCEL_ENV === "preview") return null;
  const pid = env.VERCEL_PROJECT_ID ?? "";
  if (env.VERCEL_ENV === "production" && /^prj_[A-Za-z0-9]+$/.test(pid) && env.ESIGN_SIGNING_APP_PRODUCTION === pid && !SANDBOX_SIGNING_APP_PROJECT_IDS.has(pid)) return null;
  return `refusing to build for VERCEL_ENV=${JSON.stringify(env.VERCEL_ENV ?? null)}: Preview only (a production signing-app project sets ESIGN_SIGNING_APP_PRODUCTION to its own VERCEL_PROJECT_ID)`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = deployTargetViolation(process.env);
  if (target) {
    console.error("signing-app deployment-target guard FAILED: " + target);
    process.exit(1);
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const v = isolationViolations(root);
  if (v.length) {
    console.error("signing-app isolation check FAILED:\n" + v.map((x) => "  - " + x).join("\n"));
    process.exit(1);
  }
  console.log("signing-app isolation check passed");
}
