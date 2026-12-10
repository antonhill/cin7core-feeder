#!/usr/bin/env node
// Replays supabase/migrations/*.sql into a fresh in-process PGlite DB (after the Supabase shim). Never touches a hosted DB.
// Usage: PGLITE_DIR=/scratch node scripts/newquip-db-rehearsal/bootstrap.mjs [--order bytewise|numeric] [--include-0095] [--out results/bootstrap.json] [--dump path.tgz]
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { newDb, bootstrap, objectCounts, objectNames, HERE } from './lib/pglite.mjs'

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : d }
const order = arg('--order', 'bytewise')
const exclude = process.argv.includes('--include-0095') ? [] : ['0095']
const out = resolve(arg('--out', resolve(HERE, `results/bootstrap-${order}${exclude.length ? '' : '-with0095'}.json`)))

const t0 = performance.now()
const db = await newDb()
const startMs = Math.round(performance.now() - t0)
const run = await bootstrap(db, { order, exclude, log: l => console.log(l) })
const counts = await objectCounts(db)
const names = await objectNames(db)
const totalMs = Math.round(performance.now() - t0)
const passed = run.results.filter(r => r.ok).length
const failed = run.results.filter(r => !r.ok)
const report = { order, excluded: exclude, pgVersion: (await db.query('show server_version')).rows[0].server_version, startMs, shimMs: run.shimMs, totalMs, migrations: run.results.length, passed, failed: failed.length, failures: failed, counts, names, results: run.results }
writeFileSync(out, JSON.stringify(report, null, 1))
console.log(`\n${passed}/${run.results.length} migrations passed (${failed.length} failed), total ${totalMs}ms`)
console.log(JSON.stringify(counts))
console.log('report ->', out)
process.exit(failed.length ? 1 : 0)
