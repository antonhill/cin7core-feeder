#!/usr/bin/env node
// Compares function-definition hashes from the TARGET (postflight V9 output saved as JSON) with expected-fndefs.json (PGlite replay of the same files).
// Any difference (missing, extra, different hash) = exit 1 = STOP and report. Hash differences caused only by Postgres-version pretty-printing must be
// reviewed by the independent reviewer from the full function text before they are accepted; they are never accepted silently.
// Usage: node compare-fndefs.mjs live-fndefs.json
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const f = process.argv[2]; if (!f) { console.error("usage: compare-fndefs.mjs live-fndefs.json"); process.exit(2); }
const want = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "expected-fndefs.json"), "utf8"));
const got = JSON.parse(readFileSync(f, "utf8"));
const missing = Object.keys(want).filter((k) => !(k in got)), extra = Object.keys(got).filter((k) => !(k in want)), diff = Object.keys(want).filter((k) => k in got && got[k] !== want[k]);
console.log(JSON.stringify({ ok: !(missing.length || extra.length || diff.length), expected: Object.keys(want).length, live: Object.keys(got).length, missing, extra, differentHash: diff }, null, 2));
process.exit(missing.length || extra.length || diff.length ? 1 : 0);
