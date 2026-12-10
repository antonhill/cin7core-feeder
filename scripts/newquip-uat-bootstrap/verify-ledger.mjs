#!/usr/bin/env node
// Compares the target project's migration ledger with manifest.json BY NAME AND APPLY ORDER ONLY.
// Rule: the Supabase tool apply_migration records its OWN timestamp as the ledger version, so the ledger VERSION is NOT compared
// (it will not equal the file prefix 0001..0140). `supabase db push` would record file-prefix versions instead; if a later `db push`
// is ever used on this project, a version mismatch against timestamp versions makes the CLI want to repair/re-apply: never use it on a
// project bootstrapped by apply_migration without owner review.
// Input: text from postflight V1 'ledger_in_apply_order' (one "version<TAB>name" per line, apply order). Read-only. Exit 1 on any difference.
// Usage: node verify-ledger.mjs ledger.txt [--partial N]   (--partial N: expect exactly the first N manifest names, for between-batch checks)
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const M = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "manifest.json"), "utf8"));
const f = process.argv[2]; if (!f) { console.error("usage: verify-ledger.mjs ledger.txt [--partial N]"); process.exit(2); }
const pi = process.argv.indexOf("--partial");
const n = pi > -1 ? Number(process.argv[pi + 1]) : M.migrations.length;
const got = readFileSync(f, "utf8").split("\n").map((l) => l.trim()).filter(Boolean).map((l) => l.split("\t"));
const want = M.migrations.slice(0, n).map((e) => e.name);
const problems = [];
if (got.length !== want.length) problems.push(`count ${got.length} vs ${want.length}`);
want.forEach((w, i) => { const g = got[i]; if (!g || g[1] !== w) problems.push(`position ${i + 1}: ledger name ${g ? g[1] : "(none)"} vs manifest ${w}`); });
const names = new Set(got.map((g) => g[1]));
if (names.has("seed_lbl_warehouse_performance_scorecard") || [...names].some((x) => /lbl_warehouse_performance_scorecard/.test(x))) problems.push("0095 (seed_lbl_warehouse_performance_scorecard) is present in the ledger by name");
const required = M.migrations.filter((e) => ["0134", "0135", "0136", "0137", "0138", "0139", "0140"].includes(e.version)).map((e) => e.name);
if (n === M.migrations.length) for (const r of required) if (got.filter((g) => g[1] === r).length !== 1) problems.push(`required migration ${r} not present exactly once by name`);
// 0131-0133 are reserved for e-sign: any ledger name that is not in the manifest (which has none of them) is rejected by the position check above.
console.log(JSON.stringify({ ok: !problems.length, comparedBy: "name+apply-order (versions ignored)", count: got.length, problems: problems.slice(0, 20) }, null, 2));
process.exit(problems.length ? 1 : 0);
