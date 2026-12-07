#!/usr/bin/env node
// Self-test of preflight.sql / postflight.sql on PGlite: preflight on a fresh shim DB (expects "empty"), postflight after replaying the manifest.
// Usage: PGLITE_DIR=/scratch/pg REHEARSAL_EXTRA_REF=none node scripts/newquip-uat-bootstrap/selftest-sql.mjs   (never touches a hosted DB)
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { newDb, bootstrap } from "../newquip-db-rehearsal/lib/pglite.mjs";
const HERE = dirname(fileURLToPath(import.meta.url));
const M = JSON.parse(readFileSync(resolve(HERE, "manifest.json"), "utf8"));
const stmts = (f) => readFileSync(resolve(HERE, f), "utf8").split("\n").filter((l) => !l.trim().startsWith("--")).map((l) => l.replace(/\s--\s.*$/, "")).join("\n").split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);
const run = async (db, f, skip = /set local role anon/) => { const out = []; for (const s of stmts(f)) { if (skip.test(s)) continue; try { const r = await db.query(s); out.push({ s: s.slice(0, 60).replace(/\s+/g, " "), rows: r.rows?.length, first: JSON.stringify(r.rows?.[0] ?? null).slice(0, 200) }); } catch (e) { out.push({ s: s.slice(0, 60), error: e.message }); } } return out; };
const db = await newDb();
const pre = await run(db, "preflight.sql");
console.log("PREFLIGHT on fresh DB (P2/P3/P4/P5/P6 must be empty/0/null)"); pre.forEach((r) => console.log(JSON.stringify(r)));
await bootstrap(db, { order: "bytewise", exclude: ["0095"], log: () => {} });
await db.exec(`create schema if not exists supabase_migrations; create table supabase_migrations.schema_migrations(version text primary key, name text);`);
// simulate apply_migration: the ledger records its OWN timestamp versions (not the 0001..0140 file prefixes)
let ts = 20261207100000;
for (const e of M.migrations) await db.query("insert into supabase_migrations.schema_migrations values ($1,$2)", [String(ts++), e.name]);
const post = await run(db, "postflight.sql");
console.log("\nPOSTFLIGHT after replay"); post.forEach((r) => console.log(JSON.stringify(r)));
// name-based ledger check on the V1 output, and function-definition fidelity (V9) against expected-fndefs.json
const tmp = mkdtempSync(resolve(tmpdir(), "nq-"));
const led = (await db.query(`select string_agg(version || E'\\t' || name, E'\\n' order by (version || '_' || name) collate "C") as t from supabase_migrations.schema_migrations`)).rows[0].t;
writeFileSync(resolve(tmp, "ledger.txt"), led);
const vl = spawnSync("node", [resolve(HERE, "verify-ledger.mjs"), resolve(tmp, "ledger.txt")], { encoding: "utf8" });
console.log("\nverify-ledger (timestamp versions, name-based):", vl.status === 0 ? "PASS" : "FAIL " + vl.stdout);
const fd = (await db.query(`select json_object_agg(p.oid::regprocedure::text, md5(pg_get_functiondef(p.oid)) order by p.oid::regprocedure::text) as j from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind in ('f','p')`)).rows[0].j;
writeFileSync(resolve(tmp, "fn.json"), JSON.stringify(fd));
const cf = spawnSync("node", [resolve(HERE, "compare-fndefs.mjs"), resolve(tmp, "fn.json")], { encoding: "utf8" });
console.log("compare-fndefs:", cf.status === 0 ? "PASS" : "FAIL " + cf.stdout);
// negative: a ledger with 0095 present by name must fail
writeFileSync(resolve(tmp, "bad.txt"), led + "\n20269999999999\tseed_lbl_warehouse_performance_scorecard");
const bad = spawnSync("node", [resolve(HERE, "verify-ledger.mjs"), resolve(tmp, "bad.txt")], { encoding: "utf8" });
console.log("verify-ledger rejects 0095 by name:", bad.status === 1 ? "PASS" : "FAIL");
if (vl.status !== 0 || cf.status !== 0 || bad.status !== 1) process.exitCode = 1;
process.exit(process.exitCode ?? 0); //((r) => r.error) || pre.some((r) => r.error) ? 1 : 0);
