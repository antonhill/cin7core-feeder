// Off-site evidence backup, step 1 of 2 (PR9; docs/esign-production-release-plan.md §2.5).
// Reads esign_documents rows created at/after BACKUP_SINCE with the service role (read-only use),
// downloads each object from the private bucket, verifies byte size and SHA-256 against the row,
// and writes it under BACKUP_DIR/<storage_path> plus BACKUP_DIR/MANIFEST.sha256 in `sha256sum -c`
// format. Step 2 (the workflow) uploads BACKUP_DIR to the Object-Locked S3 bucket.
// Exit codes: 0 ok, 2 configuration, 3 source unreachable, 4 integrity mismatch (an alert: the
// evidence in Supabase no longer matches its recorded hash). Prints counts and paths only, never keys.
//
// Environment: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, BACKUP_DIR, BACKUP_SINCE (ISO; default epoch)
import { createHash } from "node:crypto";
import { mkdir, writeFile, appendFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const PAGE = 500;
const PATH_RE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/(?:original_pdf|signed_pdf|audit_log)\.pdf$/;

export async function runBackup(env, fetchImpl = fetch, log = console.log) {
  const base = (env.SUPABASE_URL ?? "").replace(/\/$/, "");
  const key = env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  const out = env.BACKUP_DIR ?? "";
  if (!/^https:\/\/[^/]+$/.test(base) && !/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) return { code: 2, error: "SUPABASE_URL must be an https origin" };
  if (key.length < 20) return { code: 2, error: "SUPABASE_SERVICE_ROLE_KEY missing" };
  if (!out) return { code: 2, error: "BACKUP_DIR missing" };
  const since = env.BACKUP_SINCE && !Number.isNaN(Date.parse(env.BACKUP_SINCE)) ? new Date(env.BACKUP_SINCE).toISOString() : "1970-01-01T00:00:00.000Z";
  const headers = { apikey: key, authorization: `Bearer ${key}` };
  const root = resolve(out);
  await mkdir(root, { recursive: true });
  const counts = { rows: 0, copied: 0, mismatched: 0, watermark: since };
  let offset = 0;
  for (;;) {
    const q = `${base}/rest/v1/esign_documents?select=storage_path,sha256,byte_size,created_at&created_at=gte.${encodeURIComponent(since)}&order=created_at.asc,storage_path.asc&limit=${PAGE}&offset=${offset}`;
    let res;
    try {
      res = await fetchImpl(q, { headers });
    } catch {
      return { code: 3, error: "rows: network error", counts };
    }
    if (!res.ok) return { code: 3, error: `rows: HTTP ${res.status}`, counts };
    const rows = await res.json();
    for (const r of rows) {
      counts.rows++;
      if (!PATH_RE.test(r.storage_path)) {
        counts.mismatched++;
        log(`MISMATCH unexpected path shape`);
        continue;
      }
      let obj;
      try {
        obj = await fetchImpl(`${base}/storage/v1/object/esign-documents/${r.storage_path}`, { headers });
      } catch {
        return { code: 3, error: "object: network error", counts };
      }
      if (!obj.ok) return { code: 3, error: `object: HTTP ${obj.status}`, counts };
      const bytes = Buffer.from(await obj.arrayBuffer());
      const sha = createHash("sha256").update(bytes).digest("hex");
      if (sha !== r.sha256 || bytes.length !== Number(r.byte_size)) {
        counts.mismatched++;
        log(`MISMATCH ${r.storage_path}`);
        continue;
      }
      const dest = resolve(root, r.storage_path);
      if (!dest.startsWith(root + sep)) return { code: 2, error: "path escapes BACKUP_DIR", counts };
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, bytes);
      await appendFile(join(root, "MANIFEST.sha256"), `${sha}  ${r.storage_path}\n`);
      counts.copied++;
      if (r.created_at > counts.watermark) counts.watermark = r.created_at;
    }
    if (rows.length < PAGE) break;
    offset += PAGE;
  }
  log(`esign backup: ${JSON.stringify(counts)}`);
  return { code: counts.mismatched > 0 ? 4 : 0, counts };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = await runBackup(process.env);
  if (r.error) console.error(`esign backup: ${r.error}`);
  if (r.counts) await writeFile(join(resolve(process.env.BACKUP_DIR ?? "."), "WATERMARK"), r.counts.watermark).catch(() => undefined);
  process.exit(r.code);
}
