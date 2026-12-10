#!/usr/bin/env node
// Post-bootstrap verification of bsjxshhpsvdecwtevrer: ledger, schema, permissions, RLS, 0134, builder guards, SQL tests, no data left behind.
// Nothing is written until the ledger and environment checks pass; everything that writes then runs inside a transaction that is
// rolled back. Usage: node verify-hosted.mjs --sha <approved commit> [--out results.json]
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REF, connectionConfig, loadPg } from "./lib/target.mjs";
import { REPO, loadSource, checkLedger, checkEnvironment, checkApprovedCheckout, FIRST_VERSION, LOCK_KEY } from "./apply-remaining.mjs";
import { securitySnapshot } from "./lib/security-snapshot.mjs";

const HERE = join(REPO, "scripts/newquip-uat-bootstrap");
const json = (p) => JSON.parse(readFileSync(join(HERE, p), "utf8"));
const BUILDER_CHECKS = 142;
const EXPECTED_COUNTS = { tables: 121, views: 1, matviews: 0, functions: 137, policies: 56, triggers: 78, indexes: 278, enums: 14, rls: 121 };

const COUNTS = `select
 (select count(*) from pg_tables where schemaname='public')::int as tables,
 (select count(*) from pg_views where schemaname='public')::int as views,
 (select count(*) from pg_matviews where schemaname='public')::int as matviews,
 (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind in ('f','p'))::int as functions,
 (select count(*) from pg_policies where schemaname='public')::int as policies,
 (select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not t.tgisinternal)::int as triggers,
 (select count(*) from pg_indexes where schemaname='public')::int as indexes,
 (select count(*) from pg_type t join pg_namespace n on n.oid=t.typnamespace where n.nspname='public' and t.typtype='e')::int as enums,
 (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relrowsecurity)::int as rls`;
const NAMES = {
  tables: "select tablename n from pg_tables where schemaname='public'",
  views: "select viewname n from pg_views where schemaname='public'",
  functions: "select distinct p.proname n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind in ('f','p')",
  policies: "select tablename||'.'||policyname n from pg_policies where schemaname='public'",
  triggers: "select c.relname||'.'||t.tgname n from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not t.tgisinternal",
};
const HELPERS = `select p.oid::regprocedure::text as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer,
 has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
 has_function_privilege('service_role', p.oid, 'execute') as service_role, coalesce(p.proacl::text ~ '(^\\{|,)=X/', false) as public_entry
 from pg_proc p where p.oid in ('public.is_org_member(uuid)'::regprocedure, 'public.is_org_admin(uuid)'::regprocedure)`;
const DATA = `select t.table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', t.table_name), false, true, '')))[1]::text::int as n
 from information_schema.tables t where t.table_schema = 'public' and t.table_type = 'BASE TABLE'
 and (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', t.table_name), false, true, '')))[1]::text::int > 0`;

/** Presents one rolled-back transaction as the database db-test.mjs expects: each statement in a savepoint, its begin/commit ignored. */
function sandbox(client) {
  const guarded = async (text, params) => {
    await client.query("savepoint s");
    try {
      const result = await client.query(text, params);
      await client.query("release savepoint s");
      return result;
    } catch (error) {
      await client.query("rollback to savepoint s; release savepoint s");
      throw error;
    }
  };
  return { query: guarded, exec: async (text) => { if (!/^\s*(begin|commit)\s*;?\s*$/i.test(text)) await guarded(text); } };
}

