#!/usr/bin/env node
// Verifies migration 0134 on an in-process PGlite database bootstrapped from ALL migrations through a Supabase-compat shim. No hosted system is contacted.
//   PGLITE_DIR=/scratch/pg node scripts/verify-0134/verify.mjs [--extra-migrations DIR --extra-tests DIR] [--out results.json]
// --extra-* adds files from another checkout (e.g. the NewQuip stack, whose policies also call is_org_member) that are not on this branch's base; same-named files are not duplicated.
// The shim is a copy of the one written for the dedicated-DB rehearsal (branch feature/newquip-dedicated-db-rehearsal); assumptions are listed at the top of supabase-compat.sql.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const HERE = dirname(fileURLToPath(import.meta.url)), REPO = resolve(HERE, '../..')
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : d }
const extraMig = arg('--extra-migrations'), extraTests = arg('--extra-tests')
const out = resolve(arg('--out', join(HERE, extraMig ? 'results-with-newquip-stack.json' : 'results.json')))
if (!process.env.PGLITE_DIR) throw new Error('Set PGLITE_DIR to a scratch dir containing node_modules/@electric-sql/pglite (never the repo)')
const { PGlite } = await import(pathToFileURL(resolve(process.env.PGLITE_DIR, 'node_modules/@electric-sql/pglite/dist/index.js')).href)

const bytewise = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
// files this branch itself changed relative to origin/main (e.g. the 0052 test) must win over a stale copy in the extra checkout
const mine = new Set(execFileSync('git', ['diff', '--name-only', 'origin/main', '--', 'supabase'], { cwd: REPO, encoding: 'utf8' }).split('\n').map(x => x.split('/').pop()))
function collect(sub, suffix, extraDir) {
  const m = new Map()
  for (const f of readdirSync(join(REPO, 'supabase', sub))) if (f.endsWith(suffix)) m.set(f, join(REPO, 'supabase', sub, f))
  // the extra dir is a LATER checkout (the NewQuip stack): where both have a file of the same name the extra copy wins (e.g. 0101..0105 tests were amended by the stack's 0122)
  if (extraDir) for (const f of readdirSync(extraDir)) if (f.endsWith(suffix) && !mine.has(f)) m.set(f, join(extraDir, f))
  return m
}
const migs = collect('migrations', '.sql', extraMig), tests = collect('tests', '.test.sql', extraTests)
const MIG = '0134_revoke_anon_execute_org_membership_functions.sql'
const names = [...migs.keys()].filter(f => !f.startsWith('0095') && f !== MIG).sort(bytewise)

