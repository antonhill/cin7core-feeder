// Controlled re-encryption of NewQuip's stored Cin7 credentials from the SHARED Toolbox ENCRYPTION_KEY to a NewQuip-ONLY key.
// Format = src/cin7/crypto.ts: AES-256-GCM, "iv.tag.ciphertext" (base64 parts), 32-byte key given as base64.
//
// SAFETY PROPERTIES (enforced by code and by credentials/selftest.mjs):
//  * Keys are read ONLY from environment variable NAMES supplied by the operator (default OLD_ENCRYPTION_KEY / NEW_ENCRYPTION_KEY); key values are never logged, written to a file, put in an Error message, or returned.
//  * Plaintext exists only inside rotateOne() in memory and is dropped (buffers zeroed) immediately after re-encryption. It is never returned, logged or stored.
//  * Every new ciphertext is decrypted back with the NEW key and compared (constant-time) to the plaintext before the row is eligible for write: a round-trip proof per row.
//  * Dry run is the default. A write requires apply=true and runs in ONE target transaction; any failure rolls everything back. Rows already under the new key (decrypt with old FAILS, with new SUCCEEDS) are skipped, so the job is idempotent/resumable.
//  * Reports contain only: row ids (uuid), column names, counts and outcome codes.
//  * Refuses to run if old and new key are identical (a "rotation" that changes nothing).
// The script operates on the NEWQUIP database after the data copy (columns are copied as opaque ciphertext first, see transfer/copy-org.mjs), never on the shared production database.
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto'

export const CREDENTIAL_COLUMNS = [ // every column holding Toolbox-key ciphertext (grep of src/cin7/credential-store.ts, migrations 0001 and 0128)
  { table: 'cin7_instances', idColumn: 'id', column: 'application_key_encrypted' },
  { table: 'cin7_instances', idColumn: 'id', column: 'application_key_encrypted_uat' },
]
const keyFrom = (b64, label) => {
  const k = Buffer.from(b64 || '', 'base64')
  if (k.length !== 32) throw new Error(`${label} key must decode to exactly 32 bytes`) // length only, never the value
  return k
}
function dec(stored, key) {
  const p = stored.split('.'); if (p.length !== 3) throw new Error('malformed')
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(p[0], 'base64')); d.setAuthTag(Buffer.from(p[1], 'base64'))
  return Buffer.concat([d.update(Buffer.from(p[2], 'base64')), d.final()])
}
function enc(plain, key) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv), ct = Buffer.concat([c.update(plain), c.final()])
  return [iv, c.getAuthTag(), ct].map(b => b.toString('base64')).join('.')
}
/** Returns {state:'rotated', value} | {state:'already-new'} | {state:'unreadable'}; plaintext never leaves this function. */
export function rotateOne(stored, oldKey, newKey) {
  let plain
  try { plain = dec(stored, oldKey) } catch {
    try { dec(stored, newKey).fill(0); return { state: 'already-new' } } catch { return { state: 'unreadable' } }
  }
  try {
    const value = enc(plain, newKey)
    const back = dec(value, newKey)
    const ok = back.length === plain.length && timingSafeEqual(back, plain); back.fill(0)
    return ok ? { state: 'rotated', value } : { state: 'unreadable' }
  } finally { plain.fill(0) }
}

/** db: { query(sql,params)->{rows}, exec(sql) }. Reads key material from env NAMES. */
export async function rotateCredentials(db, { orgId, apply = false, oldEnv = 'OLD_ENCRYPTION_KEY', newEnv = 'NEW_ENCRYPTION_KEY', env = process.env } = {}) {
  const oldB64 = env[oldEnv], newB64 = env[newEnv]
  if (!oldB64 || !newB64) throw new Error(`environment variables ${oldEnv} and ${newEnv} must both be set`)
  if (oldB64 === newB64) throw new Error('old and new key are identical; nothing to rotate')
  const oldKey = keyFrom(oldB64, 'old'), newKey = keyFrom(newB64, 'new')
  const report = { orgId, apply, rows: [], counts: { rotated: 0, alreadyNew: 0, unreadable: 0, empty: 0 } }
  await db.exec('begin')
  try {
    for (const c of CREDENTIAL_COLUMNS) {
      const rows = (await db.query(`select ${c.idColumn}::text id, ${c.column} v from ${c.table} where org_id=$1 order by 1`, [orgId])).rows
      for (const r of rows) {
        if (r.v == null || r.v === '') { report.counts.empty++; report.rows.push({ table: c.table, column: c.column, id: r.id, outcome: 'empty' }); continue }
        const o = rotateOne(r.v, oldKey, newKey)
        report.rows.push({ table: c.table, column: c.column, id: r.id, outcome: o.state })
        if (o.state === 'rotated') { report.counts.rotated++; if (apply) await db.query(`update ${c.table} set ${c.column}=$1 where ${c.idColumn}=$2::uuid and org_id=$3`, [o.value, r.id, orgId]) }
        else if (o.state === 'already-new') report.counts.alreadyNew++
        else report.counts.unreadable++
      }
    }
    if (report.counts.unreadable) throw new Error(`${report.counts.unreadable} credential(s) readable with neither key; transaction rolled back, nothing changed`)
    await db.exec(apply ? 'commit' : 'rollback')
  } catch (e) { await db.exec('rollback').catch(() => {}); report.error = e.message; const err = new Error(e.message); err.report = report; throw err }
  return report
}