export async function verify({ connect, source, firstVersion = FIRST_VERSION, log = console.log }) {
  const results = [];
  const check = (id, ok, detail) => { results.push({ id, ok, detail }); log(`${ok ? "PASS" : "FAIL"} ${id}${ok ? "" : " " + JSON.stringify(detail).slice(0, 600)}`); };
  const withClient = async (id, fn) => {
    const client = await connect();
    try { await fn(client); }
    catch (error) { check(id, false, `${error.code ?? ""} ${error.message}`.trim()); }
    finally { await client.query("rollback").catch(() => {}); await client.end().catch(() => {}); }
  };

  // Gate: wrong database, unexpected ledger or another executor stops everything before any write-capable step.
  const gate = await connect();
  try {
    if (!(await gate.query("select pg_try_advisory_lock(hashtext($1)) as ok", [LOCK_KEY])).rows[0].ok) throw new Error("another bootstrap executor holds the lock");
    await checkEnvironment(gate);
    await checkLedger(gate, source, { appliedBefore: source.length, firstVersion });
    check("V1 ledger identical to manifest", true);
  } catch (error) {
    check("V1 gate (nothing else was run)", false, error.message);
    await gate.end().catch(() => {});
    return results;
  }

  await withClient("catalogue", async (db) => {
    const rows = async (sql) => (await db.query(sql)).rows;
    await db.query("begin read only");
    const counts = (await rows(COUNTS))[0];
    check("V2 object counts", Object.entries(EXPECTED_COUNTS).every(([k, v]) => counts[k] === v), counts);
    const expected = json("expected-inventory.json").names;
    for (const [kind, sql] of Object.entries(NAMES)) {
      const live = new Set((await rows(sql)).map((r) => r.n)), want = new Set(expected[kind]);
      const extra = [...live].filter((x) => !want.has(x)), missing = [...want].filter((x) => !live.has(x));
      check(`V3 ${kind} names`, !extra.length && !missing.length, { extra, missing });
    }
    const noRls = await rows("select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and not c.relrowsecurity");
    check("V4 RLS on every public table", !noRls.length, noRls);
    const grants = await rows("select table_name, grantee, privilege_type from information_schema.role_table_grants where table_schema='public' and table_name like 'newquip\\_%' and grantee in ('anon','authenticated','PUBLIC')");
    check("V5 no client grants on newquip_* tables", !grants.length, grants.slice(0, 20));
    const helpers = await rows(HELPERS);
    check("V6 0134 helper privileges", helpers.length === 2 && helpers.every((h) => h.owner === "postgres" && h.definer && !h.anon && h.authenticated && h.service_role && !h.public_entry), helpers);
    const exec = await rows("select p.proname, r.rolname from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join (select rolname from pg_roles where rolname in ('anon','authenticated')) r where n.nspname='public' and p.proname ~ '^newquip_(builder_|products_|rule_sets_|quote_template|quotes_template_pin)' and has_function_privilege(r.rolname, p.oid, 'execute')");
    check("V7 builder functions not executable by client roles", !exec.length, exec);
    const buckets = await rows("select id, public from storage.buckets order by id");
    check("V8 storage buckets", JSON.stringify(buckets) === JSON.stringify([{ id: "newquip-quote-documents", public: false }, { id: "org-logos", public: true }]), buckets);
    const defs = Object.fromEntries((await rows("select p.oid::regprocedure::text as k, md5(pg_get_functiondef(p.oid)) as v from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind in ('f','p')")).map((r) => [r.k, r.v]));
    const wantDefs = json("expected-fndefs.json");
    const differ = Object.keys({ ...wantDefs, ...defs }).filter((k) => wantDefs[k] !== defs[k]);
    check("V9 function definitions", !differ.length, differ);
    const live = await securitySnapshot(db), wanted = json("expected-security.json");
    for (const [kind, lines] of Object.entries(wanted)) {
      const extra = live[kind].filter((l) => !lines.includes(l)), missing = lines.filter((l) => !live[kind].includes(l));
      check(`SEC ${kind} match the reviewed replay`, !extra.length && !missing.length, { extra: extra.slice(0, 15), missing: missing.slice(0, 15), extraCount: extra.length, missingCount: missing.length });
    }
  });

  await withClient("V6 anon call refused", async (db) => {
    await db.query("begin");
    await db.query("set local role anon");
    let code = null;
    try { await db.query("select public.is_org_member(gen_random_uuid())"); } catch (error) { code = error.code; }
    check("V6 anon call refused", code === "42501", code);
  });

  await withClient("0134 rollback rehearsal", async (db) => {
    const file = readdirSync(join(REPO, "supabase/rollback")).find((f) => f.startsWith("0134_"));
    await db.query("begin");
    await db.query(readFileSync(join(REPO, "supabase/rollback", file), "utf8"));
    const helpers = (await db.query(HELPERS)).rows;
    check("0134 rollback restores anon execute (then rolled back)", helpers.every((h) => h.anon), helpers);
  });

  for (const file of readdirSync(join(REPO, "supabase/tests")).filter((f) => f.endsWith(".test.sql")).sort()) {
    await withClient(`SQL ${file}`, async (db) => {
      let sql = readFileSync(join(REPO, "supabase/tests", file), "utf8");
      if (/^\s*commit\b/im.test(sql)) throw new Error("test file commits: not run");
      // 0076 silently skips on a database with no users: give it one inside its own rolled-back transaction.
      if (file.startsWith("0076_")) sql = sql.replace(/^begin;$/m, "begin;\ninsert into auth.users (id, email) values (gen_random_uuid(), 'verify-0076@example.invalid');");
      const skipped = [];
      db.on("notice", (n) => { if (/skipping \(/i.test(n.message)) skipped.push(n.message); });
      if (!/^\s*begin\s*;/im.test(sql)) await db.query("begin read only");
      await db.query(sql);
      check(`SQL ${file}`, !skipped.length, skipped);
    });
  }

  await withClient("builder DML guards", async (db) => {
    await db.query("begin");
    await db.query("set local lock_timeout = '15s'");
    globalThis.__hostedDb = sandbox(db);
    try { await import(`${pathToFileURL(join(REPO, "scripts/newquip-builder/db-test.mjs")).href}?hosted=${Date.now()}`); check("builder DML guards", globalThis.__builderPassed === BUILDER_CHECKS, globalThis.__builderPassed); }
    finally { delete globalThis.__hostedDb; delete globalThis.__builderPassed; }
  });

  await withClient("V8 no data", async (db) => {
    await db.query("begin read only");
    const data = (await db.query(DATA)).rows;
    const other = (await db.query("select (select count(*) from auth.users)::int as users, (select count(*) from storage.objects)::int as objects")).rows[0];
    check("V8 no data after all tests", !data.length && other.users === 0 && other.objects === 0, { data, ...other });
  });
  await gate.end().catch(() => {});
  return results;
}

async function main() {
  const args = checkApprovedCheckout(process.argv.slice(2));
  const out = args.indexOf("--out");
  if (args.length && !(out === 0 && args.length === 2)) throw new Error("usage: verify-hosted.mjs --sha <approved> [--out results.json]");
  const config = connectionConfig();
  const { Client } = await loadPg();
  console.log(`target: ${REF}`);
  const results = await verify({ source: loadSource(), connect: async () => { const c = new Client(config); await c.connect(); return c; } });
  if (out > -1) writeFileSync(args[out + 1], JSON.stringify(results, null, 1));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exit(1); });
}
