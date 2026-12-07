#!/usr/bin/env node
// Self-test with throwaway random keys generated in-process (never printed) and the PGlite rehearsal schema. node credentials/selftest.mjs (needs PGLITE_DIR)
import { randomBytes, createCipheriv } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { newDb, bootstrap, HERE } from '../lib/pglite.mjs'
import { IDS } from '../transfer/synthetic-seed.mjs'
import { rotateCredentials, rotateOne } from './rotate-credentials.mjs'
let fails = 0; const R = {}
const check = (n, ok, d) => { R[n] = !!ok; if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${d ? ' :: ' + JSON.stringify(d) : ''}`) }
const k = () => randomBytes(32), enc = (txt, key) => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv), ct = Buffer.concat([c.update(txt, 'utf8'), c.final()]); return [iv, c.getAuthTag(), ct].map(b => b.toString('base64')).join('.') }
const OLD = k(), NEW = k(), OTHER = k()
const env = { OLD_ENCRYPTION_KEY: OLD.toString('base64'), NEW_ENCRYPTION_KEY: NEW.toString('base64') }
const db = await newDb(); await bootstrap(db)
await db.exec(`set session_replication_role = replica`)
await db.query(`insert into organizations (id,name) values ($1,'Synthetic')`, [IDS.orgA])
const A = '11111111-aaaa-4aaa-8aaa-000000000001', B = '11111111-aaaa-4aaa-8aaa-000000000002'
const secretA = 'synthetic-secret-A-' + randomBytes(6).toString('hex'), secretUat = 'synthetic-uat-' + randomBytes(6).toString('hex')
await db.query(`insert into cin7_instances (id,org_id,name,account_id,application_key_encrypted,application_key_encrypted_uat) values ($1,$2,'i1','a1',$3,$4),($5,$2,'i2','a2',$6,null)`, [A, IDS.orgA, enc(secretA, OLD), enc(secretUat, OLD), B, enc('another', OLD)])
const before = (await db.query(`select id::text, application_key_encrypted a, application_key_encrypted_uat u from cin7_instances order by 1`)).rows
const dec = async (stored, key) => { const { createDecipheriv } = await import('node:crypto'); const p = stored.split('.'); const d = createDecipheriv('aes-256-gcm', key, Buffer.from(p[0], 'base64')); d.setAuthTag(Buffer.from(p[1], 'base64')); return Buffer.concat([d.update(Buffer.from(p[2], 'base64')), d.final()]).toString() }

const dry = await rotateCredentials(db, { orgId: IDS.orgA, env })
check('dry run (default) reports 3 rotatable credentials, 1 empty, changes nothing', dry.counts.rotated === 3 && dry.counts.empty === 1 && JSON.stringify((await db.query(`select id::text, application_key_encrypted a, application_key_encrypted_uat u from cin7_instances order by 1`)).rows) === JSON.stringify(before), dry.counts)
const ap = await rotateCredentials(db, { orgId: IDS.orgA, env, apply: true })
const after = (await db.query(`select id::text, application_key_encrypted a, application_key_encrypted_uat u from cin7_instances order by 1`)).rows
check('apply rotates all 3 in one transaction', ap.counts.rotated === 3)
check('rotated values decrypt with the NEW key to the original plaintext', (await dec(after[0].a, NEW)) === secretA && (await dec(after[0].u, NEW)) === secretUat)
check('rotated values NO LONGER decrypt with the OLD key', await dec(after[0].a, OLD).then(() => false, () => true))
check('ciphertext re-randomised (new IV): differs from before', after[0].a !== before[0].a)
const again = await rotateCredentials(db, { orgId: IDS.orgA, env, apply: true })
check('idempotent: second run finds everything already under the new key', again.counts.alreadyNew === 3 && again.counts.rotated === 0)
// unreadable row aborts atomically
await db.query(`update cin7_instances set application_key_encrypted=$1 where id=$2`, [enc('x', OTHER), B])
const snap = JSON.stringify((await db.query(`select application_key_encrypted a from cin7_instances order by id`)).rows)
let aborted = false; try { await rotateCredentials(db, { orgId: IDS.orgA, env, apply: true }) } catch (e) { aborted = /neither key/.test(e.message) }
check('a credential readable with neither key aborts and leaves the database unchanged', aborted && JSON.stringify((await db.query(`select application_key_encrypted a from cin7_instances order by id`)).rows) === snap)
check('identical keys refused', await rotateCredentials(db, { orgId: IDS.orgA, env: { OLD_ENCRYPTION_KEY: env.OLD_ENCRYPTION_KEY, NEW_ENCRYPTION_KEY: env.OLD_ENCRYPTION_KEY } }).then(() => false, e => /identical/.test(e.message)))
check('wrong-length key refused without echoing it', await rotateCredentials(db, { orgId: IDS.orgA, env: { OLD_ENCRYPTION_KEY: 'AAAA', NEW_ENCRYPTION_KEY: env.NEW_ENCRYPTION_KEY } }).then(() => false, e => /32 bytes/.test(e.message) && !e.message.includes('AAAA')))
const blob = JSON.stringify([dry, ap, again]); 
check('reports contain no key material and no plaintext', ![env.OLD_ENCRYPTION_KEY, env.NEW_ENCRYPTION_KEY, secretA, secretUat].some(s => blob.includes(s)))
check('rotateOne never returns plaintext', !JSON.stringify(rotateOne(enc('zzz-plain', OLD), OLD, NEW)).includes('zzz-plain'))
writeFileSync(resolve(HERE, 'results/credential-rotation-selftest.json'), JSON.stringify({ allPassed: fails === 0, checks: R }, null, 1))
process.exit(fails ? 1 : 0)
