#!/usr/bin/env node
// NewQuip filtered-export DRY RUN. Builds the escrow/deployment candidate tree in a SCRATCH directory from
// the closure produced by newquip-dependency-closure.mjs, then checks it. It never modifies the repository,
// never contacts a database, and never copies secrets, .env files, other customers' modules or production data.
//
// Checks (all must pass for the export to count as "clean"):
//   1. no file from the profile's neverExportPrefixes / neverExportMigrations is present
//   2. no secret-looking content (private keys, JWTs, provider key prefixes, assigned *_KEY/SECRET literals)
//   3. other-customer name scan reported (informational count + file list; zero is the target for deposit)
//   4. every relative/@ import in the exported tree resolves inside the exported tree
//   5. optional: standalone `tsc --noEmit` on the exported tree (needs --node-modules <dir>)
//
// Usage: node scripts/newquip-export-dry-run.mjs --out <scratch-dir> [--node-modules <dir>] [--typecheck]
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, readdirSync, statSync, rmSync, symlinkSync } from "node:fs";
import { join, dirname, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { redactTs, redactSql, sameProgramTs, sameCodeSql, pseudonymiseTs } from "./lib/newquip-redact.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const argOf = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const OUT = argOf("--out"); if (!OUT) { console.error("--out <scratch dir> is required"); process.exit(2); }
if (resolve(OUT).startsWith(ROOT + sep)) { console.error("refusing to export inside the repository"); process.exit(2); }
const PROFILE = JSON.parse(readFileSync(join(ROOT, "scripts/newquip-profile.json"), "utf8"));

// 1. closure (re-run the analysis into a scratch location so the export always reflects the current tree)
const closureDir = join(OUT, "_closure");
rmSync(OUT, { recursive: true, force: true }); mkdirSync(closureDir, { recursive: true });
const r = spawnSync("node", [join(ROOT, "scripts/newquip-dependency-closure.mjs"), "--out", closureDir], { encoding: "utf8" });
if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(1); }
const C = JSON.parse(readFileSync(join(closureDir, "newquip-closure.json"), "utf8"));
const tree = join(OUT, "tree");

const posix = (p) => p.split(sep).join("/");
const never = (f) => (PROFILE.neverExportPrefixes ?? []).some((p) => f.startsWith(p)) || (PROFILE.neverExportMigrations ?? []).some((m) => f.endsWith(m));
const copy = (f) => { const dst = join(tree, f); mkdirSync(dirname(dst), { recursive: true }); copyFileSync(join(ROOT, f), dst); };

const exported = new Set();
const add = (f) => { if (!existsSync(join(ROOT, f)) || never(f) || /(^|\/)\.env/.test(f)) return false; copy(f); exported.add(f); return true; };

