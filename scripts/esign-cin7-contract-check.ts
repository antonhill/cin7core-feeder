// OWNER-RUN, READ-ONLY live check of the e-sign quote contract against the SPARK DEMO Cin7 instance
// (e-sign design record §3.3, gate G1). GET requests only, to three allow-listed paths.
//
//   CIN7_DEMO_ACCOUNT_ID=... CIN7_DEMO_APPLICATION_KEY=... \
//     npx tsx scripts/esign-cin7-contract-check.ts --i-confirm-spark-demo-read-only [--max-scan 300] [--max-detail 25]
//
//   Optional local PDF matcher run (the PDF is read from disk and never copied anywhere):
//     ... --pdf /path/to/printed-quote.pdf --order SO-00785
//
// SAFETY
//   * The only network function is get() below: method "GET" literal, fixed Cin7 origin
//     (src/cin7/api-origin.ts), path allow-list, redirects refused, paced under 60/min.
//   * Credentials come from the environment only; they are never printed or written anywhere.
//     The script does not read Supabase, env files or any credential store.
//   * Output is order numbers, check names, PASS/FAIL/UNVERIFIED, status vocabulary, counts and
//     attachment host names. No customer names, prices, addresses or response bodies.
//   * No Cin7 writes, no DocuSeal, no database, no files written.
import { readFileSync } from "node:fs";
import { buildCin7Url } from "../src/cin7/api-origin";
import { validateQuote, type Check } from "../src/esign/quote/validate";
import { parseSaleQuoteContract } from "../src/esign/quote/contract";
import { inspectPdf } from "../src/esign/quote/pdf-hygiene";
import { matchQuotePdf } from "../src/esign/quote/pdf-match";

const ALLOWED_PATHS = new Set(["/saleList", "/sale", "/sale/attachment"]);
const PACE_MS = 1300; // about 46/min, under Cin7's 60/min
const TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 4;
const SCOPE_AND_ARITHMETIC = ["contract_shape", "tax_exclusive", "currency_zar", "currency_rate_one", "quote_has_content", "order_number_present", "discount_in_range", "line_totals", "charge_totals", "tax_sum", "total_before_tax_sum", "grand_total"];

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class GetError extends Error {}

