#!/usr/bin/env node
// Self-test of preflight.sql / postflight.sql on PGlite: preflight on a fresh shim DB (expects "empty"), postflight after replaying the manifest.
// Usage: PGLITE_DIR=/scratch/pg REHEARSAL_EXTRA_REF=none node scripts/newquip-uat-bootstrap/selftest-sql.mjs   (never touches a hosted DB)
import { readFileSync } from "node:fs";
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
for (const e of M.migrations) await db.query("insert into supabase_migrations.schema_migrations values ($1,$2)", [e.version, e.name]);
const post = await run(db, "postflight.sql");
console.log("\nPOSTFLIGHT after replay"); post.forEach((r) => console.log(JSON.stringify(r)));
process.exit(post.some((r) => r.error) || pre.some((r) => r.error) ? 1 : 0);
