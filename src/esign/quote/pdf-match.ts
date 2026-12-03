import type { QuoteSnapshot } from "./normalize";
import type { Check } from "./validate";

/**
 * Matches a Cin7-printed quotation PDF (as reading lines from pdf-hygiene.ts) against the fresh,
 * validated quote snapshot (threat T1). Pure: no I/O, no provider imports. No override.
 *
 * Phase 0 lessons kept (design record §3.3):
 *   1. Checks are ANCHORED TO LABELS. "The total appears somewhere" let a PDF printing
 *      "Total 125" pass against a Cin7 total of 250, because 250 also appeared elsewhere. Here
 *      EVERY amount printed beside a grand-total label must equal the Cin7 Total.
 *   2. Space and comma count as thousands separators ONLY in strict 3-digit groups, and a TAB
 *      (a cell boundary, see pdf-text.ts) never does, so adjacent table cells are not merged.
 *
 * The matcher only reads allow-listed snapshot fields; it never sees cost data (T17).
 */
export interface PdfMatchReport {
  verdict: "PASS" | "BLOCKED";
  checks: Check[];
  /** Counts only, for diagnostics. No amounts or names. */
  stats: { lines: number; grandTotalLabels: number; grandTotalAmounts: number; placeholders: number };
}

/** Minimum extracted characters for a document to count as having a text layer at all. */
const MIN_TEXT_CHARS = 20;

const cents = (n: number) => Math.round(n * 100);

/**
 * Every amount in a piece of text. Accepts "1,250.00", "1 250.00", "1250.00", "R1 250.00",
 * "R 250", "ZAR 250.00", "-12.50", and the South African comma-decimal form "1 250,50" / "250,99".
 * Thousands separators (comma, space, NBSP, narrow NBSP) are only honoured in strict 3-digit
 * groups; a TAB is never a separator. A comma followed by exactly one or two digits is a decimal
 * comma (so "250,99" can never be misread as 250); followed by three digits it is a thousands
 * separator.
 */
const SPACE_SEP = "[ \\u00a0\\u202f]";
const COMMA_DECIMAL = String.raw`\d{1,3}(?:${SPACE_SEP}\d{3})*,\d{1,2}`;
const DOT_DECIMAL = String.raw`(?:\d{1,3}(?:,\d{3})+|\d{1,3}(?:${SPACE_SEP}\d{3})+|\d+)(?:\.\d+)?`;
const AMOUNT_RE = new RegExp(String.raw`(?<![\w.,\-/])(?:(-?${COMMA_DECIMAL})|(-?${DOT_DECIMAL}))(?!\d)`, "g");
const SPACES = new RegExp(SPACE_SEP, "g");

export function amountsIn(text: string): number[] {
  const cleaned = text.replace(/(^|[\s(:=])(?:ZAR|R)\s?(?=-?\d)/g, "$1");
  const out: number[] = [];
  for (const m of cleaned.matchAll(AMOUNT_RE)) {
    const n = m[1] !== undefined ? Number(m[1].replace(SPACES, "").replace(",", ".")) : Number(m[2].replace(SPACES, "").replace(/,/g, ""));
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

/** Collapses whitespace (including TABs) for presence checks. */
const flat = (s: string) => s.replace(/\s+/g, " ").trim().toUpperCase();

/**
 * Grand-total labels. Sub-total, tax, discount and quantity "totals" are excluded first, so that
 * "Total Tax" or "Total Qty" is never mistaken for the grand total.
 */
const NOT_GRAND = /^(?:sub\s*-?\s*total|total\s*(?:before|excl\.?|excluding|ex\.?\s|ex$|nett?|tax|vat|gst|discount|disc\.?|qty|quantity|units|items|weight|volume|cost|paid|payments?|prepaid|prepayments?|due\s+now))/i;
const GRAND = /^(?:grand\s+total|(?:quote|quotation|order)\s+total|total(?:\s+(?:amount|due|payable|price|value|zar))?(?:\s*\(?\s*(?:incl(?:uding|usive)?\.?|inc\.?)\s*(?:of\s+)?(?:vat|tax)\s*\)?)?)(?:\s*\(\s*(?:zar|r)\s*\))?\s*:?/i;
const SUBTOTAL = /^(?:sub\s*-?\s*total|total\s+(?:before\s+(?:tax|vat)|excl\.?(?:uding)?\s*(?:vat|tax)?|ex\.?\s*(?:vat|tax)))\s*:?/i;
const TAX = /^(?:total\s+(?:tax|vat)|(?:vat|tax)(?:\s*(?:amount|\(?\s*\d{1,2}(?:\.\d+)?\s*%\s*\)?))?)\s*:?/i;

/** An amount-only cell: optional currency, one amount, nothing else. */
const AMOUNT_CELL = new RegExp(String.raw`^\s*(?:ZAR|R)?\s?-?(?:${COMMA_DECIMAL}|${DOT_DECIMAL})\s*$`);

interface LabelHit {
  amounts: number[];
}

/**
 * Finds every cell that starts with a label and collects the amounts beside it: the rest of the
 * same cell, else the amount-only cells that immediately follow on the same line.
 */
function labelled(lines: string[], label: RegExp, exclude?: RegExp): LabelHit[] {
  const hits: LabelHit[] = [];
  for (const line of lines) {
    const cells = line.split("\t");
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i].replace(/\s+/g, " ").trim();
      if (exclude && exclude.test(cell)) continue;
      const m = label.exec(cell);
      if (!m) continue;
      const rest = cell.slice(m[0].length).trim();
      // "Total Incl VAT" style suffixes are part of the label; anything else alphabetic means
      // this cell is prose that merely starts with the word (e.g. "Totally ...").
      if (/^[A-Za-z]/.test(rest) && !/^(?:ZAR|R)\s?-?\d/.test(rest)) continue;
      let amounts = amountsIn(rest);
      if (amounts.length === 0) {
        for (let j = i + 1; j < cells.length && AMOUNT_CELL.test(cells[j]); j++) amounts = amounts.concat(amountsIn(cells[j]));
      }
      hits.push({ amounts });
    }
  }
  return hits;
}

/** Unfilled mail-merge fields: «Field», <<Field>> or {{Field}}. */
const PLACEHOLDER = /«[^»\n]{0,80}»|<<\s*[A-Za-z_][\w.]{0,60}\s*>>|\{\{[^}\n]{0,80}\}\}/g;

