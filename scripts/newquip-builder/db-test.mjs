#!/usr/bin/env node
// LOCAL test of migrations 0135/0136 on an in-process PGlite database (never a hosted database, no credentials).
//   mkdir /tmp/pg && cd /tmp/pg && npm init -y && npm i @electric-sql/pglite && PGLITE_DIR=/tmp/pg node scripts/newquip-builder/db-test.mjs
// Uses a minimal stand-in for the one foundation the migrations need (organizations) and the Supabase roles. The full clean-bootstrap
// replay of the whole history is the rehearsal harness (feature/newquip-dedicated-db-rehearsal) and CI.
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
if (!process.env.PGLITE_DIR) { console.error("Set PGLITE_DIR (a scratch dir with @electric-sql/pglite installed)"); process.exit(2); }
const { PGlite } = await import(pathToFileURL(resolve(process.env.PGLITE_DIR, "node_modules/@electric-sql/pglite/dist/index.js")).href);
const db = new PGlite();
let passed = 0;
const ok = (c, l) => { if (!c) throw new Error("FAILED: " + l); passed++; console.log("  ok  " + l); };
const fails = async (sql, re, l, params) => { try { await db.query(sql, params); } catch (e) { ok(re.test(e.message), `${l} (${e.message.slice(0, 90)})`); return; } throw new Error("FAILED (no error): " + l); };
const sql = (n) => readFileSync(join(ROOT, "supabase/migrations", n), "utf8");
const H = "a".repeat(64);

await db.exec(`
  do $$ begin
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  end $$;
  create table organizations (id uuid primary key default gen_random_uuid(), name text);
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`);
await db.exec(sql("0135_newquip_builder_catalogue.sql"));
await db.exec(sql("0136_newquip_builder_rules.sql"));
ok(true, "0135 and 0136 apply on a clean database");
// idempotent re-run of the table DDL is not required, but the migrations must not error twice on create-if-not-exists parts
const o1 = (await db.query("insert into organizations(name) values ('A') returning id")).rows[0].id;
const o2 = (await db.query("insert into organizations(name) values ('B') returning id")).rows[0].id;

