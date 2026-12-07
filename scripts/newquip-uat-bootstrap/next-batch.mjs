#!/usr/bin/env node
// Prints, for batch N (1-based), everything the executor needs: the files in order with the sha256 they must hash to, and the EXACT gate
// to run BEFORE the batch (get_project_url + the ledger count/last-name query with the expected values). Read-only.
// Usage: node next-batch.mjs <N>
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const M = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "manifest.json"), "utf8"));
const n = Number(process.argv[2]); const b = M.batches.find((x) => x.batch === n);
if (!b) { console.error(`batch ${n} not found (1..${M.batches.length})`); process.exit(2); }
const byFile = Object.fromEntries(M.migrations.map((e) => [e.file, e]));
console.log(JSON.stringify({
  batch: n, of: M.batches.length, project_id_literal: "bsjxshhpsvdecwtevrer", must_not_be: "pnzwjqjovxxdikxtfngq",
  gateBeforeBatch: {
    tool1: "get_project_url(project_id='bsjxshhpsvdecwtevrer') must equal https://bsjxshhpsvdecwtevrer.supabase.co",
    tool2: n === 1 ? "BATCH 1 ONLY: the ledger table does not exist yet. Re-run preflight.sql P2-P6 immediately before the first migration (ledger table missing or 0 rows, no public tables, no auth users)." : "execute_sql(project_id='bsjxshhpsvdecwtevrer', query=\"select count(*) as n, (select name from supabase_migrations.schema_migrations order by version desc limit 1) as last_name from supabase_migrations.schema_migrations\")",
    expectCount: b.expectedCountBefore, expectLastName: b.expectedLastNameBefore,
    onMismatch: "STOP. A production database would show far more rows. Do not apply. Report.",
  },
  files: b.files.map((f) => ({ file: f, name: byFile[f].name, sha256: byFile[f].sha256 })),
  afterBatch: { expectCount: b.expectedCountAfter, expectLastName: b.expectedLastNameAfter, then: "run the same ledger query; compare; for batch 1 ALSO call list_migrations and confirm the recorded name/version before continuing" },
}, null, 2));
