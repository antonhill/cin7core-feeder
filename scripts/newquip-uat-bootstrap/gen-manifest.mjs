#!/usr/bin/env node
// Generates manifest.json for the NewQuip UAT test-project schema bootstrap (READ-ONLY on the repo; writes only manifest.json).
// Order = byte-wise (plain string compare on ASCII file names), exactly what `supabase db push` / shell globs produce.
// 00461_ sorts BEFORE 0046_ (0058 needs push_jobs from 00461). Numeric ordering is WRONG and is refused.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DIR = join(ROOT, "supabase/migrations");
// Excluded by the method tested in feature/newquip-dedicated-db-rehearsal (bootstrap-bytewise.json vs bootstrap-bytewise-with0095.json:
// identical object names with or without it; 0095 is data-only, other-customer scorecard seed, nothing depends on it).
const EXCLUDE = new Set(["0095_seed_lbl_warehouse_performance_scorecard.sql"]);
const sha = (b) => createHash("sha256").update(b).digest("hex");

const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort(); // default sort = UTF-16 code unit order = byte-wise for ASCII
const present = [], excluded = [];
for (const f of files) {
  const m = /^(\d+)_(.+)\.sql$/.exec(f);
  if (!m) throw new Error("unexpected migration file name: " + f);
  const entry = { order: 0, file: f, version: m[1], name: m[2], sha256: sha(readFileSync(join(DIR, f))) };
  (EXCLUDE.has(f) ? excluded : present).push(entry);
}
present.forEach((e, i) => (e.order = i + 1));
const versions = files.map((f) => f.split("_")[0]);
const dup = versions.filter((v, i) => versions.indexOf(v) !== i);
if (dup.length) throw new Error("duplicate migration versions: " + dup.join(","));
const digest = sha(present.map((e) => `${e.version}\t${e.name}\t${e.sha256}\n`).join(""));
const nums = versions.filter((v) => v.length === 4).map(Number).sort((a, b) => a - b);
const gaps = [];
for (let n = nums[0]; n <= nums[nums.length - 1]; n++) if (!nums.includes(n)) gaps.push(String(n).padStart(4, "0"));
const BATCH = 10; // executor applies 10 migrations per batch and runs the identity + ledger checks before EACH batch
const batches = [];
for (let i = 0; i < present.length; i += BATCH) {
  const chunk = present.slice(i, i + BATCH);
  batches.push({ batch: batches.length + 1, files: chunk.map((e) => e.file), expectedCountBefore: i, expectedLastNameBefore: i === 0 ? null : present[i - 1].name, expectedCountAfter: i + chunk.length, expectedLastNameAfter: chunk[chunk.length - 1].name });
}
const must = ["0134", "0135", "0136", "0137", "0138", "0139", "0140"];
const out = {
  purpose: "Schema-and-functions-only bootstrap of Supabase test project bsjxshhpsvdecwtevrer (NEVER production pnzwjqjovxxdikxtfngq)",
  order: "byte-wise (UTF-16 code unit / ASCII), NOT numeric; 00461 precedes 0046",
  sourceBranch: "feature/newquip-rc-1-integration",
  count: present.length,
  first: present[0].file,
  last: present[present.length - 1].file,
  excluded: excluded.map((e) => ({ file: e.file, sha256: e.sha256, reason: "other-customer scorecard seed data (Lights by Linea); data-only; replay with and without it gives identical object names (db-rehearsal evidence)" })),
  ledgerNote: "The target ledger must NOT record 0095 as applied unless the owner decides to (supabase migration repair); a deliberate gap.",
  versionGaps: { missingNumbers: gaps, note: "0073, 0118, 0119 have no file in this repo (owner states 0118/0119 do not exist); 0131-0133 are reserved for e-sign and are intentionally absent from this stack" },
  requiredPresentExactlyOnce: Object.fromEntries(must.map((v) => [v, present.filter((e) => e.version === v).length])),
  digestSha256: digest,
  batchSize: BATCH,
  batches,
  migrations: present,
};
for (const [v, c] of Object.entries(out.requiredPresentExactlyOnce)) if (c !== 1) throw new Error(`migration ${v} appears ${c} times`);
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), "manifest.json"), JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify({ count: out.count, first: out.first, last: out.last, digestSha256: digest, excluded: out.excluded.map((e) => e.file), gaps }, null, 2));