for (const f of [...C.newquipSpecific, ...C.newquipOriginatedPlatform, ...C.sharedPlatform]) add(f);
// config and build files the app needs
for (const f of ["package.json", "package-lock.json", "tsconfig.json", "next.config.ts", "postcss.config.mjs", "eslint.config.mjs", "vitest.config.ts", "vercel.json", "AGENTS.md"]) add(f);
// public assets: NewQuip's own, plus whatever app files reference by explicit path is checked by a later release task
const walk = (d, acc = []) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p, acc) : acc.push(p); } return acc; };
for (const p of walk(join(ROOT, "public"))) { const f = posix(relative(ROOT, p)); if (f.startsWith("public/newquip-grower/") || f.startsWith("public/icons/")) add(f); }
for (const p of walk(join(ROOT, "portal"))) { const f = posix(relative(ROOT, p)); if (!/node_modules|\.next/.test(f)) add(f); }
// repository guard scripts/data that the guard tests read, and the SQL test suite (never-export filter still applies)
for (const f of ["scripts/service-role-allowlist.json", "scripts/migration-audit.mjs", "scripts/verify-portal-build.mjs"]) add(f);
for (const p of walk(join(ROOT, "supabase/tests"))) add(posix(relative(ROOT, p)));
// shared test infrastructure (vitest setup files, helpers)
for (const p of walk(join(ROOT, "src/test"))) add(posix(relative(ROOT, p)));
// all migrations except those that are other-customer seed data (cumulative history is kept, see architecture doc)
for (const p of walk(join(ROOT, "supabase/migrations"))) add(posix(relative(ROOT, p)));
// tests that only import files inside the export
const testCandidates = walk(join(ROOT, "src")).map((p) => posix(relative(ROOT, p))).filter((f) => /\.test\.(ts|tsx)$/.test(f) || /__tests__\//.test(f));
let testsKept = 0, testsDropped = 0;
for (const t of testCandidates) {
  if (never(t)) continue;
  const src = readFileSync(join(ROOT, t), "utf8");
  const specs = [...src.matchAll(/from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|vi\.mock\(\s*["']([^"']+)["']/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  const ok = specs.every((s) => {
    if (!(s.startsWith("@/") || s.startsWith("."))) return true;
    const base = s.startsWith("@/") ? "src/" + s.slice(2) : posix(join(dirname(t), s));
    return [base, ...[".ts", ".tsx", ".js", ".mjs", ".json"].map((e) => base + e), ...[".ts", ".tsx"].map((e) => base + "/index" + e)].some((c) => exported.has(c) || /\.(ts|tsx)$/.test(c) && exported.has(c));
  });
  if (ok && add(t)) testsKept++; else testsDropped++;
}

// overlays: replace the two SaaS-only pages (see scripts/newquip-export-overlays/README.md)
const OV = join(ROOT, "scripts/newquip-export-overlays");
const overlays = [];
for (const p of walk(OV)) { const f = posix(relative(OV, p)); if (f === "README.md") continue; const dst = join(tree, f); mkdirSync(dirname(dst), { recursive: true }); copyFileSync(p, dst); exported.add(f); overlays.push(f); }

// 1a. profile-driven export adjustments: extra files, excluded tests (with recorded reasons), pseudonymised fixtures,
// and a service-role allowlist filtered to the files that exist in the export (so the allowlist guard stays meaningful).
for (const f of PROFILE.exportExtraFiles ?? []) add(f);
const excludedTests = (PROFILE.exportExcludeTests ?? []).map((e) => e.file);
for (const f of excludedTests) { if (exported.has(f)) { rmSync(join(tree, f)); exported.delete(f); } }
const pseudoProblems = [];
for (const [f, rules] of Object.entries(PROFILE.exportPseudonymise ?? {})) {
  if (!exported.has(f)) continue;
  const r = pseudonymiseTs(f, readFileSync(join(tree, f), "utf8"), rules);
  if (r.collisions.length) pseudoProblems.push(`${f}: replacement text already present (not injective): ${r.collisions.join(", ")}`);
  if (!r.sameStructure) pseudoProblems.push(`${f}: pseudonymisation changed the syntax tree shape`);
  writeFileSync(join(tree, f), r.text);
}
{
  const ap = join(tree, "scripts/service-role-allowlist.json");
  if (existsSync(ap)) {
    const al = JSON.parse(readFileSync(ap, "utf8"));
    const keep = (x) => (typeof x === "string" ? exported.has(x) : true);
    const filt = Array.isArray(al) ? al.filter(keep) : Object.fromEntries(Object.entries(al).map(([k, v]) => [k, Array.isArray(v) ? v.filter(keep) : v]));
    writeFileSync(ap, JSON.stringify(filt, null, 2) + "\n");
  }
}

// 1b. comment redaction. Historical code and migration comments name other Spark customers (field evidence, not behaviour).
// In the export ONLY, names inside COMMENTS are replaced by "[other customer]". Comment ranges come from the TypeScript parser (ts/tsx/js/mjs) or a
// string/dollar-quote-aware SQL lexer (sql); there is no line-prefix guessing. A name inside a string literal or code is never touched: it is reported instead.
// Behaviour check, independent of how ranges were found: ts files must print to the identical program with comments removed; sql files must have identical
// code once comments are recomputed and stripped on each text.
const OTHER_RE = /rwtsa|lights by linea|\blbl\b|casa[- ]das[- ]natas|agrico|afgri|amanzimnengi|i-light/gi;
const redacted = {}; const redactionBehaviourDiffs = [];
for (const f of exported) {
  if (overlays.includes(f)) continue;
  const isTs = /\.(ts|tsx|js|mjs)$/.test(f), isSql = /\.sql$/.test(f);
  if (!isTs && !isSql) continue;
  const orig = readFileSync(join(tree, f), "utf8");
  if (!new RegExp(OTHER_RE.source, "i").test(orig)) continue;
  const r = isTs ? redactTs(f, orig, OTHER_RE) : redactSql(orig, OTHER_RE);
  if (!r.count) continue;
  const same = isTs ? sameProgramTs(f, orig, r.text) : sameCodeSql(orig, r.text);
  if (!same) { redactionBehaviourDiffs.push(f); continue; }
  writeFileSync(join(tree, f), r.text); redacted[f] = r.count;
}

// 2. checks
const problems = [];
for (const p of pseudoProblems) problems.push(p);
if (redactionBehaviourDiffs.length) problems.push("comment redaction changed executable text in: " + redactionBehaviourDiffs.join(", "));
for (const f of exported) if (never(f) && !overlays.includes(f)) problems.push("never-export file present: " + f);
const SECRET = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./, /\bsb_secret_[A-Za-z0-9_-]{10,}/, /\bre_[A-Za-z0-9]{20,}/, /\bsk_(live|test)_[A-Za-z0-9]{10,}/, /\b(SERVICE_ROLE_KEY|ENCRYPTION_KEY|API_KEY|APP_ID)\s*[:=]\s*["'][A-Za-z0-9_\-+/=]{16,}["']/];
const OTHER = /rwtsa|lights by linea|\blbl\b|casa[- ]das[- ]natas|agrico|afgri|amanzimnengi|i-light/i;
const secretHits = [], otherHits = [];
for (const f of exported) {
  if (!/\.(ts|tsx|js|mjs|json|sql|md|css|yml|yaml|html)$/.test(f)) continue;
  const s = readFileSync(join(tree, f), "utf8");
  const isTest = /\.test\.|__tests__\//.test(f);
  if (SECRET.filter((re, i) => !(isTest && i === SECRET.length - 1)).some((re) => re.test(s))) secretHits.push(f);
  const m = s.match(new RegExp(OTHER.source, "gi"));
  const just = (PROFILE.exportJustifiedMentions ?? []).find((j) => j.file === f);
  if (m && !just) otherHits.push(`${f} (${m.length})`);
}
const unresolved = [];
for (const f of exported) {
  if (!/\.(ts|tsx)$/.test(f) || /\.test\.|__tests__\//.test(f)) continue; // test fixtures embed import-like strings
  const s = readFileSync(join(tree, f), "utf8");
  for (const m of s.matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)) {
    const spec = m[1]; if (!(spec.startsWith("@/") || spec.startsWith("."))) continue;
    const base = spec.startsWith("@/") ? "src/" + spec.slice(2) : posix(join(dirname(f), spec));
    const found = [base, ...[".ts", ".tsx", ".js", ".mjs", ".json", ".css"].map((e) => base + e), ...[".ts", ".tsx"].map((e) => base + "/index" + e)].some((c) => exported.has(c));
    if (!found) unresolved.push(`${f} -> ${spec}`);
  }
}
if (secretHits.length) problems.push(`secret-looking content in: ${secretHits.join(", ")}`);
if (unresolved.length) problems.push(`${unresolved.length} unresolved imports (first 8): ${unresolved.slice(0, 8).join("; ")}`);

// 5. standalone typecheck (optional)
let tsc = "skipped";
if (args.includes("--typecheck")) {
  const nm = argOf("--node-modules");
  if (!nm || !existsSync(nm)) { tsc = "skipped (no --node-modules)"; }
  else {
    symlinkSync(resolve(nm), join(tree, "node_modules"));
    const t = spawnSync(join(tree, "node_modules/.bin/tsc"), ["--noEmit", "-p", "tsconfig.json"], { cwd: tree, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const lines = (t.stdout || "").split("\n").filter((l) => /error TS/.test(l));
    tsc = t.status === 0 ? "PASS" : `FAIL (${lines.length} errors)`;
    writeFileSync(join(OUT, "tsc-errors.txt"), lines.join("\n"));
  }
}
const report = { excludedTests: PROFILE.exportExcludeTests ?? [], redactedFiles: Object.keys(redacted).length, redactedMentions: Object.values(redacted).reduce((a, b) => a + b, 0), overlays, exportedFiles: exported.size, testsKept, testsDropped, problems, otherCustomerMentions: otherHits, unresolvedImportCount: unresolved.length, typecheck: tsc, tree };
writeFileSync(join(OUT, "export-report.json"), JSON.stringify({ ...report, unresolved }, null, 2));
console.log(JSON.stringify({ ...report, otherCustomerMentions: otherHits.slice(0, 15), unresolved: unresolved.slice(0, 15) }, null, 2));
process.exit(problems.length ? 1 : 0);
