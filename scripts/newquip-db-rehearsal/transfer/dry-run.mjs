#!/usr/bin/env node
// End-to-end MEASURED DRY RUN of the org-copy on PGlite with SYNTHETIC data. Touches no hosted system.
// Usage: PGLITE_DIR=... node scripts/newquip-db-rehearsal/transfer/dry-run.mjs [--scale 1] [--out results/transfer-dry-run.json]
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { newDb, bootstrap, HERE } from '../lib/pglite.mjs'
import { seedSynthetic, IDS, CANARY, DEFAULT_VOLUMES } from './synthetic-seed.mjs'
import { copyOrg, leakReport } from './copy-org.mjs'

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : d }
const scale = Number(arg('--scale', '1'))
const out = resolve(arg('--out', resolve(HERE, `results/transfer-dry-run${scale === 1 ? '' : '-x' + scale}.json`)))
const volumes = Object.fromEntries(Object.entries(DEFAULT_VOLUMES).map(([k, n]) => [k, n * scale]))
const R = { scale, volumes, checks: {}, timings: {} }
const ms = async (label, fn) => { const t = performance.now(); const r = await fn(); R.timings[label] = Math.round(performance.now() - t); return r }
const check = (name, ok, detail) => { R.checks[name] = { ok: !!ok, detail }; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`) }
const count = async (db, t, where = '', p = []) => (await db.query(`select count(*)::int n from "${t}" ${where}`, p)).rows[0].n

const src = await newDb(), tgt = await newDb()
await ms('bootstrapSourceMs', () => bootstrap(src))
await ms('bootstrapTargetMs', () => bootstrap(tgt))
const seed = await ms('seedSourceMs', () => seedSynthetic(src, { volumes }))
R.seed = { hand: seed.hand, genericTablesSeeded: Object.keys(seed.generic).length, genericSkipped: seed.genericSkipped }
const srcOrgTables = (await src.query(`select c.relname t from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r' and exists(select 1 from pg_attribute a where a.attrelid=c.oid and a.attname='org_id')`)).rows.map(r => r.t)
R.sourceTotals = { orgA: 0, orgB: 0 }
for (const t of srcOrgTables) { R.sourceTotals.orgA += await count(src, t, 'where org_id=$1', [IDS.orgA]); R.sourceTotals.orgB += await count(src, t, 'where org_id=$1', [IDS.orgB]) }
console.log('source rows orgA/orgB (org_id tables):', R.sourceTotals, ' generic-seeded tables:', Object.keys(seed.generic).length, ' skipped:', Object.keys(seed.genericSkipped).length)

// positive control: the leak detector must see org B in the SOURCE
const ctl = await leakReport(src, { orgId: IDS.orgA, forbiddenOrgIds: [IDS.orgB], canaries: [CANARY] })
check('leak-detector positive control (source is dirty)', !ctl.clean && ctl.foreignOrgRows.length > 0 && ctl.canaryHits.length > 0, { foreignTables: ctl.foreignOrgRows.length, canaryTables: ctl.canaryHits.length })

// negative tests first (each must refuse / roll back and leave the target EMPTY)
const emptyTarget = async () => { let n = 0; for (const t of srcOrgTables) n += await count(tgt, t); n += await count(tgt, 'organizations'); return n }
try { await copyOrg(src, tgt, { orgId: IDS.orgA, withCacheSmall: true, authUsers: 'require' }); check('auth precondition blocks copy when users missing', false) }
catch (e) { check('auth precondition blocks copy when users missing', /auth precondition/.test(e.message) && await emptyTarget() === 0, e.message.slice(0, 90)) }
try { await copyOrg(src, tgt, { orgId: IDS.orgA, withCacheSmall: true, authUsers: 'copy-from-source', afterCopy: async d => { await d.exec(`set local session_replication_role = replica; update approval_requests set amount_cents = amount_cents + 1 where id = (select id from approval_requests limit 1)`) } }); check('tampered row is caught by checksum and rolled back', false) }
catch (e) { check('tampered row is caught by checksum and rolled back', /verification failed/.test(e.message) && await emptyTarget() === 0 && (await tgt.query('select count(*)::int n from auth.users')).rows[0].n === 0, e.message.slice(0, 110)) }
try { await copyOrg(src, tgt, { orgId: '33333333-3333-4333-8333-333333333333', authUsers: 'copy-from-source' }); check('unknown org refused', false) } catch (e) { check('unknown org refused', /not found/.test(e.message), e.message) }

// the real copy
let rep
try { rep = await ms('copyOrgTotalMs', () => copyOrg(src, tgt, { orgId: IDS.orgA, withCacheSmall: true, authUsers: 'copy-from-source' })) } catch (e) { console.error(e.report || e); R.fatal = String(e.message); writeFileSync(out, JSON.stringify(R, null, 1)); process.exit(1) }
R.copy = { committed: rep.committed, tables: rep.tables.length, totalRows: rep.totalRows, timings: rep.timings, cycles: rep.preflight.cycles, perTable: rep.tables }
check('copy committed with all checksums matching', rep.committed && rep.tables.every(t => t.checksum === 'match' && t.srcRows === t.tgtRows), { tables: rep.tables.length, rows: rep.totalRows })
check('no FK orphans in target', rep.orphans.length === 0, rep.orphans)
const leak = await leakReport(tgt, { orgId: IDS.orgA, forbiddenOrgIds: [IDS.orgB], canaries: [CANARY] })
R.leak = leak
check('LEAK TEST: no org B rows in any org-scoped table', leak.foreignOrgRows.length === 0, leak.orgScopedTablesChecked + ' org-scoped tables scanned')
check('LEAK TEST: org B id/canary text in NO table (text scan of every row)', leak.canaryHits.length === 0, leak.canaryHits)
check('LEAK TEST: only org A in organizations/org_members; no org-B-only auth users', leak.orgRows === 1 && leak.orgMembersOk && leak.authUsersOk, { extraAuthUsers: leak.extraAuthUsers })
const shared = (await tgt.query(`select count(*)::int n from auth.users where id=$1`, [IDS.userA(3)])).rows[0].n
check('shared user (member of A and B) copied exactly once, B membership NOT copied', shared === 1 && (await count(tgt, 'org_members', 'where org_id=$1', [IDS.orgB])) === 0)
const keyCopied = (await tgt.query(`select application_key_encrypted k, application_key_encrypted_uat u from cin7_instances where org_id=$1`, [IDS.orgA])).rows[0]
const keySrc = (await src.query(`select application_key_encrypted k, application_key_encrypted_uat u from cin7_instances where org_id=$1`, [IDS.orgA])).rows[0]
check('credential columns copied byte-identical as opaque ciphertext', keyCopied.k === keySrc.k && keyCopied.u === keySrc.u)
// triggers must still be live in the target after the copy (session_replication_role was local to the copy transaction)
let guardWorks = false
try { await tgt.exec(`update approval_events set action='VIEWED' where id=(select id from approval_events limit 1)`) } catch (e) { guardWorks = true }
check('immutability trigger still enforced in target after copy (approval_events append-only)', guardWorks)
check('session_replication_role back to origin', (await tgt.query(`show session_replication_role`)).rows[0].session_replication_role === 'origin')
// excluded/non-selected tables empty
const nonSelected = ['sales', 'purchases', 'products', 'push_jobs', 'scorecard_reviews'].map(async t => [t, await count(tgt, t)])
const ns = await Promise.all(nonSelected)
check('cache_large / excluded tables stay empty (re-sync / not migrated)', ns.filter(([t, n]) => t !== 'products' && n > 0).length === 0, Object.fromEntries(ns))
// rerun refuses
try { await copyOrg(src, tgt, { orgId: IDS.orgA, authUsers: 'copy-from-source' }); check('second run into populated target refused', false) } catch (e) { check('second run into populated target refused', /not empty/.test(e.message), e.message) }
// unclassified table forces a decision
await src.exec('create table zz_new_table (org_id uuid, a int)'); await tgt.exec('create table zz_new_table (org_id uuid, a int)')
const tgt2 = await newDb(); await bootstrap(tgt2); await tgt2.exec('create table zz_new_table (org_id uuid, a int)')
try { await copyOrg(src, tgt2, { orgId: IDS.orgA, authUsers: 'copy-from-source' }); check('unclassified new table blocks the copy', false) } catch (e) { check('unclassified new table blocks the copy', /unclassified/.test(e.message), e.message) }
await src.exec('drop table zz_new_table'); await tgt.exec('drop table zz_new_table')
// default tiers (no caches): customers must be absent
const tgt3 = await newDb(); await bootstrap(tgt3)
const rep3 = await copyOrg(src, tgt3, { orgId: IDS.orgA, authUsers: 'copy-from-source' })
check('default tiers copy committed; customers cache NOT copied (re-sync path)', rep3.committed && (await count(tgt3, 'customers')) === 0 && (await count(tgt3, 'projects')) === volumes.projects, { rows: rep3.totalRows, totalMs: rep3.timings.totalMs })
R.copyDefaultTiers = { totalRows: rep3.totalRows, timings: rep3.timings }

R.allPassed = Object.values(R.checks).every(c => c.ok)
writeFileSync(out, JSON.stringify(R, null, 1))
const key = ['approval_requests', 'approval_events', 'newquip_quotes', 'customers', 'project_claims', 'projects', 'org_functional_roles']
console.log('\nrows copied:', Object.fromEntries(rep.tables.filter(t => key.includes(t.table)).map(t => [t.table, t.rows])))
console.log(`total rows ${rep.totalRows} in ${rep.timings.totalMs} ms (copy ${rep.timings.copyMs}, verify ${rep.timings.verifyMs}); all checks passed: ${R.allPassed}`)
process.exit(R.allPassed ? 0 : 1)
