#!/usr/bin/env node
// LOCAL test of migrations 0135/0136 on an in-process PGlite database (never a hosted database, no credentials).
//   mkdir /tmp/pg && cd /tmp/pg && npm init -y && npm i @electric-sql/pglite && PGLITE_DIR=/tmp/pg node scripts/newquip-builder/db-test.mjs
// Uses a minimal stand-in for the one foundation the migrations need (organizations) and the Supabase roles. The full clean-bootstrap
// replay of the whole history is the rehearsal harness (feature/newquip-dedicated-db-rehearsal) and CI.
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
// verify-hosted.mjs passes a rolled-back sandbox on an already migrated database: the local stand-in setup is then skipped.
const hosted = globalThis.__hostedDb;
if (!hosted && !process.env.PGLITE_DIR) { console.error("Set PGLITE_DIR (a scratch dir with @electric-sql/pglite installed)"); process.exit(2); }
const db = hosted ?? new (await import(pathToFileURL(resolve(process.env.PGLITE_DIR, "node_modules/@electric-sql/pglite/dist/index.js")).href)).PGlite();
let passed = 0;
const ok = (c, l) => { if (!c) throw new Error("FAILED: " + l); passed++; console.log("  ok  " + l); };
const fails = async (sql, re, l, params) => { try { await db.query(sql, params); } catch (e) { ok(re.test(e.message), `${l} (${e.message.slice(0, 90)})`); return; } throw new Error("FAILED (no error): " + l); };
const sql = (n) => readFileSync(join(ROOT, "supabase/migrations", n), "utf8");
const H = "a".repeat(64);
let refSeq = 0;
/** Publishes a real rule set version (and optionally one product version) and returns the resolved_refs JSON text a template version must carry. */
async function realRefs(org, { product = false } = {}) {
  refSeq++;
  const rs = (await db.query("insert into newquip_rule_sets(org_id,key,name,created_by_email) values ($1,$2,'R','a@x') returning id", [org, "refrs" + refSeq])).rows[0].id;
  const rv = (await db.query("insert into newquip_rule_versions(org_id,rule_set_id,version,rules,reason,created_by_email) values ($1,$2,1,'[{}]','r','a@x') returning id", [org, rs])).rows[0].id;
  await db.query("update newquip_rule_versions set status='PUBLISHED', content_hash=$2, published_at=now(), published_by_email='m' where id=$1", [rv, H]);
  const refs = { ruleSet: { key: "r", versionId: rv, version: 1, contentHash: H }, items: [] };
  let pv = null;
  if (product) {
    const p = (await db.query("insert into newquip_products(org_id,key,name,kind,created_by_email) values ($1,$2,'P','ITEM','a@x') returning id", [org, "refpr" + refSeq])).rows[0].id;
    pv = (await db.query("insert into newquip_product_versions(org_id,product_id,version,components,reason,created_by_email) values ($1,$2,1,'[{}]','r','a@x') returning id", [org, p])).rows[0].id;
    await db.query("update newquip_product_versions set status='PUBLISHED', content_hash=$2, published_at=now(), published_by_email='m' where id=$1", [pv, H]);
    refs.items.push({ itemKey: "x", productKey: "p", versionId: pv, version: 1, contentHash: H });
  }
  return { json: JSON.stringify(refs), rv, pv };
}

if (!hosted) {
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
await db.exec("create table newquip_quotes (id uuid primary key default gen_random_uuid(), org_id uuid not null references organizations (id) on delete cascade, quote_ref text)"); // stand-in for 0102
await db.exec(sql("0137_newquip_quote_templates.sql"));
await db.exec(sql("0138_newquip_builder_revision_counter.sql"));
await db.exec(sql("0139_newquip_builder_review_hardening.sql"));
await db.exec(sql("0140_newquip_builder_publish_integrity.sql"));
ok(true, "0135 and 0136 apply on a clean database");
}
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