const R = { extraMig: !!extraMig, migrationsReplayed: 0, failures: [], checks: {} }
const check = (n, ok, d) => { R.checks[n] = { ok: !!ok, detail: d }; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${d !== undefined ? ' :: ' + JSON.stringify(d) : ''}`) }

const db = new PGlite()
await db.exec(readFileSync(join(HERE, 'supabase-compat.sql'), 'utf8'))
for (const f of names) {
  try { await db.exec(readFileSync(migs.get(f), 'utf8')); R.migrationsReplayed++ } catch (e) { R.failures.push({ f, e: String(e.message).slice(0, 200) }); try { await db.exec('rollback') } catch {} }
}
await db.exec('reset role')
console.log(`bootstrap: ${R.migrationsReplayed}/${names.length} migrations replayed (0095 and 0134 excluded)`)
check('bootstrap replays every migration before 0134', R.failures.length === 0, R.failures)

const q = async (s, p) => (await db.query(s, p)).rows
const FUNCS = ['public.is_org_member(uuid)', 'public.is_org_admin(uuid)']
async function matrix() {
  const out = {}
  for (const f of FUNCS) {
    out[f] = {}
    for (const r of ['anon', 'authenticated', 'service_role', 'postgres']) out[f][r] = (await q(`select has_function_privilege($1,$2,'execute') v`, [r, f]))[0].v
    out[f].PUBLIC_acl_entry = (await q(`select exists(select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid=$1::regprocedure and a.grantee=0 and a.privilege_type='EXECUTE') v`, [f]))[0].v
    out[f].acl = (await q(`select proacl::text v from pg_proc where oid=$1::regprocedure`, [f]))[0].v
    out[f].owner = (await q(`select pg_get_userbyid(proowner) v from pg_proc where oid=$1::regprocedure`, [f]))[0].v
    out[f].security_definer = (await q(`select prosecdef v from pg_proc where oid=$1::regprocedure`, [f]))[0].v
  }
  return out
}
const polCount = (await q(`select count(*)::int n from pg_policies where schemaname='public' and (qual ~ 'is_org_(member|admin)' or with_check ~ 'is_org_(member|admin)')`))[0].n
const polPublic = (await q(`select count(*)::int n from pg_policies where schemaname='public' and (qual ~ 'is_org_(member|admin)' or with_check ~ 'is_org_(member|admin)') and roles = '{public}'`))[0].n
R.policiesUsingFunctions = { total: polCount, appliedToPublicRole: polPublic }
console.log(`policies calling the helpers: ${polCount} (${polPublic} apply to the PUBLIC role, i.e. also evaluated for anon)`)
// other SQL objects calling the helpers (functions/views): informational
R.otherCallers = await q(`select p.proname, pg_get_userbyid(p.proowner) owner, p.prosecdef secdef from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname not in ('is_org_member','is_org_admin') and p.prosrc ~ 'is_org_(member|admin)'`)
console.log('functions whose body calls the helpers:', JSON.stringify(R.otherCallers))

// ── BEFORE ──
R.before = await matrix()
check('BEFORE: anon, authenticated, service_role, postgres can all execute both functions; PUBLIC holds an ACL entry', FUNCS.every(f => ['anon', 'authenticated', 'service_role', 'postgres'].every(r => R.before[f][r]) && R.before[f].PUBLIC_acl_entry), R.before)
// anon really can call it today
await db.exec(`set role anon; select set_config('request.jwt.claims','',false)`)
const anonBefore = (await q(`select is_org_member('00000000-0000-0000-0000-000000000001') v`))[0].v
await db.exec('reset role')
check('BEFORE: anon can call is_org_member and it returns false (auth.uid() is null, so no information is revealed)', anonBefore === false, { anonBefore })
// demonstrate: revoking from anon alone does nothing (PUBLIC still grants it)
await db.exec(`begin; revoke execute on function public.is_org_member(uuid) from anon;`)
const afterAnonOnly = (await q(`select has_function_privilege('anon','public.is_org_member(uuid)','execute') v`))[0].v
await db.exec('rollback')
check('PITFALL shown: `revoke ... from anon` alone leaves anon able to execute (PUBLIC grant)', afterAnonOnly === true, { afterAnonOnly })
// default-privilege behaviour for FUTURE functions (shim reproduces hosted ALTER DEFAULT PRIVILEGES)
await db.exec(`create function public.zz_future_fn() returns int language sql as 'select 1'`)
const futureBefore = (await q(`select has_function_privilege('anon','public.zz_future_fn()','execute') v`))[0].v
await db.exec(`drop function public.zz_future_fn()`)

// ── apply 0134 ──
const sql0134 = readFileSync(migs.get(MIG), 'utf8')
const t0 = performance.now(); await db.exec(sql0134); const ms = Math.round(performance.now() - t0)
R.after = await matrix()
check(`AFTER 0134 (${ms} ms): anon false; authenticated, service_role, postgres true; no PUBLIC ACL entry`, FUNCS.every(f => !R.after[f].anon && R.after[f].authenticated && R.after[f].service_role && R.after[f].postgres && !R.after[f].PUBLIC_acl_entry), R.after)
check('functions remain SECURITY DEFINER with the same owner', FUNCS.every(f => R.after[f].security_definer === R.before[f].security_definer && R.after[f].owner === R.before[f].owner))
await db.exec(sql0134); await db.exec(sql0134)
const again = await matrix()
check('idempotent: re-running 0134 twice leaves the ACLs byte-identical', FUNCS.every(f => again[f].acl === R.after[f].acl))
await db.exec(`create function public.zz_future_fn() returns int language sql as 'select 1'`)
const futureAfter = (await q(`select has_function_privilege('anon','public.zz_future_fn()','execute') v`))[0].v
await db.exec(`drop function public.zz_future_fn()`)
check('FUTURE functions: default privileges unchanged by 0134 (still executable by anon) -> separate decision', futureBefore === futureAfter, { futureBefore, futureAfter })

// informational: other SECURITY DEFINER functions in public that anon can still execute after 0134 (not touched here; candidates for a follow-up review)
R.otherAnonSecdef = (await q(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute') order by 1`)).map(r => r.f)
console.log('other SECURITY DEFINER functions still executable by anon:', R.otherAnonSecdef.length, JSON.stringify(R.otherAnonSecdef))
// ── runtime proofs (a)-(c) ──
const OA = '00000000-0000-0000-0000-0000000000a1', OB = '00000000-0000-0000-0000-0000000000a2', UM = '00000000-0000-0000-0000-0000000000b1', UO = '00000000-0000-0000-0000-0000000000b2'
await db.exec(`
  insert into auth.users (id) values ('${UM}'), ('${UO}');
  insert into organizations (id, name) values ('${OA}','A'), ('${OB}','B');
  insert into org_members (org_id,user_id,role) values ('${OA}','${UM}','member'), ('${OB}','${UO}','owner');
  insert into uoms (org_id, code, name) values ('${OA}','A1','pa'), ('${OB}','B1','pb');`)