let last = 0;
let requests = 0;
async function get<T>(accountId: string, appKey: string, path: string, query: Record<string, string | number>): Promise<T> {
  if (!ALLOWED_PATHS.has(path)) throw new GetError(`path not allow-listed: ${path}`);
  const url = buildCin7Url(path, query);
  for (let attempt = 1; ; attempt++) {
    const wait = last + PACE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    requests++;
    let res: Response;
    try {
      res = await fetch(url.toString(), {
        method: "GET",
        redirect: "manual",
        headers: { "api-auth-accountid": accountId, "api-auth-applicationkey": appKey, Accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      if (attempt >= MAX_ATTEMPTS) throw new GetError(`GET ${path}: network error`);
      await sleep(5000 * attempt);
      continue;
    }
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) throw new GetError(`GET ${path}: redirect refused`);
    if ((res.status === 503 || res.status === 429) && attempt < MAX_ATTEMPTS) {
      await sleep(10_000 * attempt);
      continue;
    }
    if (!res.ok) throw new GetError(`GET ${path}: HTTP ${res.status}`);
    try {
      return (await res.json()) as T;
    } catch {
      throw new GetError(`GET ${path}: body is not JSON`);
    }
  }
}

interface ListEntry {
  SaleID: string;
  OrderNumber?: string;
  Status?: string;
}

type Raw = Record<string, unknown> & { Quote?: { Status?: string }; Status?: string; Attachments?: unknown[] };

function coverage(raw: unknown): { discount: boolean; charge: boolean; noVatLine: boolean } {
  const p = parseSaleQuoteContract(raw);
  if (!p.ok) return { discount: false, charge: false, noVatLine: false };
  const all = [...p.sale.Quote.Lines, ...(p.sale.Quote.AdditionalCharges ?? [])];
  return {
    discount: p.sale.Quote.Lines.some((l) => l.Discount > 0),
    charge: (p.sale.Quote.AdditionalCharges ?? []).length > 0,
    noVatLine: all.some((x) => x.Tax === 0 && x.Total !== 0),
  };
}

const fmtChecks = (checks: Check[]) => checks.map((c) => `${c.name}=${c.status}${c.reason ? `(${c.reason})` : ""}`).join(" ");

async function main(): Promise<number> {
  const accountId = process.env.CIN7_DEMO_ACCOUNT_ID ?? "";
  const appKey = process.env.CIN7_DEMO_APPLICATION_KEY ?? "";
  if (!accountId || !appKey) {
    console.error("STOP: CIN7_DEMO_ACCOUNT_ID and CIN7_DEMO_APPLICATION_KEY must be set in the environment (Spark Demo instance only). No request was made.");
    return 2;
  }
  if (!process.argv.includes("--i-confirm-spark-demo-read-only")) {
    console.error("STOP: pass --i-confirm-spark-demo-read-only to confirm these are the Spark Demo credentials and that this run is read-only. No request was made.");
    return 2;
  }
  const maxScan = Math.min(Math.max(Number(arg("--max-scan")) || 300, 1), 2000);
  const maxDetail = Math.min(Math.max(Number(arg("--max-detail")) || 25, 1), 100);
  const minQuotes = 5;
  const pdfPath = arg("--pdf");
  const pdfOrder = arg("--order");
  if (pdfPath && !(pdfOrder && /^[A-Za-z0-9-]{1,40}$/.test(pdfOrder))) {
    console.error("STOP: --pdf needs --order <SO-number>. No request was made.");
    return 2;
  }

  // 1. Scan the sale list (headers only).
  const list: ListEntry[] = [];
  for (let page = 1; list.length < maxScan; page++) {
    const r = await get<{ SaleList?: ListEntry[] }>(accountId, appKey, "/saleList", { Page: page, Limit: 100 });
    const rows = r.SaleList ?? [];
    list.push(...rows);
    if (rows.length < 100) break;
  }
  const scanned = list.slice(0, maxScan);
  const listStatuses = [...new Set(scanned.map((s) => s.Status ?? "(none)"))].sort();
  console.log(`scan: ${scanned.length} sales; list Status vocabulary: ${listStatuses.join(", ")}`);

  // 2. Read details: quote-stage-looking sales first, then the rest, up to maxDetail.
  const quoteFirst = [...scanned].sort((a, b) => Number(/^ESTIMAT/.test(b.Status ?? "")) - Number(/^ESTIMAT/.test(a.Status ?? "")));
  const picked = quoteFirst.slice(0, maxDetail);
  const saleStatuses = new Map<string, number>();
  const quoteStatuses = new Map<string, number>();
  const pairs = new Map<string, number>();
  let contractVerified = 0;
  let arithmeticFailures = 0;
  const cov = { discount: 0, charge: 0, noVatLine: 0 };
  const attachmentHosts = new Set<string>();
  let detailAttachmentCount = 0;
  console.log(`detail: reading ${picked.length} sales`);
  for (const entry of picked) {
    const raw = await get<Raw>(accountId, appKey, "/sale", { ID: entry.SaleID });
    const order = entry.OrderNumber ?? "(no order number)";
    const ss = String(raw.Status ?? "(none)");
    const qs = String(raw.Quote?.Status ?? "(none)");
    saleStatuses.set(ss, (saleStatuses.get(ss) ?? 0) + 1);
    quoteStatuses.set(qs, (quoteStatuses.get(qs) ?? 0) + 1);
    pairs.set(`${ss} / Quote ${qs}`, (pairs.get(`${ss} / Quote ${qs}`) ?? 0) + 1);
    detailAttachmentCount += Array.isArray(raw.Attachments) ? raw.Attachments.length : 0;

    const report = validateQuote(raw);
    const scopeOk = report.checks.filter((c) => SCOPE_AND_ARITHMETIC.includes(c.name)).every((c) => c.status === "PASS") && report.checks.length > 1;
    const arithmeticBroken = report.checks.some((c) => ["line_totals", "charge_totals", "tax_sum", "total_before_tax_sum", "grand_total"].includes(c.name) && c.status === "FAIL");
    if (arithmeticBroken) arithmeticFailures++;
    if (scopeOk) {
      contractVerified++;
      const c = coverage(raw);
      if (c.discount) cov.discount++;
      if (c.charge) cov.charge++;
      if (c.noVatLine) cov.noVatLine++;
    }
    console.log(`  ${order}: send-verdict=${report.verdict} contract+arithmetic=${scopeOk ? "PASS" : "FAIL/UNVERIFIED"} | ${fmtChecks(report.checks)}`);
  }

  // 3. Attachment endpoint shape (metadata only; nothing is downloaded).
  for (const entry of picked.slice(0, 5)) {
    const r = await get<{ Lines?: Array<{ ContentType?: string; DownloadUrl?: string }> }>(accountId, appKey, "/sale/attachment", { SaleID: entry.SaleID });
    const lines = Array.isArray(r?.Lines) ? r.Lines : [];
    for (const l of lines) {
      try {
        if (l.DownloadUrl) attachmentHosts.add(new URL(l.DownloadUrl).hostname);
      } catch {
        attachmentHosts.add("(unparseable)");
      }
    }
    console.log(`  attachments ${entry.OrderNumber ?? "?"}: /sale/attachment Lines=${lines.length} types=${[...new Set(lines.map((l) => l.ContentType ?? "?"))].join(",") || "-"}`);
  }

  console.log(`sale Status (detail): ${[...saleStatuses].map(([k, v]) => `${k}=${v}`).join(", ")}`);
  console.log(`Quote.Status (detail): ${[...quoteStatuses].map(([k, v]) => `${k}=${v}`).join(", ")}`);
  console.log(`sale/quote status pairs: ${[...pairs].map(([k, v]) => `${k}=${v}`).join(", ")}`);
  console.log(`attachments: detail.Attachments total=${detailAttachmentCount}; DownloadUrl hosts=${[...attachmentHosts].join(", ") || "(none seen)"}`);
  console.log(`contract+arithmetic verified quotes: ${contractVerified} (need >= ${minQuotes}); with discount=${cov.discount}, additional charge=${cov.charge}, No-VAT line=${cov.noVatLine}; arithmetic FAILs=${arithmeticFailures}`);

  let ok = contractVerified >= minQuotes && cov.discount > 0 && cov.charge > 0 && cov.noVatLine > 0 && arithmeticFailures === 0;

  // 4. Optional local PDF matcher run.
  if (pdfPath && pdfOrder) {
    const hit = scanned.filter((s) => s.OrderNumber === pdfOrder);
    if (hit.length !== 1) {
      console.log(`pdf: STOP, order number matched ${hit.length} scanned sales (raise --max-scan?)`);
      ok = false;
    } else {
      const raw = await get<Raw>(accountId, appKey, "/sale", { ID: hit[0].SaleID });
      const v = validateQuote(raw);
      const insp = await inspectPdf(new Uint8Array(readFileSync(pdfPath)));
      console.log(`pdf ${pdfOrder}: quote-verdict=${v.verdict}; hygiene=${insp.hygiene.status} ${insp.hygiene.violations.map((x) => `${x.code}/${x.layer}`).join(" ")} pages=${insp.hygiene.pageCount ?? "?"}`);
      if (insp.lines && v.snapshot) {
        const m = matchQuotePdf(insp.lines, v.snapshot, insp.layout);
        console.log(`pdf ${pdfOrder}: match-verdict=${m.verdict} | ${fmtChecks(m.checks)} | lines=${m.stats.lines} totalLabels=${m.stats.grandTotalLabels} totalAmounts=${m.stats.grandTotalAmounts} placeholders=${m.stats.placeholders}`);
        if (m.verdict !== "PASS" || v.verdict !== "PASS") ok = false;
      } else ok = false;
    }
  }

  console.log(`requests: ${requests} (all GET)`);
  console.log(`RESULT: ${ok ? "PASS" : "FAIL"}`);
  return ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    // Never print a response body or credential: only our own GetError text or the error class name.
    console.error(`ERROR: ${e instanceof GetError ? e.message : e instanceof Error ? e.name : "unknown"}`);
    process.exit(1);
  },
);
