#!/usr/bin/env node
// EXTENDED rehearsal (D7) on PGlite with SYNTHETIC data only. Touches no hosted system.
// Proves, on top of transfer/dry-run.mjs: identity+permission preservation, storage object+hash verification driven by DB rows,
// quotation/transaction integrity (frozen hashes, approval chain, claim arithmetic, immutability triggers), MFA re-enrolment list,
// measured migration + recovery (logical restore) times.
// Usage: PGLITE_DIR=... node scripts/newquip-db-rehearsal/integrity/extended-rehearsal.mjs [--scale 1] [--out results/extended-rehearsal.json]
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { newDb, bootstrap, HERE } from '../lib/pglite.mjs'
import { seedSynthetic, IDS, DEFAULT_VOLUMES } from '../transfer/synthetic-seed.mjs'
import { copyOrg, leakReport, tableChecksum } from '../transfer/copy-org.mjs'
import { sha256, expectedObjects, auditStore, copyObjects, fakeStore, rewriteLogoUrl, DOC_BUCKET, LOGO_BUCKET } from '../storage/storage-recovery.mjs'

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : d }
const scale = Number(arg('--scale', '1'))
const out = resolve(arg('--out', resolve(HERE, `results/extended-rehearsal${scale === 1 ? '' : '-x' + scale}.json`)))
const volumes = Object.fromEntries(Object.entries(DEFAULT_VOLUMES).map(([k, n]) => [k, n * scale]))
const R = { scale, checks: {}, timings: {}, counts: {} }
const t0 = () => performance.now(), since = t => Math.round(performance.now() - t)
const check = (name, ok, detail) => { R.checks[name] = { ok: !!ok, detail }; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`) }
const q = async (db, sql, p) => (await db.query(sql, p)).rows

const src = await newDb(), tgt = await newDb()
await bootstrap(src); await bootstrap(tgt)
await seedSynthetic(src, { volumes })

// ---- source decoration: MFA factors (some users enrolled), real storage objects tied to the document rows ----
await src.exec(`set session_replication_role = replica`)
for (const i of [1, 3]) await src.query(`insert into auth.mfa_factors (user_id,factor_type,status) values ($1,'totp','verified')`, [IDS.userA(i)])
const store = fakeStore()
const docs = await q(src, `select id, storage_path from newquip_quote_documents where org_id=$1 order by id`, [IDS.orgA])
for (const d of docs) {
  const path = `${IDS.orgA}/${d.id}/r1-v1.pdf`, bytes = new Uint8Array(randomBytes(4096))
  await store.upload(DOC_BUCKET, path, bytes)
  await src.query(`update newquip_quote_documents set storage_path=$2, content_hash=$3, byte_size=$4 where id=$1`, [d.id, path, sha256(bytes), bytes.length])
}
const logoBytes = new Uint8Array(randomBytes(900)); await store.upload(LOGO_BUCKET, `${IDS.orgA}/logo.png`, logoBytes)
await src.query(`update organizations set logo_url=$2 where id=$1`, [IDS.orgA, `https://oldref.supabase.co/storage/v1/object/public/org-logos/${IDS.orgA}/logo.png?v=1`])
await src.exec(`set session_replication_role = origin`)

// ---- identity plan A: users pre-created in target with SAME ids (what the Admin API createUser({id,...}) must do), NO sessions/mfa/password material ----
const members = await q(src, `select user_id from org_members where org_id=$1`, [IDS.orgA])
const tId = t0()
for (const m of members) {
  const u = (await q(src, `select email from auth.users where id=$1`, [m.user_id]))[0]
  await tgt.query(`insert into auth.users (id,email) values ($1,$2)`, [m.user_id, u.email]) // no encrypted_password: the app has no passwords
}
R.timings.createUsersMs = since(tId)

// ---- migration (measured) ----
const rep = await copyOrg(src, tgt, { orgId: IDS.orgA, withCacheSmall: true, authUsers: 'require' })
R.timings.migration = rep.timings; R.counts.rowsCopied = rep.totalRows
check('copy committed with every checksum matching (authUsers=require, ids pre-created)', rep.committed && rep.tables.every(t => t.checksum === 'match'), { rows: rep.totalRows, ms: rep.timings.totalMs })

// ---- 1. identity and permission preservation ----
const sIds = (await q(src, `select user_id::text from org_members where org_id=$1 order by 1`, [IDS.orgA])).map(r => r.user_id)
const tIds = (await q(tgt, `select id::text from auth.users order by 1`)).map(r => r.id)
check('identity: target auth.users ids == source org members ids (same UUIDs)', JSON.stringify(sIds) === JSON.stringify(tIds), { users: tIds.length })
const mm = async db => (await q(db, `select user_id::text, role from org_members where org_id=$1 order by 1`, [IDS.orgA]))
check('permissions: org_members role per user identical', JSON.stringify(await mm(src)) === JSON.stringify(await mm(tgt)))
const fr = async db => (await q(db, `select user_id::text, user_email, role from org_functional_roles where org_id=$1 order by 1,3`, [IDS.orgA]))
check('permissions: org_functional_roles identical (NewQuip Rep/Estimator/Manager assignments)', JSON.stringify(await fr(src)) === JSON.stringify(await fr(tgt)), { rows: (await fr(tgt)).length })
const dangling = await q(tgt, `select count(*)::int n from org_functional_roles r where not exists (select 1 from auth.users u where u.id=r.user_id)`)
check('permissions: every user_id referenced by a role resolves to an auth user', dangling[0].n === 0)
check('identity: no password hash, session or MFA material was transferred', (await q(tgt, `select count(*)::int n from auth.users where encrypted_password is not null`))[0].n === 0 && (await q(tgt, `select count(*)::int n from auth.mfa_factors`))[0].n === 0)
check('identity: super_admins NOT copied (platform privilege must be re-granted deliberately)', (await q(tgt, `select count(*)::int n from super_admins`))[0].n === 0)

// ---- 2. MFA re-enrolment procedure ----
const enrolledSrc = await q(src, `select count(distinct user_id)::int n from auth.mfa_factors where status='verified'`)
const mustEnrol = await q(tgt, `select u.email, m.role from org_members m join auth.users u on u.id=m.user_id where m.org_id=$1 and m.role in ('owner','admin') order by 1`, [IDS.orgA])
R.mfa = { sourceUsersWithVerifiedFactor: enrolledSrc[0].n, targetFactors: 0, forcedReenrolmentOwnersAdmins: mustEnrol.length, note: 'src/middleware.ts forces aal2 challenge only for users who HAVE a verified factor and forces enrolment for owners/admins of write-enabled orgs; copied users have none, so owners/admins are routed to /settings/security?mfa=required at first login. Other previously enrolled members are NOT forced: the cut-over runbook must list them (below) and ask them to re-enrol.' }
const previouslyEnrolledNotPrivileged = await q(src, `select count(*)::int n from auth.mfa_factors f join org_members m on m.user_id=f.user_id and m.org_id=$1 where f.status='verified' and m.role not in ('owner','admin')`, [IDS.orgA])
R.mfa.enrolledNonPrivilegedNeedingManualNotice = previouslyEnrolledNotPrivileged[0].n
check('MFA: re-enrolment list computed (owners/admins forced by middleware; enrolled non-privileged users listed for manual notice)', mustEnrol.length > 0, { forced: mustEnrol.length, manualNotice: R.mfa.enrolledNonPrivilegedNeedingManualNotice })

// ---- 3. storage object + hash verification driven by the DB ----
const orgRow = (await q(tgt, `select logo_url from organizations where id=$1`, [IDS.orgA]))[0]
const tdocs = await q(tgt, `select id, storage_path, content_hash, byte_size from newquip_quote_documents where org_id=$1`, [IDS.orgA])
const expected = expectedObjects({ orgId: IDS.orgA, docs: tdocs, logoUrl: orgRow.logo_url })
const dst = fakeStore()
const tS = t0()
const cp = await copyObjects(store, dst, expected)
R.timings.storageCopyMs = since(tS)
check('storage: every object named by the TARGET database copied, read-back hash verified', cp.complete && cp.copied.length === expected.length, { objects: expected.length })
const au = await auditStore(dst, expected, { orgId: IDS.orgA })
check('storage: target audit clean (hash+size vs DB, no orphans)', au.clean && au.orphans.length === 0)
const newUrl = rewriteLogoUrl(orgRow.logo_url, 'https://newref.supabase.co')
await tgt.query(`update organizations set logo_url=$2 where id=$1`, [IDS.orgA, newUrl])
check('storage: logo_url rewritten to the new project host', /^https:\/\/newref\.supabase\.co\/storage\/v1\/object\/public\/org-logos\//.test(newUrl))
// fault: corrupt one source object -> fail closed
const bad = tdocs[0].storage_path; await store.upload(DOC_BUCKET, bad, new Uint8Array(randomBytes(4096)), { upsert: true })
const cp2 = await copyObjects(store, fakeStore(), expected)
check('storage: a corrupted source object is refused (not laundered into the new project)', !cp2.complete && cp2.sourceCorrupt.length === 1)

// ---- 4. quotation / transaction integrity ----
for (const t of ['newquip_quotes', 'newquip_quote_documents', 'approval_requests', 'approval_events', 'project_claims', 'projects', 'project_stages']) {
  const s = await tableChecksum(src, t, 'org_id = $1', [IDS.orgA]), d = await tableChecksum(tgt, t, 'org_id = $1', [IDS.orgA])
  check(`integrity: ${t} row-by-row checksum identical`, s.ck === d.ck && s.n === d.n, { rows: d.n })
}
const eq = async (sql, label) => { const a = JSON.stringify(await q(src, sql, [IDS.orgA])), b = JSON.stringify(await q(tgt, sql, [IDS.orgA])); check(label, a === b, JSON.parse(b).length ? JSON.parse(b)[0] : 'no rows') }
await eq(`select count(*)::int requests, count(*) filter (where status='APPROVED')::int approved, sum(amount_cents)::bigint amount from approval_requests where org_id=$1`, 'integrity: approval totals (count, approved, amount) reconcile source = target')
await eq(`select request_id::text, count(*)::int n, md5(string_agg(action||actor_email||digest, '|' order by id)) h from approval_events where org_id=$1 group by request_id order by 1`, 'integrity: approval event history per request identical (append-only audit preserved)')
await eq(`select count(*)::int claims, sum(subtotal_cents+tax_cents-total_cents)::bigint arithmetic_gap, sum(total_cents)::bigint total from project_claims where org_id=$1`, 'integrity: claim arithmetic gap and totals identical (no financial drift)')
await eq(`select quote_ref, baseline_hash, content_hash from newquip_quote_documents where org_id=$1 order by quote_ref, version`, 'integrity: frozen quotation baseline hashes and document hashes identical')
let appendOnly = false; try { await tgt.exec(`update approval_events set action='VIEWED' where id=(select id from approval_events limit 1)`) } catch { appendOnly = true }
check('integrity: approval_events remains append-only in target (trigger live)', appendOnly)
const seqs = await q(tgt, `select count(*)::int n from pg_class where relkind='S' and relnamespace='public'::regnamespace`)
R.counts.publicSequencesInTarget = seqs[0].n
const leak = await leakReport(tgt, { orgId: IDS.orgA, forbiddenOrgIds: [IDS.orgB], canaries: ['ORGB-CANARY'] })
check('isolation: no other-organisation data in target', leak.clean, { orgScopedTables: leak.orgScopedTablesChecked })

// ---- 5. recovery measurement: logical restore of the NewQuip target into a brand-new database ----
const rst = await newDb(); const tb = t0(); await bootstrap(rst); R.timings.recoveryBootstrapMs = since(tb)
for (const m of members) { const u = (await q(tgt, `select email from auth.users where id=$1`, [m.user_id]))[0]; await rst.query(`insert into auth.users (id,email) values ($1,$2)`, [m.user_id, u.email]) }
const tr = t0(); const rrep = await copyOrg(tgt, rst, { orgId: IDS.orgA, withCacheSmall: true, authUsers: 'require' }); R.timings.recoveryCopyMs = since(tr)
R.timings.recoveryTotalMs = R.timings.recoveryBootstrapMs + R.timings.recoveryCopyMs
check('recovery: NewQuip database rebuilt from schema + logical copy of ITSELF, all checksums match', rrep.committed && rrep.tables.every(t => t.checksum === 'match'), { totalMs: R.timings.recoveryTotalMs, rows: rrep.totalRows })

R.allPassed = Object.values(R.checks).every(c => c.ok)
writeFileSync(out, JSON.stringify(R, null, 1))
console.log(`\nmigration ${rep.timings.totalMs} ms (${rep.totalRows} rows); recovery ${R.timings.recoveryTotalMs} ms; all passed: ${R.allPassed}`)
process.exit(R.allPassed ? 0 : 1)
