// Storage copy + verify + restore logic for the NewQuip buckets. Pure logic against a StorageDriver interface so it can be tested with an in-memory fake
// (storage-selftest.mjs) and later pointed at real Supabase Storage REST with supabaseRestDriver (UNTESTED, never run: needs owner approval and real keys).
//
// Buckets used by the code (grep `.storage.from(` + migrations inserting into storage.buckets):
//   newquip-quote-documents  PRIVATE  objects at  <orgId>/<quoteId>/r<revision>-v<version>.pdf   integrity: newquip_quote_documents.content_hash (sha256 hex) + byte_size, re-verified on every read
//   org-logos                PUBLIC   objects at  <orgId>/logo.<ext>                              integrity: none recorded in DB; compared source-vs-copy by sha256. organizations.logo_url holds the FULL public URL incl. project ref -> must be rewritten.
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
export const DOC_BUCKET = 'newquip-quote-documents'
export const LOGO_BUCKET = 'org-logos'

/** What the database says must exist. docs: rows of newquip_quote_documents for ONE org. logoUrl: organizations.logo_url (may be null). */
export function expectedObjects({ orgId, docs, logoUrl }) {
  const out = docs.map(d => ({ bucket: DOC_BUCKET, path: d.storage_path, sha256: d.content_hash, size: d.byte_size, docId: d.id }))
  const bad = docs.filter(d => !d.storage_path.startsWith(orgId + '/'))
  if (bad.length) throw new Error(`document paths outside the org prefix: ${bad.map(b => b.storage_path).join(', ')}`)
  if (logoUrl) { const m = logoUrl.match(/\/object\/public\/org-logos\/([^?]+)/); if (m) out.push({ bucket: LOGO_BUCKET, path: decodeURIComponent(m[1]), sha256: null, size: null, docId: null }) }
  return out
}

async function listAll(drv, bucket, prefix) {
  // one level of `<org>/<quote>/` nesting for documents; the driver's list() is recursive by contract
  return drv.list(bucket, prefix)
}

/** Read-only: compare DB expectations with what a store actually holds. Never writes. */
export async function auditStore(drv, expected, { orgId }) {
  const rep = { ok: [], missing: [], hashMismatch: [], sizeMismatch: [], orphans: [] }
  for (const e of expected) {
    const bytes = await drv.download(e.bucket, e.path).catch(() => null)
    if (!bytes) { rep.missing.push(e.path); continue }
    if (e.sha256 && sha256(bytes) !== e.sha256) { rep.hashMismatch.push({ path: e.path, expected: e.sha256, actual: sha256(bytes) }); continue }
    if (e.size != null && bytes.length !== e.size) { rep.sizeMismatch.push({ path: e.path, expected: e.size, actual: bytes.length }); continue }
    rep.ok.push(e.path)
  }
  for (const b of [DOC_BUCKET, LOGO_BUCKET]) {
    const have = await listAll(drv, b, orgId + '/')
    const want = new Set(expected.filter(e => e.bucket === b).map(e => e.path))
    for (const p of have) if (!want.has(p)) rep.orphans.push(`${b}/${p}`)
  }
  rep.clean = !rep.missing.length && !rep.hashMismatch.length && !rep.sizeMismatch.length
  return rep
}

/**
 * Copy every expected object source -> target. FAILS CLOSED: an object whose source bytes do not match the DB hash is NOT copied and is reported
 * (never launder a corrupt file into the new project). Idempotent/resumable: an existing identical target object is skipped; an existing DIFFERENT one is
 * reported as a conflict and left untouched (upsert is never used for documents, they are immutable by design).
 */
export async function copyObjects(src, dst, expected) {
  const rep = { copied: [], skippedIdentical: [], sourceCorrupt: [], sourceMissing: [], conflicts: [], verifyFailed: [] }
  for (const e of expected) {
    const bytes = await src.download(e.bucket, e.path).catch(() => null)
    if (!bytes) { rep.sourceMissing.push(e.path); continue }
    const h = sha256(bytes)
    if (e.sha256 && h !== e.sha256) { rep.sourceCorrupt.push({ path: e.path, expected: e.sha256, actual: h }); continue }
    if (e.size != null && bytes.length !== e.size) { rep.sourceCorrupt.push({ path: e.path, expectedSize: e.size, actualSize: bytes.length }); continue }
    const existing = await dst.download(e.bucket, e.path).catch(() => null)
    if (existing) { if (sha256(existing) === h) rep.skippedIdentical.push(e.path); else rep.conflicts.push(e.path); continue }
    await dst.upload(e.bucket, e.path, bytes, { contentType: e.path.endsWith('.pdf') ? 'application/pdf' : undefined, upsert: false })
    const back = await dst.download(e.bucket, e.path).catch(() => null)   // read-back verification
    if (!back || sha256(back) !== h || back.length !== bytes.length) { rep.verifyFailed.push(e.path); continue }
    rep.copied.push(e.path)
  }
  rep.complete = !rep.sourceCorrupt.length && !rep.sourceMissing.length && !rep.conflicts.length && !rep.verifyFailed.length
  return rep
}