function containsToken(haystackFlat: string, needle: string): boolean {
  const n = flat(needle);
  if (!n) return false;
  const esc = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Z0-9])${esc}(?![A-Z0-9])`).test(haystackFlat);
}

export function matchQuotePdf(lines: string[], snapshot: QuoteSnapshot): PdfMatchReport {
  const checks: Check[] = [];
  const all = lines.join("\n");
  const allFlat = flat(all);
  const amountSet = new Set(lines.flatMap((l) => amountsIn(l)).map(cents));
  const has = (n: number) => amountSet.has(cents(n));

  // 0. There must be a text layer to read (a scanned image cannot be matched).
  const hasText = all.replace(/\s/g, "").length >= MIN_TEXT_CHARS;
  checks.push(hasText ? { name: "pdf_text_layer", status: "PASS" } : { name: "pdf_text_layer", status: "UNVERIFIED", reason: "no_text_layer" });

  // 1. No unfilled template fields.
  const placeholders = all.match(PLACEHOLDER) ?? [];
  checks.push(placeholders.length === 0 ? { name: "no_unfilled_template_fields", status: "PASS" } : { name: "no_unfilled_template_fields", status: "FAIL", reason: "unfilled_placeholders" });

  // 2. Every amount beside a grand-total label equals the Cin7 Total.
  const grand = labelled(lines, GRAND, NOT_GRAND);
  const grandAmounts = grand.flatMap((h) => h.amounts);
  if (grandAmounts.length === 0) checks.push({ name: "labelled_total_equals_cin7_total", status: "UNVERIFIED", reason: "no_labelled_total_found" });
  else if (grandAmounts.every((a) => cents(a) === cents(snapshot.total))) checks.push({ name: "labelled_total_equals_cin7_total", status: "PASS" });
  else checks.push({ name: "labelled_total_equals_cin7_total", status: "FAIL", reason: "labelled_total_differs" });

  // 3/4. Conditional: if the document labels a sub-total or tax, those must match too.
  const sub = labelled(lines, SUBTOTAL).flatMap((h) => h.amounts);
  if (sub.length > 0) {
    checks.push(sub.every((a) => cents(a) === cents(snapshot.totalBeforeTax)) ? { name: "labelled_subtotal_equals_cin7", status: "PASS" } : { name: "labelled_subtotal_equals_cin7", status: "FAIL", reason: "labelled_subtotal_differs" });
  }
  const tax = labelled(lines, TAX).flatMap((h) => h.amounts);
  if (tax.length > 0) {
    checks.push(tax.every((a) => cents(a) === cents(snapshot.tax)) ? { name: "labelled_tax_equals_cin7", status: "PASS" } : { name: "labelled_tax_equals_cin7", status: "FAIL", reason: "labelled_tax_differs" });
  }

  // 5. Quote identity: Order.SaleOrderNumber, as a whole token.
  if (!snapshot.orderNumber) checks.push({ name: "order_number_in_pdf", status: "UNVERIFIED", reason: "no_order_number_in_cin7" });
  else checks.push(containsToken(allFlat, snapshot.orderNumber) ? { name: "order_number_in_pdf", status: "PASS" } : { name: "order_number_in_pdf", status: "FAIL", reason: "order_number_missing" });

  // 6. Customer name.
  checks.push(containsToken(allFlat, snapshot.customer) ? { name: "customer_in_pdf", status: "PASS" } : { name: "customer_in_pdf", status: "FAIL", reason: "customer_missing" });

  // 7. The sub-total and tax amounts are printed somewhere.
  checks.push(has(snapshot.totalBeforeTax) ? { name: "total_before_tax_in_pdf", status: "PASS" } : { name: "total_before_tax_in_pdf", status: "FAIL", reason: "amount_missing" });
  checks.push(has(snapshot.tax) ? { name: "tax_in_pdf", status: "PASS" } : { name: "tax_in_pdf", status: "FAIL", reason: "amount_missing" });

  // 8. Every line total and every additional-charge total is printed.
  if (snapshot.lines.length > 0) {
    checks.push(snapshot.lines.every((l) => has(l.total)) ? { name: "line_totals_in_pdf", status: "PASS" } : { name: "line_totals_in_pdf", status: "FAIL", reason: "line_total_missing" });
  }
  if (snapshot.additionalCharges.length > 0) {
    checks.push(snapshot.additionalCharges.every((c) => has(c.total)) ? { name: "charge_totals_in_pdf", status: "PASS" } : { name: "charge_totals_in_pdf", status: "FAIL", reason: "charge_total_missing" });
  }

  return {
    verdict: checks.every((c) => c.status === "PASS") ? "PASS" : "BLOCKED",
    checks,
    stats: { lines: lines.length, grandTotalLabels: grand.length, grandTotalAmounts: grandAmounts.length, placeholders: placeholders.length },
  };
}
