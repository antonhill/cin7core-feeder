#!/usr/bin/env node
// Fails (exit 1) on ANY drift between manifest.json and the migration files on disk: added, removed, renamed, reordered or edited files,
// a wrong digest, 0095 present in the apply list, or 0134-0140 not present exactly once. Read-only. Use before and during the bootstrap.
import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const M = JSON.parse(readFileSync(join(HERE, "manifest.json"), "utf8"));
const sha = (b) => createHash("sha256").update(b).digest("hex");
const problems = [];
const excluded = new Set(M.excluded.map((e) => e.file));
const warnings = [];
const allOnDisk = readdirSync(join(ROOT, "supabase/migrations")).filter((f) => f.endsWith(".sql"));
for (const f of allOnDisk.filter((f) => f.startsWith("0095_"))) {
  if (excluded.has(f)) warnings.push(`WARNING: ${f} is present on disk and is DELIBERATELY EXCLUDED from the apply list (other-customer seed data). The target ledger will have no 0095 entry.`);
  else problems.push(`${f} is on disk but is not declared in manifest.excluded: it would be silently dropped or applied`);
}
const disk = readdirSync(join(ROOT, "supabase/migrations")).filter((f) => f.endsWith(".sql")).sort().filter((f) => !excluded.has(f));
const listed = M.migrations.map((e) => e.file);
if (disk.length !== listed.length) problems.push(`count: disk ${disk.length} vs manifest ${listed.length}`);
disk.forEach((f, i) => { if (listed[i] !== f) problems.push(`order/name mismatch at position ${i + 1}: disk ${f} vs manifest ${listed[i]}`); });
for (const e of M.migrations) {
  let h; try { h = sha(readFileSync(join(ROOT, "supabase/migrations", e.file))); } catch { problems.push("missing file " + e.file); continue; }
  if (h !== e.sha256) problems.push(`checksum drift: ${e.file}`);
  if (e.file.startsWith("0095_")) problems.push("0095 must not be in the apply list");
}
const digest = sha(M.migrations.map((e) => `${e.version}\t${e.name}\t${e.sha256}\n`).join(""));
if (digest !== M.digestSha256) problems.push("manifest digest does not match its own entries");
for (const v of ["0134", "0135", "0136", "0137", "0138", "0139", "0140"]) {
  const c = M.migrations.filter((e) => e.version === v).length;
  if (c !== 1) problems.push(`migration ${v} present ${c} times`);
}
// batches must cover the apply list exactly once, in order, in groups of batchSize, with consistent expected counts/names
{
  const flat = (M.batches ?? []).flatMap((b) => b.files);
  if (flat.length !== listed.length || flat.some((f, i) => f !== listed[i])) problems.push("batches do not cover the apply list exactly once in order");
  let n = 0;
  for (const b of M.batches ?? []) {
    if (b.expectedCountBefore !== n) problems.push(`batch ${b.batch}: expectedCountBefore ${b.expectedCountBefore} != ${n}`);
    n += b.files.length;
    if (b.expectedCountAfter !== n) problems.push(`batch ${b.batch}: expectedCountAfter ${b.expectedCountAfter} != ${n}`);
    const last = M.migrations[n - 1];
    if (!last || b.expectedLastNameAfter !== last.name) problems.push(`batch ${b.batch}: expectedLastNameAfter mismatch`);
    if (b.files.length > (M.batchSize ?? 10)) problems.push(`batch ${b.batch} larger than batchSize`);
  }
}
const idx = (v) => M.migrations.findIndex((e) => e.version === v);
if (!(idx("00461") >= 0 && idx("00461") < idx("0046") )) problems.push("byte-wise order violated: 00461 must precede 0046");
const result = { ok: problems.length === 0, count: M.count, digestSha256: M.digestSha256, warnings, problems };
for (const w of warnings) console.error(w);
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