/** Backup to a local directory (offline copy) with a manifest; restore from it into any driver. Same fail-closed rules. */
export async function backupToDir(src, expected, dir) {
  const manifest = []
  for (const e of expected) {
    const bytes = await src.download(e.bucket, e.path).catch(() => null)
    if (!bytes) { manifest.push({ ...e, status: 'MISSING' }); continue }
    const h = sha256(bytes)
    const status = e.sha256 && h !== e.sha256 ? 'CORRUPT' : 'OK'
    if (status === 'OK') { const f = join(dir, e.bucket, e.path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, bytes) }
    manifest.push({ bucket: e.bucket, path: e.path, sha256: h, expectedSha256: e.sha256, size: bytes.length, status })
  }
  mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 1))
  return manifest
}
export function dirDriver(dir) {
  return { async download(bucket, path) { const f = join(dir, bucket, path); if (!existsSync(f)) throw new Error('missing'); return new Uint8Array(readFileSync(f)) }, async list() { return [] } }
}

/** In-memory fake of Supabase Storage (path -> bytes per bucket) with optional fault injection. */
export function fakeStore(faults = {}) {
  const b = new Map()
  const bucket = n => { if (!b.has(n)) b.set(n, new Map()); return b.get(n) }
  return {
    _b: b,
    async download(bn, p) { const o = bucket(bn).get(p); if (!o) throw new Error('Object not found'); return new Uint8Array(o) },
    async upload(bn, p, bytes, { upsert = false } = {}) {
      if (faults.failUpload?.has(p)) throw new Error('simulated upload failure')
      if (bucket(bn).has(p) && !upsert) throw new Error('The resource already exists')
      bucket(bn).set(p, faults.truncateOnUpload?.has(p) ? Uint8Array.from(bytes).slice(0, Math.max(1, bytes.length - 1)) : Uint8Array.from(bytes))
    },
    async list(bn, prefix) { return [...bucket(bn).keys()].filter(k => k.startsWith(prefix)) },
    async remove(bn, p) { bucket(bn).delete(p) },
  }
}

/** Real Supabase Storage REST driver. UNTESTED and NOT RUN in this rehearsal. Service-role key must come from the environment, never a file in the repo. */
export function supabaseRestDriver(projectUrl, serviceKey, fetchImpl = fetch) {
  const h = { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey }
  const enc = p => p.split('/').map(encodeURIComponent).join('/')
  return {
    async download(bucket, path) { const r = await fetchImpl(`${projectUrl}/storage/v1/object/${bucket}/${enc(path)}`, { headers: h }); if (!r.ok) throw new Error('download ' + r.status); return new Uint8Array(await r.arrayBuffer()) },
    async upload(bucket, path, bytes, { contentType = 'application/octet-stream', upsert = false } = {}) { const r = await fetchImpl(`${projectUrl}/storage/v1/object/${bucket}/${enc(path)}`, { method: 'POST', headers: { ...h, 'Content-Type': contentType, 'x-upsert': String(upsert) }, body: bytes }); if (!r.ok) throw new Error('upload ' + r.status + ' ' + await r.text()) },
    async list(bucket, prefix) { // recursive walk of folders
      const out = []; const walk = async pre => { for (let offset = 0; ; offset += 100) { const r = await fetchImpl(`${projectUrl}/storage/v1/object/list/${bucket}`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefix: pre, limit: 100, offset }) }); if (!r.ok) throw new Error('list ' + r.status); const items = await r.json(); for (const it of items) { if (it.id === null) await walk(pre + it.name + '/'); else out.push(pre + it.name) } if (items.length < 100) break } }
      await walk(prefix); return out
    },
  }
}

/** organizations.logo_url embeds the project ref; after the copy rewrite the host part only. Returns the new URL (cache-busting query preserved). */
export function rewriteLogoUrl(logoUrl, newProjectUrl) {
  if (!logoUrl) return logoUrl
  return logoUrl.replace(/^https:\/\/[^/]+\/storage\/v1\/object\/public\//, newProjectUrl.replace(/\/$/, '') + '/storage/v1/object/public/')
}
