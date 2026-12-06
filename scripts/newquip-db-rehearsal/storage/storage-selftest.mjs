#!/usr/bin/env node
// Tests storage-recovery.mjs against an in-memory fake. No network, no Supabase. node scripts/newquip-db-rehearsal/storage/storage-selftest.mjs
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { sha256, expectedObjects, auditStore, copyObjects, backupToDir, dirDriver, fakeStore, rewriteLogoUrl, DOC_BUCKET, LOGO_BUCKET } from './storage-recovery.mjs'

const ORG = '11111111-1111-4111-8111-111111111111'
let fails = 0
const check = (n, ok, d) => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${d ? ' :: ' + (typeof d === 'string' ? d : JSON.stringify(d)) : ''}`) }

// 12 synthetic PDFs + 1 logo in the "source project"
const src = fakeStore(), docs = []
for (let i = 1; i <= 12; i++) {
  const bytes = new Uint8Array(randomBytes(2048 + i * 100)); const path = `${ORG}/quote-${(i % 4) + 1}/r1-v${Math.ceil(i / 4)}.pdf`
  await src.upload(DOC_BUCKET, path, bytes); docs.push({ id: 'doc' + i, storage_path: path, content_hash: sha256(bytes), byte_size: bytes.length })
}
const logo = new Uint8Array(randomBytes(900)); await src.upload(LOGO_BUCKET, `${ORG}/logo.png`, logo)
const logoUrl = `https://oldref.supabase.co/storage/v1/object/public/org-logos/${ORG}/logo.png?v=123`
const expected = expectedObjects({ orgId: ORG, docs, logoUrl })
check('expected = 12 documents + 1 logo', expected.length === 13)
check('path outside org prefix is refused', (() => { try { expectedObjects({ orgId: ORG, docs: [{ ...docs[0], storage_path: 'other/x.pdf' }] }); return false } catch { return true } })())

// a) happy path
const dst = fakeStore()
const a = await auditStore(src, expected, { orgId: ORG }); check('audit of healthy source is clean', a.clean && a.ok.length === 13 && a.orphans.length === 0, { ok: a.ok.length })
const c1 = await copyObjects(src, dst, expected); check('copy of healthy source completes, all read-back verified', c1.complete && c1.copied.length === 13, { copied: c1.copied.length })
check('target audit clean after copy', (await auditStore(dst, expected, { orgId: ORG })).clean)
// b) idempotent re-run
const c2 = await copyObjects(src, dst, expected); check('re-run is idempotent (13 skipped identical, 0 copied)', c2.complete && c2.skippedIdentical.length === 13 && c2.copied.length === 0)
// c) corrupt source object is NOT copied (fail closed)
const src2 = fakeStore(); for (const e of expected) await src2.upload(e.bucket, e.path, await src.download(e.bucket, e.path))
const victim = docs[3].storage_path; const vb = await src2.download(DOC_BUCKET, victim); vb[10] ^= 0xff; await src2.remove(DOC_BUCKET, victim); await src2.upload(DOC_BUCKET, victim, vb)
const gone = docs[5].storage_path; await src2.remove(DOC_BUCKET, gone)
await src2.upload(DOC_BUCKET, `${ORG}/orphan/stray.pdf`, new Uint8Array([1, 2, 3]))
const a2 = await auditStore(src2, expected, { orgId: ORG })
check('audit detects 1 hash mismatch, 1 missing, 1 orphan', a2.hashMismatch.length === 1 && a2.missing.length === 1 && a2.orphans.length === 1 && !a2.clean, { hashMismatch: a2.hashMismatch.length, missing: a2.missing.length, orphans: a2.orphans })
const dst2 = fakeStore(); const c3 = await copyObjects(src2, dst2, expected)
check('corrupt + missing source objects are reported and NOT copied; the other 11 are', !c3.complete && c3.sourceCorrupt.length === 1 && c3.sourceMissing.length === 1 && c3.copied.length === 11 && !(await dst2.download(DOC_BUCKET, victim).catch(() => null)))
// d) truncated upload is caught by read-back
const dst3 = fakeStore({ truncateOnUpload: new Set([docs[0].storage_path]) }); const c4 = await copyObjects(src, dst3, expected)
check('truncated upload caught by read-back verification', !c4.complete && c4.verifyFailed.length === 1, c4.verifyFailed)
// e) a different object already at the target path is a conflict, never overwritten
const dst4 = fakeStore(); await dst4.upload(DOC_BUCKET, docs[1].storage_path, new Uint8Array([9, 9, 9]))
const c5 = await copyObjects(src, dst4, expected); check('pre-existing different object = conflict, untouched', c5.conflicts.length === 1 && (await dst4.download(DOC_BUCKET, docs[1].storage_path)).length === 3)
// f) upload failure mid-run throws, resume completes
const dst5 = fakeStore({ failUpload: new Set([docs[6].storage_path]) })
let threw = false; try { await copyObjects(src, dst5, expected) } catch { threw = true }
dst5._b.clear(); const partial = fakeStore(); for (const e of expected.slice(0, 6)) await partial.upload(e.bucket, e.path, await src.download(e.bucket, e.path))
const c6 = await copyObjects(src, partial, expected); check('upload failure throws; a resumed run skips done objects and completes', threw && c6.complete && c6.skippedIdentical.length === 6 && c6.copied.length === 7)
// g) offline backup -> restore into an empty store
const dir = mkdtempSync(join(tmpdir(), 'nq-storage-'))
const man = await backupToDir(src2, expected, dir)
check('backup manifest flags CORRUPT and MISSING, writes only OK files', man.filter(m => m.status === 'CORRUPT').length === 1 && man.filter(m => m.status === 'MISSING').length === 1 && man.filter(m => m.status === 'OK').length === 11)
const dir2 = mkdtempSync(join(tmpdir(), 'nq-storage-')); await backupToDir(src, expected, dir2)
const restored = fakeStore(); const c7 = await copyObjects(dirDriver(dir2), restored, expected)
check('restore from a clean offline backup reproduces all 13 objects, hashes verified', c7.complete && (await auditStore(restored, expected, { orgId: ORG })).clean)
rmSync(dir, { recursive: true }); rmSync(dir2, { recursive: true })
// h) logo URL rewrite
check('logo_url host rewritten, path + cache-bust preserved', rewriteLogoUrl(logoUrl, 'https://newref.supabase.co/') === `https://newref.supabase.co/storage/v1/object/public/org-logos/${ORG}/logo.png?v=123`)
console.log(fails ? `\n${fails} FAILED` : '\nALL STORAGE SELFTESTS PASSED'); process.exit(fails ? 1 : 0)