console.log("-- quote templates (0137)");
{
  const tp = (await db.query("insert into newquip_quote_templates(org_id,key,name,created_by_email) values ($1,'t1','T1','a@x') returning id", [o1])).rows[0].id;
  const tv = (ver, extra = "") => db.query(`insert into newquip_quote_template_versions(org_id,template_id,version,definition,reason,created_by_email${extra ? ",parent_version_id" : ""}) values ($1,$2,$3,'{"a":1}'::jsonb,'r','a@x'${extra ? ",$4" : ""}) returning id`, extra ? [o1, tp, ver, extra] : [o1, tp, ver]);
  const TV = "newquip_quote_template_versions";
  await fails(`insert into ${TV}(org_id,template_id,version,definition,reason,created_by_email) values ('${o2}','${tp}',1,'{}','r','a@x')`, /organisation/, "template version: cross-organisation refused");
  await fails(`insert into ${TV}(org_id,template_id,version,definition,reason,created_by_email) values ('${o1}','${tp}',2,'{}','r','a@x')`, /next version must be 1/, "template version: must be max+1");
  const v1 = (await tv(1)).rows[0].id;
  await db.query(`update ${TV} set definition='{"a":2}' where id=$1`, [v1]); ok(true, "template draft content can change");
  await fails(`update ${TV} set status='PUBLISHED', approved_at=now(), approved_by_email='m', published_at=now(), published_by_email='m', content_hash='${H}', resolved_refs='{}' where id='${v1}'`, /must be reviewed/, "DRAFT cannot skip review");
  await fails(`update ${TV} set status='REVIEW' where id='${v1}'`, /violates check|records who and when/, "submitting needs who and when");
  await db.query(`update ${TV} set status='REVIEW', submitted_at=now(), submitted_by_email='e@x' where id=$1`, [v1]); ok(true, "draft submits for review");
  await fails(`update ${TV} set definition='{"a":3}' where id='${v1}'`, /frozen while in review/, "content frozen in review");
  await db.query(`update ${TV} set status='DRAFT', submitted_at=null, submitted_by_email=null where id=$1`, [v1]); ok(true, "review returns to draft");
  await db.query(`update ${TV} set status='REVIEW', submitted_at=now(), submitted_by_email='e@x' where id=$1`, [v1]);
  await fails(`update ${TV} set status='PUBLISHED', published_at=now(), published_by_email='m' where id='${v1}'`, /violates check|publishing needs/, "publish without approval/hash/refs refused");
  const R0 = await realRefs(o1, { product: true });
  await db.query(`update ${TV} set status='PUBLISHED', approved_at=now(), approved_by_email='m@x', published_at=now(), published_by_email='m@x', content_hash=$2, resolved_refs=$3::jsonb where id=$1`, [v1, H, R0.json]); ok(true, "review approves and publishes");
  for (const [set, label] of [["definition='{}'", "definition"], ["resolved_refs='{}'", "resolved refs"], [`content_hash='${"c".repeat(64)}'`, "hash"], ["reason='x'", "reason"], ["approved_by_email='z'", "approver"], ["submitted_by_email='z'", "submitter"]])
    await fails(`update ${TV} set ${set} where id='${v1}'`, /immutable/, `published ${label} is immutable`);
  await fails(`update ${TV} set status='DRAFT', published_at=null where id='${v1}'`, /violates check|immutable/, "published cannot revert");
  await fails(`delete from ${TV} where id='${v1}'`, /never deleted/, "published template version cannot be deleted");
  // copy lineage
  const tp2 = (await db.query("insert into newquip_quote_templates(org_id,key,name,created_by_email) values ($1,'t2','T2','a@x') returning id", [o1])).rows[0].id;
  const cp = (await db.query(`insert into ${TV}(org_id,template_id,version,definition,reason,created_by_email,parent_version_id) values ($1,$2,1,'{"a":2}','copy of t1 v1','a@x',$3) returning id`, [o1, tp2, v1])).rows[0].id; ok(!!cp, "a copy records its source version");
  await fails(`update ${TV} set parent_version_id=null where id='${cp}'`, /lineage/, "lineage is immutable");
  const o3 = (await db.query("insert into organizations(name) values ('C') returning id")).rows[0].id;
  const tp3 = (await db.query("insert into newquip_quote_templates(org_id,key,name,created_by_email) values ($1,'t3','T3','a@x') returning id", [o3])).rows[0].id;
  await fails(`insert into ${TV}(org_id,template_id,version,definition,reason,created_by_email,parent_version_id) values ('${o3}','${tp3}',1,'{}','r','a@x','${v1}')`, /same organisation/, "cannot copy another organisation's version");
  // the pin on quotations
  const q = (await db.query("insert into newquip_quotes(org_id,quote_ref) values ($1,'Q1') returning id", [o1])).rows[0].id; ok(!!q, "a legacy quotation (no pin) is unaffected");
  await db.query("update newquip_quotes set quote_ref='Q1b' where id=$1", [q]); ok(true, "other quotation updates are unaffected by the pin guard");
  const draft2 = (await tv(2)).rows[0].id;
  await fails(`update newquip_quotes set template_version_id='${draft2}' where id='${q}'`, /PUBLISHED/, "a quotation cannot pin a draft version");
  await fails(`insert into newquip_quotes(org_id,quote_ref,template_version_id) values ('${o2}','Q2','${v1}')`, /another organisation|PUBLISHED/, "a quotation cannot pin another organisation's version");
  await db.query("update newquip_quotes set template_version_id=$2 where id=$1", [q, v1]); ok(true, "a legacy quotation can be pinned once to a published version");
  await fails(`update newquip_quotes set template_version_id=null where id='${q}'`, /never changes/, "the pin cannot be cleared");
  await db.query(`update ${TV} set status='RETIRED', retired_at=now() where id=$1`, [v1]); ok(true, "a pinned published version can be retired");
  await fails(`update newquip_quotes set template_version_id='${cp}' where id='${q}'`, /never changes/, "the pin cannot be moved");
  await fails(`delete from ${TV} where id='${v1}'`, /never deleted/, "a retired, pinned version cannot be deleted");
  const q2 = (await db.query("insert into newquip_quotes(org_id,quote_ref) values ($1,'Q9') returning id", [o1])).rows[0].id;
  await fails(`update newquip_quotes set template_version_id='${v1}' where id='${q2}'`, /PUBLISHED/, "a retired version cannot be pinned by a new quotation");
  for (const t of ["newquip_quote_templates", TV]) {
    ok((await db.query("select relrowsecurity from pg_class where relname=$1", [t])).rows[0].relrowsecurity, `${t}: RLS enabled`);
    for (const role of ["anon", "authenticated"]) ok(!(await db.query(`select has_table_privilege('${role}', $1, 'select,insert,update,delete,truncate') a`, [t])).rows[0].a, `${t}: ${role} has no privileges`);
  }
  for (const f of ["newquip_quote_template_versions_guard", "newquip_quote_templates_guard", "newquip_quotes_template_pin_guard"])
    ok(!(await db.query("select has_function_privilege('anon', p.oid, 'execute') a from pg_proc p where proname=$1", [f])).rows[0].a, `${f}: not executable by anon`);
}
console.log("-- revision counter (0138)");
{
  const pid = (await db.query("insert into newquip_products(org_id,key,name,kind,created_by_email) values ($1,'rv1','R','ITEM','a@x') returning id", [o1])).rows[0].id;
  const id = (await db.query("insert into newquip_product_versions(org_id,product_id,version,components,reason,created_by_email) values ($1,$2,1,'[]','r','a@x') returning id", [o1, pid])).rows[0].id;
  ok((await db.query("select rev from newquip_product_versions where id=$1", [id])).rows[0].rev === 1, "a new version starts at rev 1");
  await db.query("update newquip_product_versions set components='[{\"x\":1}]' where id=$1", [id]);
  await db.query("update newquip_product_versions set reason='r2' where id=$1", [id]);
  ok((await db.query("select rev from newquip_product_versions where id=$1", [id])).rows[0].rev === 3, "every update bumps rev");
  const r = await db.query("update newquip_product_versions set status='PUBLISHED', content_hash=$2, published_at=now(), published_by_email='m' where id=$1 and rev=$3 returning id", [id, H, 1]);
  ok(r.rows.length === 0, "a publish conditional on a stale rev updates nothing");
  const sid = (await db.query("insert into newquip_rule_sets(org_id,key,name,created_by_email) values ($1,'rv2','R','a@x') returning id", [o1])).rows[0].id;
  const rid = (await db.query("insert into newquip_rule_versions(org_id,rule_set_id,version,rules,reason,created_by_email) values ($1,$2,1,'[]','r','a@x') returning id", [o1, sid])).rows[0].id;
  await db.query("update newquip_rule_versions set reason='r2' where id=$1", [rid]);
  ok((await db.query("select rev from newquip_rule_versions where id=$1", [rid])).rows[0].rev === 2, "rule versions bump rev too");
}
console.log("-- review hardening (0139)");
{
  const TV = "newquip_quote_template_versions";
  const tp = (await db.query("insert into newquip_quote_templates(org_id,key,name,created_by_email) values ($1,'sod1','S','a@x') returning id", [o1])).rows[0].id;
  const mk = async (ver) => (await db.query(`insert into ${TV}(org_id,template_id,version,definition,reason,created_by_email) values ($1,$2,$3,'{}','r','a@x') returning id`, [o1, tp, ver])).rows[0].id;
  const R1 = await realRefs(o1);
  const pub = (id, approver, extra = "") => db.query(`update ${TV} set status='PUBLISHED', approved_at=now(), approved_by_email=$2, published_at=now(), published_by_email=$2, content_hash=$3, resolved_refs='${R1.json}'${extra} where id=$1`, [id, approver, H]);
  const v1 = await mk(1);
  await db.query(`update ${TV} set status='REVIEW', submitted_at=now(), submitted_by_email='m@x' where id=$1`, [v1]);
  // approve step is conditional on the rev that was read (stale-rev case)
  const rev = (await db.query(`select rev from ${TV} where id=$1`, [v1])).rows[0].rev;
  await db.query(`update ${TV} set status='DRAFT', submitted_at=null, submitted_by_email=null where id=$1`, [v1]);
  await db.query(`update ${TV} set definition='{"edited":1}' where id=$1`, [v1]);
  await db.query(`update ${TV} set status='REVIEW', submitted_at=now(), submitted_by_email='m@x' where id=$1`, [v1]);
  const stale = await db.query(`update ${TV} set status='PUBLISHED', approved_at=now(), approved_by_email='z@x', published_at=now(), published_by_email='z@x', content_hash=$2, resolved_refs='${R1.json}' where id=$1 and rev=$3 returning id`, [v1, H, rev]);
  ok(stale.rows.length === 0, "approve conditional on a stale rev (returned to draft, edited, resubmitted) updates nothing");
  await fails(`update ${TV} set status='PUBLISHED', approved_at=now(), approved_by_email='m@x', published_at=now(), published_by_email='m@x', content_hash='${H}', resolved_refs='${R1.json}' where id='${v1}'`, /someone other than the submitter/, "self-approval is refused by the database");
  await fails(`update ${TV} set status='PUBLISHED', approved_at=now(), approved_by_email='m@x', published_at=now(), published_by_email='m@x', content_hash='${H}', resolved_refs='${R1.json}', sod_override_reason='  ' where id='${v1}'`, /violates check/, "a blank override reason is refused");
  await pub(v1, "m@x", ", sod_override_reason='single-Manager organisation'"); ok(true, "self-approval with a recorded override reason is accepted");
  await fails(`update ${TV} set sod_override_reason=null where id='${v1}'`, /only be recorded when publishing|immutable/, "the override record cannot be edited afterwards");
  const v2 = await mk(2);
  await db.query(`update ${TV} set status='REVIEW', submitted_at=now(), submitted_by_email='e@x' where id=$1`, [v2]);
  await fails(`update ${TV} set sod_override_reason='sneaky' where id='${v2}'`, /only be recorded when publishing|illegal status change|frozen/, "the override cannot be set outside publishing");
  await pub(v2, "m@x"); ok(true, "a different approver publishes with no override");
  // orphan parents can be removed; parents with versions cannot
  const orphan = (await db.query("insert into newquip_quote_templates(org_id,key,name,created_by_email) values ($1,'orph1','O','a@x') returning id", [o1])).rows[0].id;
  await db.query("delete from newquip_quote_templates where id=$1", [orphan]); ok(true, "a template with no versions can be removed (orphan clean-up)");
  await fails(`delete from newquip_quote_templates where id='${tp}'`, /never deleted/, "a template with versions still cannot be deleted");
  const op = (await db.query("insert into newquip_products(org_id,key,name,kind,created_by_email) values ($1,'orph2','O','ITEM','a@x') returning id", [o1])).rows[0].id;
  await db.query("delete from newquip_products where id=$1", [op]); ok(true, "a product with no versions can be removed");
  const os = (await db.query("insert into newquip_rule_sets(org_id,key,name,created_by_email) values ($1,'orph3','O','a@x') returning id", [o1])).rows[0].id;
  await db.query("delete from newquip_rule_sets where id=$1", [os]); ok(true, "a rule set with no versions can be removed");
  ok(!(await db.query("select has_function_privilege('anon','newquip_quote_template_versions_sod_guard()','execute') a")).rows[0].a, "sod guard not executable by anon");
}
console.log("-- publish integrity (0140)");
{
  const TV = "newquip_quote_template_versions";
  const tp = (await db.query("insert into newquip_quote_templates(org_id,key,name,created_by_email) values ($1,'pi1','P','a@x') returning id", [o1])).rows[0].id;
  let ver = 0;
  const mk = async () => (await db.query(`insert into ${TV}(org_id,template_id,version,definition,reason,created_by_email) values ($1,$2,$3,'{}','r','a@x') returning id`, [o1, tp, ++ver])).rows[0].id;
  const review = async (id, by = "e@x") => db.query(`update ${TV} set status='REVIEW', submitted_at=now(), submitted_by_email=$2 where id=$1`, [id, by]);
  const publish = (id, refsJson, approver = "m@x", extra = "") => db.query(`update ${TV} set status='PUBLISHED', approved_at=now(), approved_by_email=$2, published_at=now(), published_by_email=$2, content_hash=$3, resolved_refs=$4::jsonb${extra} where id=$1`, [id, approver, H, refsJson]);
  const pubSql = (id, refsJson, approver = "m@x") => `update ${TV} set status='PUBLISHED', approved_at=now(), approved_by_email='${approver}', published_at=now(), published_by_email='${approver}', content_hash='${H}', resolved_refs='${refsJson}' where id='${id}'`;

  // SoD / override trigger on INSERT and on the draft -> review path
  await fails(`insert into ${TV}(org_id,template_id,version,definition,reason,created_by_email,sod_override_reason) values ('${o1}','${tp}',99,'{}','r','a@x','pre-set')`, /carries no self-approval override|next version/, "an insert cannot carry an override reason");
  const a = await mk();
  await fails(`update ${TV} set sod_override_reason='pre-set' where id='${a}'`, /only be recorded when publishing|must be empty/, "a draft cannot carry an override reason");
  await fails(`update ${TV} set status='REVIEW', submitted_at=now(), submitted_by_email='e@x', sod_override_reason='early' where id='${a}'`, /only be recorded when publishing|must be empty/, "draft -> review cannot carry an override reason");
  await review(a);
  await fails(`update ${TV} set sod_override_reason='early' where id='${a}'`, /illegal status|frozen|only be recorded|must be empty/, "a version in review cannot carry an override reason");

  // referenced versions must still be published, atomically checked at publish
  const good = await realRefs(o1, { product: true });
  const noRules = JSON.stringify({ ruleSet: null, items: [] });
  await fails(pubSql(a, noRules), /must name the rule set/, "publish refused when the references do not name a rule set");
  const bogus = JSON.parse(good.json); bogus.ruleSet.versionId = "00000000-0000-0000-0000-000000000000";
  await fails(pubSql(a, JSON.stringify(bogus)), /rule set version it resolved to is no longer published/, "publish refused when the referenced rule version does not exist");
  const wrongHash = JSON.parse(good.json); wrongHash.ruleSet.contentHash = "b".repeat(64);
  await fails(pubSql(a, JSON.stringify(wrongHash)), /no longer published \(or its content changed\)/, "publish refused when the recorded rule hash does not match");
  const other = (await db.query("insert into organizations(name) values ('PI-other') returning id")).rows[0].id;
  const foreign = await realRefs(other);
  await fails(pubSql(a, foreign.json), /rule set version it resolved to is no longer published/, "publish refused when the rule set belongs to another organisation");
  // retire the referenced rule version, then try to publish with refs resolved BEFORE the retirement
  await db.query("update newquip_rule_versions set status='RETIRED', retired_at=now() where id=$1", [good.rv]);
  await fails(pubSql(a, good.json), /rule set version it resolved to is no longer published/, "a rule version retired after resolution cannot be frozen");
  const good2 = await realRefs(o1, { product: true });
  await db.query("update newquip_product_versions set status='RETIRED', retired_at=now() where id=$1", [good2.pv]);
  await fails(pubSql(a, good2.json), /product version p it resolved to is no longer published/, "a product version retired after resolution cannot be frozen");
  const good3 = await realRefs(o1, { product: true });
  const badItemHash = JSON.parse(good3.json); badItemHash.items[0].contentHash = "c".repeat(64);
  await fails(pubSql(a, JSON.stringify(badItemHash)), /product version p it resolved to/, "publish refused when a recorded product hash does not match");
  await publish(a, good3.json); ok(true, "publish succeeds when every referenced version is still published with the recorded hash");
  // the row-share lock: while a transaction holds the check, a retire from another connection must wait (single-connection PGlite: assert the lock mode is taken instead)
  const b = await mk(); await review(b);
  const g4 = await realRefs(o1, { product: true });
  await db.exec("begin");
  await db.query(`update ${TV} set status='PUBLISHED', approved_at=now(), approved_by_email='m@x', published_at=now(), published_by_email='m@x', content_hash=$2, resolved_refs=$3::jsonb where id=$1`, [b, H, g4.json]);
  const locks = (await db.query("select count(*)::int n from pg_locks l join pg_class c on c.oid=l.relation where l.mode='RowShareLock' and c.relname in ('newquip_rule_versions','newquip_product_versions')")).rows[0].n;
  await db.exec("commit");
  // In the hosted sandbox one outer transaction already holds these locks, so the assertion would prove nothing there.
  if (!hosted) ok(locks >= 2, "publishing holds row-share locks on the referenced rule and product versions until commit");
  // override only on the publish transition, and untouched afterwards
  const c = await mk(); await review(c, "m@x");
  await fails(pubSql(c, (await realRefs(o1)).json, "m@x"), /someone other than the submitter/, "self-approval without an override is still refused");
  await publish(c, (await realRefs(o1)).json, "m@x", ", sod_override_reason='single Manager'"); ok(true, "self-approval with an override reason publishes");
  await db.query(`update ${TV} set status='RETIRED', retired_at=now() where id=$1`, [c]); ok(true, "a version published with an override can still be retired (override untouched)");
  ok((await db.query(`select sod_override_reason r from ${TV} where id=$1`, [c])).rows[0].r === "single Manager", "the override record survives retirement");
}
// org deletion cascades cleanly, including published history
await db.query("delete from organizations where id=$1", [o1]); ok(true, "deleting an organisation cascades through published history");
console.log(`\n${passed} checks passed`);
if (hosted) globalThis.__builderPassed = passed;
