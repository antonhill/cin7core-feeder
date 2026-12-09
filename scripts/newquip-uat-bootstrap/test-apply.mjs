#!/usr/bin/env node
// LOCAL test of apply-remaining.mjs and verify-hosted.mjs against PGlite served over the Postgres wire protocol. No hosted access.
//   PGLITE_DIR=/scratch NEWQUIP_PG_DIR=/scratch node test-apply.mjs      (npm i pg@8.23.1 @electric-sql/pglite @electric-sql/pglite-socket)
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, cpSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { REPO, loadSource, run } from "./apply-remaining.mjs";
import { verify } from "./verify-hosted.mjs";
import { connectionConfig, loadPg, REF, PRODUCTION_REF } from "./lib/target.mjs";

const load = (p) => import(pathToFileURL(resolve(process.env.PGLITE_DIR, "node_modules", p)).href);
const { PGlite } = await load("@electric-sql/pglite/dist/index.js");
const { PGLiteSocketServer } = await load("@electric-sql/pglite-socket/dist/index.js");
const { Client } = await loadPg();
const source = loadSource();
let passed = 0;
const ok = (c, label) => { if (!c) throw new Error("FAILED: " + label); passed++; console.log("  ok  " + label); };
const refuses = async (fn, re, label) => { try { await fn(); } catch (e) { return ok(re.test(e.message), `${label} (${e.message.slice(0, 100)})`); } throw new Error("FAILED (no error): " + label); };

const env = { PGHOST: `db.${REF}.supabase.co`, PGUSER: "postgres", PGPASSWORD: "x", PGSSLROOTCERT: import.meta.filename };
ok(connectionConfig(env).ssl.rejectUnauthorized, "test project accepted with certificate verification");
await refuses(() => connectionConfig({ ...env, PGHOST: `db.${PRODUCTION_REF}.supabase.co` }), /PRODUCTION/, "production host refused");
await refuses(() => connectionConfig({ ...env, DATABASE_URL: `postgres://x@db.${PRODUCTION_REF}.supabase.co` }), /PRODUCTION/, "production anywhere in config refused");
await refuses(() => connectionConfig({ ...env, PGHOST: "db.other.supabase.co" }), /not the test project/, "unknown project refused");
await refuses(() => connectionConfig({ ...env, PGPORT: "6543" }), /port/, "transaction pooler refused");

await refuses(() => connectionConfig({ ...env, PGOPTIONS: "-c session_replication_role=replica" }), /unset PGOPTIONS/, "PGOPTIONS refused");

const copy = mkdtempSync(join(tmpdir(), "nq-tamper-"));
mkdirSync(join(copy, "scripts/newquip-uat-bootstrap"), { recursive: true });
cpSync(join(REPO, "supabase/migrations"), join(copy, "supabase/migrations"), { recursive: true });
const manifest = JSON.parse(readFileSync(join(REPO, "scripts/newquip-uat-bootstrap/manifest.json"), "utf8"));
const victim = manifest.migrations[70], text = readFileSync(join(copy, "supabase/migrations", victim.file), "utf8") + "grant select on organizations to anon;\n";
writeFileSync(join(copy, "supabase/migrations", victim.file), text);
victim.sha256 = createHash("sha256").update(text).digest("hex");
writeFileSync(join(copy, "scripts/newquip-uat-bootstrap/manifest.json"), JSON.stringify(manifest));
await refuses(() => loadSource(copy), /entries differ/, "a migration edited together with its manifest checksum is refused");

