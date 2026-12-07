#!/usr/bin/env node
// Compares the target project's migration ledger (output of postflight V1 'ledger_in_bytewise_order', tab-separated version<TAB>name per line)
// with manifest.json. Read-only. Usage: node verify-ledger.mjs ledger.txt   (exit 1 on any difference)
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const M = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "manifest.json"), "utf8"));
const f = process.argv[2]; if (!f) { console.error("usage: verify-ledger.mjs ledger.txt"); process.exit(2); }
const got = readFileSync(f, "utf8").split("\n").map((l) => l.trim()).filter(Boolean).map((l) => l.split("\t"));
const want = M.migrations.map((e) => [e.version, e.name]);
const problems = [];
if (got.length !== want.length) problems.push(`count ${got.length} vs ${want.length}`);
want.forEach((w, i) => { const g = got[i]; if (!g || g[0] !== w[0] || g[1] !== w[1]) problems.push(`position ${i + 1}: ledger ${g ? g.join(" ") : "(none)"} vs manifest ${w.join(" ")}`); });
if (got.some((g) => g[0] === "0095")) problems.push("0095 present in ledger");
console.log(JSON.stringify({ ok: !problems.length, problems: problems.slice(0, 20) }, null, 2));
process.exit(problems.length ? 1 : 0);
