#!/usr/bin/env node
// Diffs the public-schema object NAMES of the rehearsal database against a names file produced from the LIVE database by the owner (read-only SQL, run by a human with approval).
// This tool itself never connects to any database. Usage: node compare-names.mjs live-names.json [results/bootstrap-bytewise.json]
// live-names.json shape: { "tables": [...], "views": [...], "functions": [...], "policies": ["table.policy"], "triggers": ["table.trigger"] }
// Read-only SQL to produce it (run on production only with owner approval; each statement is a catalog SELECT):
//   select coalesce(json_agg(tablename order by 1),'[]') from pg_tables where schemaname='public';                         -- tables
//   select coalesce(json_agg(viewname order by 1),'[]') from pg_views where schemaname='public';                           -- views
//   select coalesce(json_agg(distinct p.proname order by p.proname),'[]') from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind in ('f','p');
//   select coalesce(json_agg(tablename||'.'||policyname order by 1),'[]') from pg_policies where schemaname='public';
//   select coalesce(json_agg(c.relname||'.'||t.tgname order by 1),'[]') from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not t.tgisinternal;
import { readFileSync } from 'node:fs'
const [live, reh = new URL('./results/bootstrap-bytewise.json', import.meta.url).pathname] = process.argv.slice(2)
if (!live) { console.error('usage: compare-names.mjs live-names.json [bootstrap-report.json]'); process.exit(2) }
const L = JSON.parse(readFileSync(live, 'utf8')), R = JSON.parse(readFileSync(reh, 'utf8')).names
let diff = 0
for (const k of ['tables', 'views', 'functions', 'policies', 'triggers']) {
  const l = new Set(L[k] ?? []), r = new Set(R[k] ?? [])
  const onlyLive = [...l].filter(x => !r.has(x)), onlyReh = [...r].filter(x => !l.has(x))
  diff += onlyLive.length + onlyReh.length
  console.log(`${k}: live ${l.size}, rehearsal ${r.size}, only-in-live ${onlyLive.length}${onlyLive.length ? ' ' + JSON.stringify(onlyLive) : ''}, only-in-rehearsal ${onlyReh.length}${onlyReh.length ? ' ' + JSON.stringify(onlyReh) : ''}`)
}
process.exit(diff ? 1 : 0)