async function target(port, applied) {
  const db = new PGlite();
  await db.exec(readFileSync(join(REPO, "scripts/newquip-db-rehearsal/shim/supabase-compat.sql"), "utf8"));
  await db.exec("create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text, created_by text, idempotency_key text unique, rollback text[])");
  for (const [i, m] of source.slice(0, applied).entries()) {
    await db.exec(m.sql);
    await db.query("insert into supabase_migrations.schema_migrations (version,name,statements,created_by) values ($1,$2,array[$3],'tester')", [String(20261207000001 + i), m.name, m.sql]);
  }
  await db.exec("reset all");
  const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 4 });
  await server.start();
  const connect = async () => { const c = new Client({ host: "127.0.0.1", port, user: "postgres", database: "postgres", ssl: false }); await c.connect(); return c; };
  return { db, server, connect };
}
const count = async (c) => (await c.query("select count(*)::int as n from supabase_migrations.schema_migrations")).rows[0].n;
const quiet = () => {};

const t = await target(55431, 65);
const client = await t.connect();
const base = { client, source, firstVersion: "20261207000001", log: quiet };
ok((await run({ ...base, execute: false })).remaining === 70 && (await count(client)) === 65, "dry run reports 70 remaining and writes nothing");
await refuses(() => run({ ...base, execute: true, firstVersion: "1" }), /wrong database/, "wrong ledger fingerprint refused");
await refuses(() => run({ ...base, execute: true, appliedBefore: 66 }), /at least 66/, "shorter ledger than expected refused");
const swapped = source.map((m, i) => (i === 3 ? { ...m, md5: "0".repeat(32) } : m));
await refuses(() => run({ ...base, source: swapped, execute: true }), /stored SQL differs/, "stored SQL differing from source refused");
const broken = source.map((m, i) => (i === 66 ? { ...m, sql: "create table zz_partial(a int); select 1/0;" } : m));
await refuses(() => run({ ...base, source: broken, execute: true }), /STOPPED at 67\/135/, "a failing migration stops the run");
ok((await count(client)) === 66, "only the migration before the failure is recorded");
ok((await client.query("select to_regclass('public.zz_partial') as t")).rows[0].t === null, "the failed migration left nothing behind");
const selfCommit = source.map((m, i) => (i === 66 ? { ...m, sql: "select 1; commit; begin;" } : m));
await refuses(() => run({ ...base, source: selfCommit, execute: true }), /ended its own transaction/, "a migration that commits by itself is detected");
ok((await count(client)) === 66, "it is not recorded");
await run({ ...base, execute: true });
ok((await count(client)) === 135, "resumes at the first unapplied migration and completes 135/135");
const rows = (await client.query("select version, name, statements[1] as sql, created_by from supabase_migrations.schema_migrations order by version")).rows;
ok(rows.every((r, i) => r.name === source[i].name && r.sql === source[i].sql && /^\d{14}$/.test(r.version) && r.created_by === "tester"), "ledger rows keep the apply_migration shape, byte-exact, in order");
ok((await run({ ...base, execute: true })).remaining === 0 && (await count(client)) === 135, "a second run applies nothing");
await client.end();

const opts = { connect: t.connect, source, firstVersion: "20261207000001", log: quiet };
const wrong = await verify({ ...opts, firstVersion: "1" });
ok(wrong.length === 1 && !wrong[0].ok, "verifier runs nothing else after a target mismatch");
const results = await verify(opts);
const failed = results.filter((r) => !r.ok);
for (const f of failed) console.log("  verify FAIL", f.id, JSON.stringify(f.detail).slice(0, 300));
console.log(`verify on local replay: ${results.length - failed.length}/${results.length}`);
// PGlite's 1 ms clock can fail the three lock-expiry tests; nothing else may fail.
ok(failed.every((f) => /^SQL 005[789]_/.test(f.id)), "verifier passes the clean replay apart from the known PGlite clock cases");
await t.db.exec(`create policy zz_open on storage.objects for all to anon using (true);
  grant execute on function amend_variation_schedule to anon;
  create policy zz_wide on uoms for select using (true);`);
const weak = (await verify(opts)).filter((r) => !r.ok).map((r) => r.id);
ok(weak.some((i) => i.startsWith("SEC policies")) && weak.some((i) => i.startsWith("SEC functions")), "weakened policies and function grants fail verification");
await t.server.stop();
console.log(`\n${passed} checks passed`);
process.exit(0);
