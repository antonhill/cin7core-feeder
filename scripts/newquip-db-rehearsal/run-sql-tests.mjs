#!/usr/bin/env node
// Runs supabase/tests/*.test.sql against a freshly bootstrapped PGlite DB, one file at a time, in the same order CI uses
// (`for f in supabase/tests/*.test.sql`, shell glob = bytewise). Each file is transactional (begin ... rollback).
// Usage: PGLITE_DIR=... node scripts/newquip-db-rehearsal/run-sql-tests.mjs [--only substring] [--out file.json]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { newDb, bootstrap, REPO, HERE, extraFiles, EXTRA_REF } from './lib/pglite.mjs'

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : d }
const only = arg('--only', '')
// PGlite's clock_timestamp() has 1 ms resolution (verified: 2000/2000 consecutive calls equal), so tests 0057/0058/0059, which assert
// "a later clock_timestamp() is strictly greater", fail on PGlite for a clock reason only. --tick-patch inserts a 20 ms pg_sleep before
// the expiry statements in an IN-MEMORY copy of those 3 files (repo files untouched) to prove that is the only cause.
const tickPatch = process.argv.includes('--tick-patch')
const out = resolve(arg('--out', join(HERE, 'results/sql-tests.json')))
const db = await newDb()
const boot = await bootstrap(db, { order: 'bytewise', exclude: ['0095'] })
if (boot.results.some(r => !r.ok)) { console.error('bootstrap failed; aborting'); process.exit(2) }

const dir = join(REPO, 'supabase/tests')
const extraTests = extraFiles('supabase/tests', '.test.sql')
// A test the stack never touched but main updated (e.g. 0092's test after main's 0121) must be taken from main: the stack's copy is simply stale, and would fail against the
// combined schema for a reason unrelated to the stack. Detected by blob id: stack copy == merge-base copy AND main copy differs.
const g = a => { try { return execFileSync('git', a, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return null } }
const usedMain = []
if (EXTRA_REF) {
  const base = g(['merge-base', 'HEAD', EXTRA_REF])
  for (const f of readdirSync(join(REPO, 'supabase/tests'))) {
    if (!f.endsWith('.test.sql')) continue
    const rel = 'supabase/tests/' + f, mainBlob = g(['rev-parse', `${EXTRA_REF}:${rel}`]), baseBlob = base && g(['rev-parse', `${base}:${rel}`]), headBlob = g(['rev-parse', `HEAD:${rel}`])
    if (mainBlob && baseBlob && headBlob === baseBlob && mainBlob !== baseBlob) { extraTests.set(f, () => g(['show', `${EXTRA_REF}:${rel}`])); usedMain.push(f) }
  }
}
if (usedMain.length) console.log('using origin/main version of unmodified-by-stack tests:', usedMain.join(', '))
const files = [...new Set([...readdirSync(dir), ...extraTests.keys()])].filter(f => f.endsWith('.test.sql') && f.includes(only)).sort((a, b) => (a < b ? -1 : 1))
const results = []
for (const f of files) {
  let sql = extraTests.has(f) ? extraTests.get(f)() : readFileSync(join(dir, f), 'utf8')
  if (tickPatch && /^005[789]_/.test(f)) {
    sql = sql.replace(/^(\s*)(select \* into r1 from try_acquire_sync(?:_route)?_lock\([^;]*, 0\);)/gm, '$1perform pg_sleep(0.02);\n$1$2')
             .replace(/^(\s*)(update push_jobs set locked_at = clock_timestamp\(\)\s+where id = job and \(locked_at is null or locked_at < clock_timestamp\(\) - make_interval\(secs => 0\)\);)/gm, '$1perform pg_sleep(0.02);\n$1$2')
  }
  const notices = []
  const t = performance.now()
  let ok = true, error = null
  try { await db.exec(sql, { onNotice: n => notices.push(n.message) }) } catch (e) { ok = false; error = String(e.message || e).slice(0, 500) }
  // the file may have aborted mid-transaction or left a role set: clean up like a dropped psql session would
  try { await db.exec('rollback') } catch {}
  try { await db.exec('reset role') } catch {}
  const passedLine = notices.find(n => /PASSED/i.test(n)) || null
  const ms = Math.round(performance.now() - t)
  results.push({ file: f, ok, ms, error, passMessage: passedLine })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${f} ${ms}ms${passedLine ? ' [' + passedLine.slice(0, 70) + ']' : ''}${error ? ' :: ' + error.split('\n')[0] : ''}`)
}
const failed = results.filter(r => !r.ok)
writeFileSync(out, JSON.stringify({ total: results.length, passed: results.length - failed.length, failed: failed.length, results }, null, 1))
console.log(`\n${results.length - failed.length}/${results.length} test files passed, ${failed.length} failed`)
