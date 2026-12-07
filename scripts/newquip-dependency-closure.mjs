#!/usr/bin/env node
// NewQuip dependency-closure analysis (READ-ONLY, static).
//
// Purpose: for the "one maintained Toolbox codebase + independently deployable NewQuip app" model, answer
//   - which files does the NewQuip deployment profile actually need (reachable from its route roots)?
//   - which of those are NewQuip-specific vs shared Spark Toolbox platform code?
//   - which database tables / RPCs / migrations does that code touch?
//   - which files are NOT needed (other customers' or unrelated modules) and must stay out of an export?
//   - where does shared code reference NewQuip (reverse coupling that needs a profile flag)?
//
// It reads the working tree only. It never connects to a database, never writes outside --out, and never
// copies any file. It is a first-pass static analysis (regex import graph): the authoritative proof is
// scripts/newquip-export-dry-run.mjs, which exports the closure to a scratch dir and requires it to type-check/build.
//
// Usage: node scripts/newquip-dependency-closure.mjs [--out <dir>] [--profile scripts/newquip-profile.json]
import { readFileSync, readdirSync, statSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const argOf = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const OUT = resolve(ROOT, argOf("--out", "docs/newquip/architecture/generated"));
const PROFILE = JSON.parse(readFileSync(resolve(ROOT, argOf("--profile", "scripts/newquip-profile.json")), "utf8"));

const EXT = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".json"];
const posix = (p) => p.split(sep).join("/");

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next" || name === ".git") continue;
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) walk(p, acc); else acc.push(p);
  }
  return acc;
}
const all = [];
for (const top of ["src", "portal", "scripts", "public", "supabase"]) {
  if (existsSync(join(ROOT, top))) walk(join(ROOT, top), all);
}
for (const f of ["next.config.ts", "vitest.config.ts", "eslint.config.mjs", "postcss.config.mjs"]) if (existsSync(join(ROOT, f))) all.push(join(ROOT, f));
const rel = (p) => posix(relative(ROOT, p));
const files = new Set(all.map(rel));

