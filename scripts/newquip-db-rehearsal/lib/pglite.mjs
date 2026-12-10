// Loader + helpers for the rehearsal tooling. PGlite is NOT a repo dependency: install it in a scratch dir and point
// PGLITE_DIR at that dir (the one containing node_modules/@electric-sql/pglite), e.g.
//   mkdir /tmp/pg && cd /tmp/pg && npm init -y && npm i @electric-sql/pglite && export PGLITE_DIR=/tmp/pg
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'

export const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const REPO = resolve(HERE, '..', '..')

export async function loadPGlite() {
  const dir = process.env.PGLITE_DIR
  if (!dir) throw new Error('Set PGLITE_DIR to a scratch directory where `npm i @electric-sql/pglite` was run (never the repo).')
  const entry = resolve(dir, 'node_modules/@electric-sql/pglite/dist/index.js')
  return import(pathToFileURL(entry).href)
}

export async function newDb(opts = {}) {
  const { PGlite } = await loadPGlite()
  return new PGlite(opts)
}

/**
 * The stack under rehearsal (PR #302 stack + 0130) and origin/main DIVERGED: main has 0121/0124/0125 (and tests) that the stack lacks, the stack has 0107-0130 NewQuip
 * migrations that main lacks. Production has applied both. To rehearse the schema production actually has, files that exist only on EXTRA_REF are replayed too
 * (read with `git show`, never checked out). Set REHEARSAL_EXTRA_REF=none to replay the working tree only.
 */
export const EXTRA_REF = process.env.REHEARSAL_EXTRA_REF === 'none' ? null : (process.env.REHEARSAL_EXTRA_REF || 'origin/main')
const git = args => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
export function extraFiles(subdir, suffix) {
  if (!EXTRA_REF) return new Map()
  const local = new Set(readdirSync(join(REPO, subdir)))
  const m = new Map()
  for (const f of git(['ls-tree', '--name-only', EXTRA_REF, subdir + '/']).split('\n').filter(Boolean).map(x => x.split('/').pop())) {
    if (f.endsWith(suffix) && !local.has(f)) m.set(f, () => git(['show', `${EXTRA_REF}:${subdir}/${f}`]))
  }
  return m
}
export function readMigration(f) {
  const p = join(REPO, 'supabase/migrations', f)
  try { return readFileSync(p, 'utf8') } catch { return extraFiles('supabase/migrations', '.sql').get(f)() }
}

/** Migration files in either 'bytewise' (what `sort`/Go Glob/the Supabase CLI produce) or 'numeric' (intended) order. */
export function listMigrations({ order = 'bytewise', exclude = [], dir = join(REPO, 'supabase/migrations') } = {}) {
  let files = readdirSync(dir).filter(f => f.endsWith('.sql'))
  for (const f of extraFiles('supabase/migrations', '.sql').keys()) files.push(f)
  if (order === 'bytewise') files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  else {
    // numeric: compare the leading digit run as a decimal string padded to 5, so 00461 -> 461 sorts after 0046 -> 46
    const key = f => { const m = f.match(/^(\d+)(_|\.)/); return [parseInt(m[1], 10), m[1].length, f] }
    files.sort((a, b) => { const A = key(a), B = key(b); return A[0] - B[0] || A[1] - B[1] || (A[2] < B[2] ? -1 : 1) })
  }
  return files.filter(f => !exclude.some(x => f.startsWith(x)))
}

export function sha256(s) { return createHash('sha256').update(s).digest('hex') }

/** Apply the shim then every migration. Returns per-migration results. Continues past failures (each file is atomic: a failed file rolls back). */
export async function bootstrap(db, { order = 'bytewise', exclude = ['0095'], log = () => {} } = {}) {
  const shim = readFileSync(join(HERE, 'shim/supabase-compat.sql'), 'utf8')
  const t0 = performance.now()
  await db.exec(shim)
  const shimMs = performance.now() - t0
  const results = []
  for (const f of listMigrations({ order, exclude })) {
    const sql = readMigration(f)
    const t = performance.now()
    let ok = true, error = null
    try { await db.exec(sql) } catch (e) { ok = false; error = String(e.message || e).slice(0, 600); try { await db.exec('rollback') } catch {} }
    const ms = Math.round(performance.now() - t)
    results.push({ file: f, ok, ms, error })
    log(`${ok ? 'PASS' : 'FAIL'} ${f} ${ms}ms${error ? ' :: ' + error : ''}`)
  }
  await db.exec('reset role')
  return { shimMs: Math.round(shimMs), results }
}

export async function objectCounts(db) {
  const q = async s => (await db.query(s)).rows
  const one = async s => Number((await q(s))[0].n)
  return {
    tables: await one(`select count(*) n from pg_tables where schemaname='public'`),
    views: await one(`select count(*) n from pg_views where schemaname='public'`),
    materialized_views: await one(`select count(*) n from pg_matviews where schemaname='public'`),
    functions: await one(`select count(*) n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind in ('f','p')`),
    policies: await one(`select count(*) n from pg_policies where schemaname='public'`),
    triggers: await one(`select count(*) n from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not t.tgisinternal`),
    indexes: await one(`select count(*) n from pg_indexes where schemaname='public'`),
    types_enum: await one(`select count(*) n from pg_type t join pg_namespace n on n.oid=t.typnamespace where n.nspname='public' and t.typtype='e'`),
    rls_enabled_tables: await one(`select count(*) n from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relrowsecurity`),
  }
}

export async function objectNames(db) {
  const q = async s => (await db.query(s)).rows.map(r => r.n)
  return {
    tables: await q(`select tablename n from pg_tables where schemaname='public' order by 1`),
    views: await q(`select viewname n from pg_views where schemaname='public' order by 1`),
    functions: await q(`select distinct p.proname n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind in ('f','p') order by 1`),
    policies: await q(`select tablename||'.'||policyname n from pg_policies where schemaname='public' order by 1`),
    triggers: await q(`select c.relname||'.'||t.tgname n from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not t.tgisinternal order by 1`),
  }
}
