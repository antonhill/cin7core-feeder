// Full-history check of the builder migrations on the REAL schema (every migration 0101-0140 replayed, then the pin guard exercised on the real newquip_quotes).
// Needs the rehearsal harness, which lives on branch feature/newquip-dedicated-db-rehearsal and resolves the repo from its own location, so copy it in (do not commit it):
//   cp -R <rehearsal worktree>/scripts/newquip-db-rehearsal scripts/newquip-db-rehearsal
//   PGLITE_DIR=<scratch with @electric-sql/pglite> REHEARSAL_EXTRA_REF=none node scripts/newquip-builder/full-history-check.mjs
import { newDb, bootstrap } from '../newquip-db-rehearsal/lib/pglite.mjs'
const db = await newDb(); await bootstrap(db, { order: 'bytewise', exclude: ['0095'], log: () => {} })
const q = async (s, p) => (await db.query(s, p)).rows
const org = (await q("insert into organizations(name) values ('Pin Check') returning id"))[0].id
const cols = await q("select column_name, is_nullable, column_default from information_schema.columns where table_name='newquip_quotes' and is_nullable='NO' and column_default is null")
console.log('required quote cols:', cols.map(c => c.column_name).join(','))
const tp = (await q("insert into newquip_quote_templates(org_id,key,name,created_by_email) values ($1,'tt','T','a') returning id", [org]))[0].id
const v = (await q("insert into newquip_quote_template_versions(org_id,template_id,version,definition,reason,created_by_email) values ($1,$2,1,'{}','r','a') returning id", [org, tp]))[0].id
await q("update newquip_quote_template_versions set status='REVIEW', submitted_at=now(), submitted_by_email='e' where id=$1", [v])
const rs = (await q("insert into newquip_rule_sets(org_id,key,name,created_by_email) values ($1,'rs','R','a') returning id", [org]))[0].id
const rv = (await q("insert into newquip_rule_versions(org_id,rule_set_id,version,rules,reason,created_by_email) values ($1,$2,1,'[{}]','r','a') returning id", [org, rs]))[0].id
await q("update newquip_rule_versions set status='PUBLISHED', content_hash=repeat('a',64), published_at=now(), published_by_email='m' where id=$1", [rv])
const refs = JSON.stringify({ ruleSet: { key: 'rs', versionId: rv, version: 1, contentHash: 'a'.repeat(64) }, items: [] })
await q("update newquip_quote_template_versions set status='PUBLISHED', approved_at=now(), approved_by_email='m', published_at=now(), published_by_email='m', content_hash=repeat('a',64), resolved_refs=$2::jsonb where id=$1", [v, refs])
const ins = (extra) => db.query(`insert into newquip_quotes(org_id, quote_ref ${extra ? ', template_version_id' : ''}) values ($1,'Q' ${extra ? ',$2' : ''}) returning id`, extra ? [org, v] : [org])
let id
try { id = (await ins(false)).rows[0].id; console.log('legacy quote insert OK') } catch (e) { console.log('legacy insert needs more cols:', e.message) }
if (id) {
  await q('update newquip_quotes set template_version_id=$2 where id=$1', [id, v]); console.log('pin OK')
  try { await q('update newquip_quotes set template_version_id=null where id=$1', [id]); console.log('FAIL: pin cleared') } catch (e) { console.log('clear refused:', e.message) }
}
const priv = await q("select has_table_privilege('anon','newquip_quote_template_versions','select') a, has_table_privilege('authenticated','newquip_product_versions','select') b")
console.log('client privileges', JSON.stringify(priv[0]))