function resolveImport(fromRel, spec) {
  let base;
  if (spec.startsWith("@/")) base = "src/" + spec.slice(2);
  else if (spec.startsWith(".")) base = posix(join(dirname(fromRel), spec));
  else return null; // bare package
  const cands = [base, ...EXT.map((e) => base + e), ...EXT.map((e) => base + "/index" + e)];
  return cands.find((c) => files.has(c)) ?? null;
}
const IMPORT_RE = /(?:import|export)\s+(?:type\s+)?(?:[^"'`;]*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)/g;
const PKG_RE = /^(?:@[^/]+\/[^/]+|[^./@][^/]*)/;

const graph = new Map();       // file -> Set(file)
const pkgs = new Map();        // file -> Set(package)
const isCode = (f) => /\.(ts|tsx|js|jsx|mjs)$/.test(f);
for (const f of files) {
  if (!isCode(f)) continue;
  const src = readFileSync(join(ROOT, f), "utf8");
  const deps = new Set(), ps = new Set();
  for (const m of src.matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2] ?? m[3];
    if (!spec) continue;
    const r = resolveImport(f, spec);
    if (r) deps.add(r);
    else if (!spec.startsWith(".") && !spec.startsWith("@/")) { const mm = PKG_RE.exec(spec); if (mm && !spec.startsWith("node:")) ps.add(mm[0]); }
  }
  graph.set(f, deps); pkgs.set(f, ps);
}

// ---- roots from the profile
// A pattern naming a file (has an extension) matches exactly; anything else is a prefix ("dir/" or "dir/name-").
const matchAny = (f, pats) => pats.some((p) => (/\.[a-z]+$/.test(p) ? f === p : f.startsWith(p)));
const isTest = (f) => /(^|\/)__tests__\/|\.test\.(ts|tsx)$|\.ui\.test\./.test(f);
const roots = [...files].filter((f) => isCode(f) && !isTest(f) && (matchAny(f, PROFILE.rootPrefixes) || f === "next.config.ts"));

const reach = new Set(); const stack = [...roots];
while (stack.length) { const f = stack.pop(); if (reach.has(f)) continue; reach.add(f); for (const d of graph.get(f) ?? []) if (!isTest(d)) stack.push(d); }

// ---- classification
const nqSpecific = (f) => matchAny(f, PROFILE.newquipSpecificPrefixes) || /newquip/i.test(f);
const excluded = (f) => matchAny(f, PROFILE.neverExportPrefixes);
const cls = { newquip: [], originated: [], platform: [], excludedButReached: [] };
for (const f of [...reach].sort()) {
  if (excluded(f)) cls.excludedButReached.push(f);
  else if (nqSpecific(f)) cls.newquip.push(f);
  else if (matchAny(f, PROFILE.newquipOriginatedPlatformPrefixes ?? [])) cls.originated.push(f);
  else cls.platform.push(f);
}
const notNeeded = [...files].filter((f) => isCode(f) && !isTest(f) && f.startsWith("src/") && !reach.has(f)).sort();

// ---- reverse coupling: platform files (reached) that mention NewQuip
const reverse = [];
for (const f of cls.platform) {
  const src = readFileSync(join(ROOT, f), "utf8");
  const n = (src.match(/newquip/gi) ?? []).length;
  if (n) reverse.push({ file: f, mentions: n });
}
reverse.sort((a, b) => b.mentions - a.mentions);
// ...and files NOT in the closure's NewQuip side that nonetheless import NewQuip code (entry points that would need a flag)
const importsNq = [];
for (const f of notNeeded) for (const d of graph.get(f) ?? []) if (nqSpecific(d)) { importsNq.push(f); break; }

// ---- database objects touched by the closure
const TBL_RE = /\.from\(\s*["'`]([a-z][a-z0-9_]*)["'`]/g;
const RPC_RE = /\.rpc\(\s*["'`]([a-z][a-z0-9_]*)["'`]/g;
const tables = new Map(), rpcs = new Map();
const bump = (m, k, f) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(f); };
for (const f of reach) {
  if (!isCode(f)) continue;
  const src = readFileSync(join(ROOT, f), "utf8");
  for (const m of src.matchAll(TBL_RE)) bump(tables, m[1], f);
  for (const m of src.matchAll(RPC_RE)) bump(rpcs, m[1], f);
}
// storage bucket names share .from(); drop obvious bucket names
const BUCKETS = new Set(PROFILE.storageBuckets ?? []);
for (const b of BUCKETS) tables.delete(b);

// ---- migrations: which migration creates/alters which table/function; FK-closure
const migDir = join(ROOT, "supabase/migrations");
const migs = readdirSync(migDir).filter((n) => n.endsWith(".sql")).sort();
const createsT = new Map(), touchesT = new Map(), createsF = new Map(), refs = new Map();
const NAME = "(?:public\\.)?\"?([a-z][a-z0-9_]*)\"?";
for (const mg of migs) {
  const sql = readFileSync(join(migDir, mg), "utf8").replace(/--.*$/gm, "");
  const add = (m, k) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(mg); };
  for (const m of sql.matchAll(new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?${NAME}`, "gi"))) { add(createsT, m[1]); add(touchesT, m[1]); }
  for (const m of sql.matchAll(new RegExp(`alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?${NAME}`, "gi"))) add(touchesT, m[1]);
  for (const m of sql.matchAll(new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+${NAME}`, "gi"))) add(createsF, m[1]);
  for (const m of sql.matchAll(new RegExp(`references\\s+${NAME}`, "gi"))) { /* FK target of the table being created in this file */
    const owner = [...createsT.keys()].filter((t) => createsT.get(t).has(mg)).pop();
    if (owner) { if (!refs.has(owner)) refs.set(owner, new Set()); refs.get(owner).add(m[1]); }
  }
}
const reqTables = new Set([...tables.keys()].filter((t) => createsT.has(t) || touchesT.has(t)));
const unknownTables = [...tables.keys()].filter((t) => !createsT.has(t) && !touchesT.has(t) && !(PROFILE.knownNonTables ?? []).includes(t));
for (let grew = true; grew;) { grew = false; for (const t of [...reqTables]) for (const r of refs.get(t) ?? []) if (!reqTables.has(r) && createsT.has(r)) { reqTables.add(r); grew = true; } }
const reqMigs = new Set();
for (const t of reqTables) for (const mg of touchesT.get(t) ?? []) reqMigs.add(mg);
for (const r of rpcs.keys()) for (const mg of createsF.get(r) ?? []) reqMigs.add(mg);
// shared tables = required tables that ALSO exist for non-NewQuip modules (created by a migration whose name is not newquip/project/approval)
const NQ_MIG = /newquip|project|approval|org_functional|fx_rates|cost_confidentiality|module_access|uat_credential/i;
const sharedTables = [...reqTables].filter((t) => ![...(createsT.get(t) ?? [])].some((mg) => NQ_MIG.test(mg))).sort();
const alterShared = [...reqTables].filter((t) => sharedTables.includes(t) && [...(touchesT.get(t) ?? [])].some((mg) => NQ_MIG.test(mg))).sort();

// ---- external runtime deps and env vars
const pkgSet = new Map();
for (const f of reach) for (const p of pkgs.get(f) ?? []) pkgSet.set(p, (pkgSet.get(p) ?? 0) + 1);
const envs = new Map();
for (const f of reach) {
  const src = readFileSync(join(ROOT, f), "utf8");
  for (const m of src.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) bump(envs, m[1], f);
}
const hosts = new Map();
for (const f of reach) {
  const src = readFileSync(join(ROOT, f), "utf8");
  for (const m of src.matchAll(/https:\/\/([a-z0-9.-]+\.[a-z]{2,})/g)) bump(hosts, m[1], f);
}

// ---- ownership hints inside the NewQuip-specific set
const dataAssets = cls.newquip.filter((f) => /\.(json|xlsx|csv)$/.test(f) || /snapshot|fixture|rule-register|guide-assets/i.test(f));

const result = {
  generatedFrom: { commit: process.env.GIT_COMMIT ?? "see git rev-parse HEAD", profile: PROFILE.name },
  counts: { roots: roots.length, reached: reach.size, newquipSpecific: cls.newquip.length, newquipOriginatedPlatform: cls.originated.length, sharedPlatform: cls.platform.length, excludedButReached: cls.excludedButReached.length, notNeededSrc: notNeeded.length, migrationsTotal: migs.length, migrationsRequired: reqMigs.size, tablesTouched: tables.size, sharedTablesTouched: sharedTables.length },
  roots, newquipSpecific: cls.newquip, newquipOriginatedPlatform: cls.originated, sharedPlatform: cls.platform, excludedButReached: cls.excludedButReached,
  reverseCoupling: reverse, nonNewquipFilesImportingNewquip: importsNq,
  tables: Object.fromEntries([...tables].map(([k, v]) => [k, [...v].length])), unknownTables, rpcs: [...rpcs.keys()].sort(),
  sharedTables, sharedTablesAlteredByNewquipMigrations: alterShared,
  requiredMigrations: [...reqMigs].sort(),
  npmPackages: Object.fromEntries([...pkgSet].sort((a, b) => b[1] - a[1])),
  envVars: [...envs.keys()].sort(), externalHosts: [...hosts.keys()].sort(), dataAssetsInsideNewquipCode: dataAssets,
  notNeededSample: notNeeded.slice(0, 400),
};
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "newquip-closure.json"), JSON.stringify(result, null, 2));
const top = (arr, n) => arr.slice(0, n).map((x) => `  - ${typeof x === "string" ? x : x.file + " (" + x.mentions + ")"}`).join("\n");
console.log([
  `roots=${roots.length} reached=${reach.size} (newquip=${cls.newquip.length}, nq-originated-platform=${cls.originated.length}, shared-platform=${cls.platform.length}, excluded-but-reached=${cls.excludedButReached.length})`,
  `src files not needed by the NewQuip profile: ${notNeeded.length}`,
  `tables touched: ${tables.size} (shared, not created by NewQuip/projects/approvals migrations: ${sharedTables.length}); rpcs: ${rpcs.size}`,
  `migrations total ${migs.length}, required by closure ${reqMigs.size}`,
  `reverse coupling (shared files mentioning NewQuip): ${reverse.length}`, top(reverse, 12),
  `non-NewQuip files that import NewQuip code (not in closure): ${importsNq.length}`,
  `excluded-but-reached (MUST be zero for a clean export):\n${top(cls.excludedButReached, 20)}`,
  `unknown tables (no migration creates them): ${unknownTables.join(", ") || "none"}`,
].join("\n"));