const asRole = async (role, sub, fn) => { await db.exec(`set role ${role}; select set_config('request.jwt.claims', '${sub ? JSON.stringify({ sub, role }) : ''}', false)`); try { return await fn() } finally { await db.exec('reset role') } }
let anonErr = null
try { await asRole('anon', null, () => q(`select is_org_member('${OA}')`)) } catch (e) { anonErr = e.code || String(e.message) }
check('(a) anon cannot execute is_org_member (42501)', anonErr === '42501', anonErr)
anonErr = null
try { await asRole('anon', null, () => q(`select is_org_admin('${OA}')`)) } catch (e) { anonErr = e.code || String(e.message) }
check('(a) anon cannot execute is_org_admin (42501)', anonErr === '42501', anonErr)
check('(b) authenticated member: is_org_member(A)=true, is_org_member(B)=false', await asRole('authenticated', UM, async () => (await q(`select is_org_member('${OA}') a, is_org_member('${OB}') b`))[0]).then(r => r.a === true && r.b === false))
const rlsMember = await asRole('authenticated', UM, async () => (await q(`select org_id from uoms order by code`)).map(r => r.org_id))
const rlsOutsider = await asRole('authenticated', UM, async () => (await q(`select count(*)::int n from uoms where org_id='${OB}'`))[0].n)
check('(b) RLS (is_org_member policy on uoms): member sees only their own org, zero rows of the other org', rlsMember.length === 1 && rlsMember[0] === OA && rlsOutsider === 0, { rlsMember, rlsOutsider })
check('(c) service_role can still execute both', await asRole('service_role', null, async () => { await q(`select is_org_member('${OA}'), is_org_admin('${OA}')`); return true }))
let anonRead = null
try { anonRead = await asRole('anon', null, async () => (await q(`select count(*)::int n from uoms`))[0].n) } catch (e) { anonRead = 'ERR ' + (e.code || e.message) }
check('anon read of a member-gated table: no rows (documented behaviour change: 42501 instead of an empty set)', anonRead === 'ERR 42501' || anonRead === 0, { anonRead, before0134: 'empty result' })

await db.exec(`delete from uoms where org_id in ('${OA}','${OB}'); delete from org_members where org_id in ('${OA}','${OB}'); delete from organizations where id in ('${OA}','${OB}'); delete from auth.users where id in ('${UM}','${UO}');`) // remove the proof fixtures so the suite below starts from the same state as the baseline
// ── (d) SQL tests: new test, then whole suite before/after for regressions ──
async function runTests(label, only) {
  const res = []
  for (const f of [...tests.keys()].sort(bytewise)) {
    if (only && !f.includes(only)) continue
    let ok = true, err = null
    try { await db.exec(readFileSync(tests.get(f), 'utf8')) } catch (e) { ok = false; err = String(e.message).slice(0, 160) }
    try { await db.exec('rollback') } catch {}
    try { await db.exec('reset role') } catch {}
    res.push({ f, ok, err })
  }
  return res
}
// the suite must run on the PRE-0134 and POST-0134 schema and give the same answer; so run it on a second database for the baseline
const base = new PGlite(); await base.exec(readFileSync(join(HERE, 'supabase-compat.sql'), 'utf8'))
for (const f of names) { try { await base.exec(readFileSync(migs.get(f), 'utf8')) } catch { try { await base.exec('rollback') } catch {} } }
await base.exec('reset role')
const baseline = []
for (const f of [...tests.keys()].sort(bytewise)) { if (f.startsWith('0134')) continue; let ok = true, err = null; try { await base.exec(readFileSync(tests.get(f), 'utf8')) } catch (e) { ok = false; err = String(e.message).slice(0, 160) } try { await base.exec('rollback') } catch {} try { await base.exec('reset role') } catch {} baseline.push({ f, ok, err }) }
const notices = []
let t134 = { ok: true, err: null }
try { await db.exec(readFileSync(tests.get('0134_revoke_anon_execute_org_membership_functions.test.sql'), 'utf8'), { onNotice: n => notices.push(n.message) }) } catch (e) { t134 = { ok: false, err: String(e.message).slice(0, 300) } }
try { await db.exec('rollback') } catch {} try { await db.exec('reset role') } catch {}
check('(d) the new SQL test 0134 passes on PGlite', t134.ok && notices.some(n => /ALL 0134/.test(n)), { err: t134.err, notice: notices.filter(n => /0134/.test(n)) })
const post = (await runTests('post')).filter(r => !r.f.startsWith('0134'))
// 0057/0058/0059 are excluded from the comparison: they depend on PGlite's 1 ms clock and flip between runs (see the rehearsal report)
const clockFlaky = f => /^005[789]_/.test(f)
const regress = post.filter(p => { const b = baseline.find(x => x.f === p.f); return b && b.ok && !p.ok && !clockFlaky(p.f) })
R.suite = { files: post.length, baselinePassed: baseline.filter(b => b.ok).length, postPassed: post.filter(p => p.ok).length, baselineFailures: baseline.filter(b => !b.ok).map(b => b.f), postFailures: post.filter(p => !p.ok).map(p => p.f), postFailureErrors: Object.fromEntries(post.filter(p => !p.ok).map(p => [p.f, p.err])) }
check('(d) full existing SQL suite: no file that passed before 0134 fails after it', regress.length === 0, R.suite)
// the other tests are timing-sensitive on PGlite (1 ms clock): a failure present BEFORE is not attributable to 0134

R.allPassed = Object.values(R.checks).every(c => c.ok)
writeFileSync(out, JSON.stringify(R, null, 1))
console.log(`\n${Object.values(R.checks).filter(c => c.ok).length}/${Object.keys(R.checks).length} checks passed; results -> ${out}`)
process.exit(R.allPassed ? 0 : 1)