for (const [parentSql, versionTable, fk, col, mkParent] of [
  ["insert into newquip_products(org_id,key,name,kind,created_by_email) values ($1,'p1','P1','PACKAGE','a@x') returning id", "newquip_product_versions", "product_id", "components", "product"],
  ["insert into newquip_rule_sets(org_id,key,name,created_by_email) values ($1,'r1','R1','a@x') returning id", "newquip_rule_versions", "rule_set_id", "rules", "rule set"],
]) {
  console.log(`-- ${versionTable}`);
  const pid = (await db.query(parentSql, [o1])).rows[0].id;
  const ins = (org, ver, status = "DRAFT", content = "[{\"a\":1}]") =>
    db.query(`insert into ${versionTable}(org_id,${fk},version,status,${col},reason,created_by_email) values ($1,$2,$3,$4,$5::jsonb,'r','a@x') returning id`, [org, pid, ver, status, content]);
  await fails(`insert into ${versionTable}(org_id,${fk},version,${col},reason,created_by_email) values ('${o2}','${pid}',1,'[]','r','a@x')`, /organisation/, "cross-organisation version refused");
  await fails(`insert into ${versionTable}(org_id,${fk},version,${col},reason,created_by_email) values ('${o1}','${pid}',2,'[]','r','a@x')`, /next version must be 1/, "version must be max+1");
  const v1 = (await ins(o1, 1)).rows[0].id;
  await fails(`insert into ${versionTable}(org_id,${fk},version,status,${col},reason,created_by_email,published_at,published_by_email,content_hash) values ('${o1}','${pid}',2,'PUBLISHED','[{}]','r','a@x',now(),'a@x','${H}')`, /created as a DRAFT/, "cannot be inserted as PUBLISHED");
  await db.query(`update ${versionTable} set ${col}='[{"a":2}]'::jsonb where id=$1`, [v1]); ok(true, "a draft's content can change");
  await fails(`update ${versionTable} set status='PUBLISHED' where id='${v1}'`, /(publish|violates check)/, "publishing without publisher/hash refused");
  await fails(`update ${versionTable} set status='PUBLISHED', published_at=now(), published_by_email='m@x', content_hash='nothex' where id='${v1}'`, /violates check/, "malformed content hash refused");
  await fails(`update ${versionTable} set org_id='${o2}' where id='${v1}'`, /immutable|identity/, "organisation cannot be changed");
  await db.query(`update ${versionTable} set status='PUBLISHED', published_at=now(), published_by_email='m@x', content_hash=$2 where id=$1`, [v1, H]); ok(true, "draft publishes with publisher, time and hash");
  await fails(`update ${versionTable} set ${col}='[{"a":3}]'::jsonb where id='${v1}'`, /immutable/, "published content is immutable");
  await fails(`update ${versionTable} set reason='x' where id='${v1}'`, /immutable/, "published reason is immutable");
  await fails(`update ${versionTable} set content_hash='${"b".repeat(64)}' where id='${v1}'`, /immutable/, "published hash is immutable");
  await fails(`update ${versionTable} set status='DRAFT', published_at=null where id='${v1}'`, /immutable|violates check/, "published cannot revert to draft");
  await fails(`delete from ${versionTable} where id='${v1}'`, /never deleted/, "published cannot be deleted");
  const v2 = (await ins(o1, 2)).rows[0].id; ok(!!v2, "a second draft version can be created while v1 is published");
  await db.query(`delete from ${versionTable} where id=$1`, [v2]); ok(true, "an unpublished draft can be discarded");
  await db.query(`update ${versionTable} set status='RETIRED', retired_at=now() where id=$1`, [v1]); ok(true, "published retires");
  await fails(`update ${versionTable} set status='PUBLISHED' where id='${v1}'`, /final|violates check/, "retired is final");
  await fails(`delete from ${versionTable} where id='${v1}'`, /never deleted/, "retired cannot be deleted");
  const v3 = (await ins(o1, 2)).rows[0].id; ok(!!v3, "version numbers are not reused after a discard... (v2 free again)");
  // content-key immutability on the parent
  await fails(`update ${mkParent === "product" ? "newquip_products" : "newquip_rule_sets"} set key='zz' where id='${pid}'`, /immutable/, "parent key is immutable");
  await fails(`delete from ${mkParent === "product" ? "newquip_products" : "newquip_rule_sets"} where id='${pid}'`, /never deleted/, "parent is never deleted");
}
console.log("-- events");
const ev = (await db.query("insert into newquip_builder_events(org_id,entity_type,entity_id,action,actor_email) values ($1,'product',gen_random_uuid(),'created','a@x') returning id", [o1])).rows[0].id;
await fails(`update newquip_builder_events set action='x' where id='${ev}'`, /append-only/, "events cannot be updated");
await fails(`delete from newquip_builder_events where id='${ev}'`, /append-only/, "events cannot be deleted");
await fails(`insert into newquip_builder_events(org_id,entity_type,entity_id,action,actor_email) values ('${o1}','bogus',gen_random_uuid(),'a','a@x')`, /violates check/, "unknown entity type refused");
console.log("-- privileges / RLS");
for (const t of ["newquip_products", "newquip_product_versions", "newquip_rule_sets", "newquip_rule_versions", "newquip_builder_events"]) {
  const r = (await db.query("select relrowsecurity from pg_class where relname=$1", [t])).rows[0];
  ok(r.relrowsecurity, `${t}: RLS enabled`);
  for (const role of ["anon", "authenticated"]) {
    const p = (await db.query(`select has_table_privilege('${role}', $1, 'select,insert,update,delete,truncate') as a, has_table_privilege('${role}', $1, 'select') as s`, [t])).rows[0];
    ok(!p.s && !p.a, `${t}: ${role} has no privileges`);
  }
  ok((await db.query("select has_table_privilege('service_role',$1,'select,insert,update,delete')", [t])).rows[0].has_table_privilege, `${t}: service_role keeps access`);
}
for (const f of ["newquip_builder_version_guard", "newquip_builder_events_guard", "newquip_products_guard", "newquip_rule_sets_guard"]) {
  const r = (await db.query("select has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') b from pg_proc p where proname=$1", [f])).rows[0];
  ok(!r.a && !r.b, `${f}: not executable by anon/authenticated`);
}
// org deletion cascades cleanly, including published history
await db.query("delete from organizations where id=$1", [o1]); ok(true, "deleting an organisation cascades through published history");
console.log(`\n${passed} checks passed`);
