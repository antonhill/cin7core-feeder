// OWNER-APPROVED OPERATION. Copies issued customer PDFs into the database (migration 0148) so the portal can run in rpc mode without a Storage key.
//   DRY RUN (default; reads and verifies every file, writes nothing):
//     SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/newquip-pdf-backfill.ts --org <org uuid>
//   APPLY (only after the dry run's numbers were reviewed and approved; the count must match the dry run exactly):
//     ... npx tsx scripts/newquip-pdf-backfill.ts --org <org uuid> --apply --expect-copy <N>
// Refuses to run without --org, refuses --apply without a matching --expect-copy, never prints file contents, tokens or keys. See docs/newquip-rc3-pdf-backfill-plan.md.
import { createClient } from "@supabase/supabase-js";
import { backfillDocumentPdfCopies } from "../src/lib/newquip-quotes/document-pdf-copy";
const PDF_BUCKET = "newquip-quote-documents"; // same value as PDF_BUCKET in src/lib/newquip-portal/source.ts (that module is server-only and cannot be imported here)

function arg(name: string): string | undefined { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; }
const has = (name: string): boolean => process.argv.includes(`--${name}`);

async function main(): Promise<void> {
  const org = arg("org"); const url = process.env.SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!org || !/^[0-9a-f-]{36}$/i.test(org)) throw new Error("Give --org <organisation uuid>.");
  if (!url || !key) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in this shell only (never in a file).");
  const apply = has("apply");
  if (apply) {
    const expect = Number(arg("expect-copy"));
    if (!Number.isInteger(expect) || expect < 0) throw new Error("--apply needs --expect-copy <the dry run's 'would copy' number>.");
    const dry = await run(url, key, org, true);
    if (dry.copied !== expect) throw new Error(`Refusing: the dry run now finds ${dry.copied} to copy, not the approved ${expect}.`);
    if (dry.mismatched.length || dry.failed.length) throw new Error("Refusing: some files do not verify. Resolve those first.");
  }
  const r = await run(url, key, org, !apply);
  if (apply && r.copied !== Number(arg("expect-copy"))) console.error(`WARNING: copied ${r.copied}, not the approved ${arg("expect-copy")}. Investigate before continuing.`);
  console.log(JSON.stringify({ mode: apply ? "APPLIED" : "DRY RUN (nothing written)", wouldCopyOrCopied: r.copied, alreadyCopied: r.already, notLinkedSkipped: r.skippedUnlinked, hashMismatches: r.mismatched.length, failures: r.failed.length, mismatchedDocumentIds: r.mismatched, failedDocumentIds: r.failed }, null, 2));
}

function run(url: string, key: string, org: string, dryRun: boolean) {
  const db = createClient(url, key, { auth: { persistSession: false } });
  return backfillDocumentPdfCopies(db as never, org, async (path) => {
    const dl = await db.storage.from(PDF_BUCKET).download(path);
    if (dl.error || !dl.data) throw new Error("download failed");
    return new Uint8Array(await dl.data.arrayBuffer());
  }, { dryRun, onlyLinked: true });
}

main().catch((e) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(1); });
