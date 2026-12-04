import type { QuoteSnapshot } from "./normalize";
import type { Check, CheckStatus } from "./validate";
import type { CellBox, RowLayout } from "./pdf-text";

/**
 * Matches a Cin7-printed quotation PDF (as reading lines from pdf-hygiene.ts) against the fresh,
 * validated quote snapshot (threat T1). Pure: no I/O, no provider imports. No override.
 *
 * Phase 0 lessons kept (design record §3.3):
 *   1. Checks are ANCHORED TO LABELS. EVERY grand-total label must resolve to an amount, and every
 *      such amount must equal the Cin7 Total. A label whose amount cannot be read (on the next
 *      line, followed by junk, written as prose, in parentheses, CR/DR, more than two decimals)
 *      makes the check UNVERIFIED, never silently ignored: otherwise a correct total printed
 *      elsewhere would hide a wrong one.
 *   2. Space and comma count as thousands separators ONLY in strict 3-digit groups, and a TAB
 *      (a cell boundary, see pdf-text.ts) never does, so adjacent table cells are not merged.
 * Labelled amounts are compared as EXACT cents parsed from their digit strings, never as rounded
 * floats. Each Cin7 line must appear as one extracted ROW carrying its SKU or name, quantity,
 * unit price, (non-zero) discount and line total; each additional charge as one row carrying its
 * description and total.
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

// ---------------------------------------------------------------------------------------------
// Number reading
// ---------------------------------------------------------------------------------------------

/**
 * Every amount in a piece of text (used for presence and row checks). Accepts "1,250.00",
 * "1 250.00", "1250.00", "R1 250.00", "R 250", "ZAR 250.00", "-12.50", and the South African
 * comma-decimal form "1 250,50" / "250,99". Thousands separators (comma, space, NBSP, narrow
 * NBSP) are only honoured in strict 3-digit groups; a TAB is never a separator. A comma followed
 * by exactly one or two digits is a decimal comma (so "250,99" can never be misread as 250);
 * followed by three digits it is a thousands separator.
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

/** Exact cents of every amount token with at most two decimals (tokens with more are skipped). */
export function centsIn(text: string): number[] {
  const cleaned = text.replace(/(^|[\s(:=])(?:ZAR|R)\s?(?=-?\d)/g, "$1");
  const out: number[] = [];
  for (const m of cleaned.matchAll(AMOUNT_RE)) {
    const tok = m[1] !== undefined ? m[1].replace(SPACES, "").replace(",", ".") : m[2].replace(SPACES, "").replace(/,/g, "");
    const neg = tok.startsWith("-");
    const [i, f = ""] = (neg ? tok.slice(1) : tok).split(".");
    if (f.length > 2) continue;
    const c = Number(i) * 100 + Number(f.padEnd(2, "0"));
    if (Number.isSafeInteger(c)) out.push(neg ? -c : c);
  }
  return out;
}

/** Result of reading ONE cell as a money amount. */
export type CellAmount = { kind: "amount"; cents: number } | { kind: "unreadable"; reason: string } | { kind: "none" };

const MONEY_INT = String.raw`(?:\d{1,3}(?:,\d{3})+|\d{1,3}(?:${SPACE_SEP}\d{3})+|\d+)`;
const MONEY_CELL = new RegExp(String.raw`^(?:ZAR|R)?\s?(-)?(${MONEY_INT})(?:\.(\d+))?$`);
const MONEY_CELL_COMMA_DEC = new RegExp(String.raw`^(?:ZAR|R)?\s?(-)?(\d{1,3}(?:${SPACE_SEP}\d{3})*|\d+),(\d{1,2})$`);
const CURRENCY_CELL = /^(?:ZAR|R)$/;

/**
 * Reads a whole cell as a money amount, EXACTLY, in integer cents from its digit strings.
 * "unreadable" (which makes a labelled check UNVERIFIED): parentheses, CR/DR, more than two
 * decimals, a single decimal digit, or a number followed or preceded by other text.
 * "none": the cell does not look numeric at all.
 */
export function readMoneyCell(raw: string): CellAmount {
  const t = raw.replace(/\s+/g, " ").trim();
  if (!/\d/.test(t)) return { kind: "none" };
  if (/^\(.*\)$/.test(t)) return { kind: "unreadable", reason: "parenthesised" };
  if (/(?:CR|DR)\.?$/i.test(t)) return { kind: "unreadable", reason: "credit_debit_suffix" };
  let m = MONEY_CELL_COMMA_DEC.exec(t);
  let intDigits: string;
  let frac: string;
  let neg: boolean;
  if (m) {
    neg = m[1] === "-";
    intDigits = m[2].replace(SPACES, "");
    frac = m[3];
  } else {
    m = MONEY_CELL.exec(t);
    if (!m) return { kind: "unreadable", reason: "not_a_plain_amount" };
    neg = m[1] === "-";
    intDigits = m[2].replace(SPACES, "").replace(/,/g, "");
    frac = m[3] ?? "";
  }
  if (frac.length > 2) return { kind: "unreadable", reason: "more_than_two_decimals" };
  if (frac.length === 1) return { kind: "unreadable", reason: "one_decimal_digit" };
  const cents = Number(intDigits) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) return { kind: "unreadable", reason: "too_large" };
  return { kind: "amount", cents: neg ? -cents : cents };
}

/** Exact cents of a Cin7 money value, or null if it has more than two decimals. */
export function exactCents(n: number): number | null {
  const s = String(n);
  if (/e/i.test(s)) return null;
  const neg = s.startsWith("-");
  const [i, f = ""] = (neg ? s.slice(1) : s).split(".");
  if (f.length > 2) return null;
  const c = Number(i) * 100 + Number(f.padEnd(2, "0"));
  return neg ? -c : c;
}

// ---------------------------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------------------------

const INCL = String.raw`(?:\s*\(?\s*(?:incl(?:uding|usive)?\.?|inc\.?)\s*(?:of\s+)?(?:\d{1,2}(?:[.,]\d+)?\s*%\s*)?(?:vat|tax)\s*\)?)?`;
const CUR = String.raw`(?:\s*\(\s*(?:zar|r)\s*\))?`;

/** Grand-total labels (lower-cased match on a normalised cell). */
const GRAND = new RegExp(
  String.raw`^(?:(?:grand|final|quote|quotation|order)\s+total|amount\s+(?:due|payable)|amount(?=\s*:?\s*(?:$|(?:ZAR|R)?\s?-?\d))|balance(?:\s+(?:due|payable))?|totals?(?:\s+(?:amount(?:\s+(?:due|payable))?|due(?:\s+now)?|payable|price|value|zar))?)${INCL}${CUR}\s*:?`,
  "i",
);
/** Cells that start like a grand total but are a different quantity: never treated as one. */
const NOT_GRAND = /^(?:sub\s*-?\s*total|total\s*(?:before|excl\.?|excluding|ex\.?(?:\s|$)|nett?|tax|vat|gst|discount|disc\.?|qty|quantity|units|items|weight|volume|cost|paid|payments?|prepaid|prepayments?|deposit)|balance\s+(?:brought|carried|b\/f|c\/f))/i;
const SUBTOTAL = /^(?:before\s+(?:tax|vat)|sub\s*-?\s*total(?:\s+(?:ex\.?|excl\.?|excluding|before)\s*(?:vat|tax))?|nett?\s+total|total\s+(?:before\s+(?:tax|vat)|excl\.?(?:uding)?\s*(?:vat|tax)?|ex\.?\s*(?:vat|tax)))\s*:?/i;
const TAX = /^(?:total\s+(?:tax|vat)|(?:vat|tax)(?:\s*(?:amount|@?\s*\(?\s*\d{1,2}(?:\.\d+)?\s*%\s*\)?))?)\s*:?/i;
/** A document-level discount line ("Discount", "Total Discount"); must equal Cin7's total discount. */
const DISCOUNT = /^(?:(?:total|invoice|quote|quotation|order)\s+)?disc(?:ount)?\.?(?!\s*%)\s*:?/i;

/** Cin7 default-template rows (review of 9f2c1b59): checked wherever they appear, not only in the block. */
const DUE = /^due\s*\/\s*\(credit\)\s*:?/i;
const PREPAID = /^prepayments?\s+total\s*:?/i;

/** VAT/tax words that are identifiers or descriptions, not the tax amount. */
const NOT_TAX = /^(?:vat|tax)\s*(?:no\.?|nr\.?|num(?:ber)?|reg(?:istration|\.)?|invoice|id|ref(?:erence)?|rule|incl(?:usive)?|excl(?:usive)?|exempt|number)(?![a-z])/i;

/** Column-header words: a row made only of these (and labels) is a table header, not a total. */
const HEADER_WORD = /^(?:sku|code|item|items|product|description|desc\.?|qty|quantity|units?|uom|unit\s+price|price|rate|disc(?:ount)?\.?(?:\s*%)?|%|tax|vat|tax\s+rule|amount|total|line\s+total|no\.?|#)$/i;

function isHeaderRow(cells: string[]): boolean {
  const nonEmpty = cells.filter((c) => c !== "");
  return nonEmpty.length >= 3 && nonEmpty.every((c) => !/\d/.test(c)) && nonEmpty.filter((c) => HEADER_WORD.test(c)).length >= 2;
}

interface LabelScan {
  hits: number;
  /** Exact cents of every amount read beside a label. */
  cents: number[];
  /** Labels whose amount could not be read. */
  unreadable: number;
}

/** "T o t a l" -> "Total": letter-spaced words are collapsed before label matching. */
export function collapseLetterSpacing(cell: string): string {
  return cell.replace(/(?<![A-Za-z])(?:[A-Za-z] ){2,}[A-Za-z](?![A-Za-z])/g, (m) => m.replace(/ /g, ""));
}

function scanLabel(lines: string[], label: RegExp, exclude: RegExp | null, skipRows: ReadonlySet<number> = new Set()): LabelScan {
  const res: LabelScan = { hits: 0, cents: [], unreadable: 0 };
  for (const [li, line] of lines.entries()) {
    if (skipRows.has(li)) continue;
    const cells = line.split("\t").map((c) => collapseLetterSpacing(c.replace(/\s+/g, " ").trim()));
    if (isHeaderRow(cells)) continue;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      if (exclude && exclude.test(cell)) continue;
      const m = label.exec(cell);
      if (!m) continue;
      // A label must end on a word boundary ("Totals", "Balanced" are not labels).
      if (/[A-Za-z0-9]$/.test(m[0]) && /^[A-Za-z0-9]/.test(cell.slice(m[0].length))) continue;
      res.hits++;
      const rest = cell.slice(m[0].length).replace(/^\s*:?\s*/, "");
      const read = (text: string): boolean => {
        const a = readMoneyCell(text);
        if (a.kind === "amount") {
          res.cents.push(a.cents);
          return true;
        }
        res.unreadable++;
        return false;
      };
      if (rest !== "") {
        // Label and amount in one cell; anything else in the cell (prose) is unreadable.
        read(rest);
        continue;
      }
      let j = i + 1;
      while (j < cells.length && cells[j] === "") j++;
      if (j < cells.length && CURRENCY_CELL.test(cells[j])) j++;
      while (j < cells.length && cells[j] === "") j++;
      if (j >= cells.length) {
        res.unreadable++; // amount is not on this row (e.g. on the next line)
        continue;
      }
      if (!read(cells[j])) continue;
      // Further amount-only cells on the same row (e.g. excl. and incl. columns) must match too.
      for (let k = j + 1; k < cells.length && readMoneyCell(cells[k]).kind !== "none"; k++) read(cells[k]);
    }
  }
  return res;
}

/** `absolute`: compare the printed amount's absolute value (a discount may be printed as -10.00). */
function labelledCheck(name: string, scan: LabelScan, expected: number, required: boolean, absolute = false): Check | null {
  if (scan.hits === 0) return required ? { name, status: "UNVERIFIED", reason: "no_labelled_amount_found" } : null;
  const want = exactCents(expected);
  if (want === null) return { name, status: "UNVERIFIED", reason: "cin7_amount_not_whole_cents" };
  if (scan.cents.some((c) => (absolute ? Math.abs(c) !== Math.abs(want) : c !== want))) return { name, status: "FAIL", reason: "labelled_amount_differs" };
  if (scan.unreadable > 0) return { name, status: "UNVERIFIED", reason: "labelled_amount_unreadable" };
  return { name, status: "PASS" };
}

/** The label sets that the labelled checks use, each with the same exclusion. */
const SUMMARY_LABELS: Array<[RegExp, RegExp | null]> = [
  [GRAND, NOT_GRAND],
  [SUBTOTAL, null],
  [TAX, NOT_TAX],
  [DISCOUNT, null],
  [DUE, null],
  [PREPAID, null],
];

/**
 * A summary row (excluded from the item-row count) ONLY if a summary label actually matched and
 * resolved: one cell is a label that passes the same exclusion the labelled check uses, nothing
 * but an amount follows the label in that cell, and the row holds exactly one amount. Anything
 * else ("Total cost freight 1 40.00 40.00", "VAT exempt delivery ...", "Tax rule review 40.00")
 * is item-like and must be accounted for. Exported for tests.
 */
export function summaryRow(line: string): boolean {
  const cells = line.split("\t").map((c) => collapseLetterSpacing(c.replace(/\s+/g, " ").trim())).filter((c) => c !== "");
  const amountCells = cells.filter((c) => readMoneyCell(c).kind === "amount").length;
  for (const cell of cells) {
    for (const [label, exclude] of SUMMARY_LABELS) {
      if (exclude && exclude.test(cell)) continue;
      const m = label.exec(cell);
      if (!m) continue;
      if (/[A-Za-z0-9]$/.test(m[0]) && /^[A-Za-z0-9]/.test(cell.slice(m[0].length))) continue;
      const rest = cell.slice(m[0].length).replace(/^\s*:?\s*/, "");
      if (rest === "" && amountCells === 1) return true;
      if (rest !== "" && readMoneyCell(rest).kind === "amount" && amountCells === 0) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Cin7's default "Sale Quote" totals block (found printing real Spark Demo quotes, 2026-12-04):
//
//   Quote Lines   Additional Cost   Total Quote
//   Before Tax 2,286.00  Before Tax 0.00  Before Tax 2,286.00
//   Tax          114.30  Tax        0.00  Tax          114.30
//   Total      2,400.30  Total      0.00  Total      2,400.30
//   Prepayments Total 0.00
//   Due / (Credit) 2,400.30
//
// Each column has its own meaning (lines only, additional charges only, whole quote), so the
// generic label scan (every amount beside "Total" must equal the quote total) would read the
// 0.00 of the charges column as a contradiction. The block is recognised ONLY in this exact shape
// and then verified column by column against Cin7; every amount must match exactly, all three
// rows must be present once, and the prepayment rows are accepted only for a quote with no
// prepayments. Anything else is FAIL (a differing amount) or UNVERIFIED (an unreadable or
// incomplete block); its rows are never silently ignored.
// ---------------------------------------------------------------------------------------------

type BlockCol = "lines" | "charges" | "whole";
type BlockRow = "before" | "tax" | "total";
const BLOCK_COLUMNS: Record<string, BlockCol> = { "quote lines": "lines", "additional cost": "charges", "additional costs": "charges", "additional charges": "charges", "total quote": "whole" };
const BLOCK_ROWS: Record<string, BlockRow> = { "before tax": "before", tax: "tax", total: "total" };
const normCell = (c: string) => collapseLetterSpacing(c.replace(/\s+/g, " ").trim()).toLowerCase();

export interface SplitSummaryBlock {
  /** Row indices of the block (header, the three rows, and accepted prepayment rows). */
  rows: Set<number>;
  status: CheckStatus;
  reason?: string;
}

export function splitSummaryBlock(lines: string[], snapshot: QuoteSnapshot): SplitSummaryBlock | null {
  const cellsOf = (i: number) => lines[i].split("\t").map(normCell).filter((c) => c !== "");
  const sum = (xs: number[]) => round2(xs.reduce((a, b) => a + b, 0));
  for (let i = 0; i < lines.length; i++) {
    const head = cellsOf(i);
    if (head.length < 2 || !head.every((c) => c in BLOCK_COLUMNS)) continue;
    const cols = head.map((c) => BLOCK_COLUMNS[c]);
    if (!cols.includes("whole") || new Set(cols).size !== cols.length) continue;
    const linesBefore = sum(snapshot.lines.map((l) => l.total));
    const linesTax = sum(snapshot.lines.map((l) => l.tax));
    const chargesBefore = sum(snapshot.additionalCharges.map((c) => c.total));
    const chargesTax = sum(snapshot.additionalCharges.map((c) => c.tax));
    const expected: Record<BlockCol, Record<BlockRow, number>> = {
      lines: { before: linesBefore, tax: linesTax, total: round2(linesBefore + linesTax) },
      charges: { before: chargesBefore, tax: chargesTax, total: round2(chargesBefore + chargesTax) },
      whole: { before: snapshot.totalBeforeTax, tax: snapshot.tax, total: snapshot.total },
    };
    const rows = new Set<number>([i]);
    const seen = new Set<BlockRow>();
    let j = i + 1;
    for (; j < lines.length && seen.size < 3; j++) {
      const cells = cellsOf(j);
      if (cells.length !== cols.length * 2) break;
      const label = cells[0];
      const role = BLOCK_ROWS[label];
      if (!role || seen.has(role) || cells.some((c, k) => k % 2 === 0 && c !== label)) return { rows, status: "UNVERIFIED", reason: "summary_block_unreadable" };
      for (let k = 0; k < cols.length; k++) {
        const a = readMoneyCell(lines[j].split("\t").map((c) => c.trim()).filter((c) => c !== "")[k * 2 + 1]);
        const want = exactCents(expected[cols[k]][role]);
        if (a.kind !== "amount" || want === null) return { rows, status: "UNVERIFIED", reason: "summary_block_unreadable" };
        if (a.cents !== want) return { rows: new Set([...rows, j]), status: "FAIL", reason: "summary_block_differs" };
      }
      rows.add(j);
      seen.add(role);
    }
    if (seen.size !== 3) return { rows, status: "UNVERIFIED", reason: "summary_block_incomplete" };
    // Optional prepayment rows directly below: accepted only for a quote without prepayments.
    const pair = (k: number, label: RegExp) => {
      if (k >= lines.length) return null;
      const raw = lines[k].split("\t").map((c) => c.trim()).filter((c) => c !== "");
      if (raw.length !== 2 || !label.test(normCell(raw[0]))) return null;
      const a = readMoneyCell(raw[1]);
      return a.kind === "amount" ? a.cents : NaN;
    };
    const prepaid = pair(j, /^prepayments?\s+total$/);
    if (prepaid !== null) {
      if (snapshot.prepayments.length > 0) return { rows, status: "UNVERIFIED", reason: "summary_block_prepayments_unsupported" };
      if (prepaid !== 0) return { rows: new Set([...rows, j]), status: "FAIL", reason: "summary_block_differs" };
      rows.add(j);
      const due = pair(j + 1, /^due\s*\/\s*\(credit\)$/);
      if (due !== null) {
        if (due !== exactCents(snapshot.total)) return { rows: new Set([...rows, j + 1]), status: "FAIL", reason: "summary_block_differs" };
        rows.add(j + 1);
      }
    }
    return { rows, status: "PASS" };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Presence helpers
// ---------------------------------------------------------------------------------------------

const flat = (s: string) => s.replace(/\s+/g, " ").trim().toUpperCase();
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Identifier match: not preceded by an alphanumeric (or an alphanumeric plus - or /), not
 * followed by an alphanumeric or by - or / plus an alphanumeric. SO-90001 does not match
 * SO-900012, SO-90001-R2, SO-90001/1 or XSO-90001.
 */
export function containsIdentifier(haystack: string, id: string): boolean {
  const n = flat(id);
  if (!n) return false;
  return new RegExp(`(?<![A-Z0-9])(?<![A-Z0-9][-/])${escRe(n)}(?![A-Z0-9])(?![-/][A-Z0-9])`).test(flat(haystack));
}

/**
 * Phrase match for names and terms: the phrase must END its cell (optionally followed by one
 * punctuation mark), and be preceded by the start of the cell or a non-alphanumeric. So
 * "Fictitious Orchards Ltd" matches "Customer: Fictitious Orchards Ltd" or
 * "Quotation SO-1 for Fictitious Orchards Ltd", but not "Fictitious Orchards Ltd Holdings".
 */
export function cellEndsWithPhrase(cells: string[], phrase: string): boolean {
  const n = flat(phrase);
  if (!n) return false;
  const re = new RegExp(`(?:^|[^A-Z0-9])${escRe(n)}\\s*[.,;:)]?$`);
  return cells.some((c) => re.test(flat(c)));
}

/** Phrase anywhere in a cell, bounded by non-alphanumerics (for SKUs, names, descriptions inside rows). */
function cellContainsPhrase(cells: string[], phrase: string): boolean {
  const n = flat(phrase);
  if (!n) return false;
  const re = new RegExp(`(?<![A-Z0-9])${escRe(n)}(?![A-Z0-9])`);
  return cells.some((c) => re.test(flat(c)));
}

/** Unfilled mail-merge fields: «Field», <<Field>>, {{Field}}, [Field], #Field#, MERGEFIELD. */
const PLACEHOLDER = /«[^»\n]{0,80}»|<<\s*[A-Za-z_][\w.]{0,60}\s*>>|\{\{[^}\n]{0,80}\}\}|\[[A-Za-z_][A-Za-z0-9_.]{1,60}\]|#[A-Za-z_][A-Za-z0-9_.]{1,60}#|\bMERGEFIELD\b/gi;

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------

/** A whole cell read as a plain number (quantity, price, percent or amount), or null. */
export function numericCell(raw: string): number | null {
  const t = raw.replace(/\s+/g, " ").trim().replace(/\s*%$/, "");
  const m = new RegExp(String.raw`^(?:ZAR|R)?\s?(-?)(${MONEY_INT})(?:([.,])(\d+))?$`).exec(t);
  if (!m) return null;
  const intDigits = m[2].replace(SPACES, "").replace(/,/g, "");
  if (m[3] === "," && m[4].length === 3) return null; // ambiguous "1,234" style already handled by MONEY_INT
  const n = Number(`${m[1]}${intDigits}${m[4] !== undefined ? "." + m[4] : ""}`);
  return Number.isFinite(n) ? n : null;
}

type Role = "lineNo" | "qty" | "price" | "discount" | "tax" | "total" | "totalIncl";
const ROLE_HEADERS: Array<[Role, RegExp]> = [
  ["lineNo", /^(?:#|no\.?|line|ln|item\s*#|line\s*#)$/i],
  // "Unit" alone is a unit-of-measure TEXT column, not a quantity.
  ["qty", /^(?:qty|quantity|units|no\.?\s+of\s+units)$/i],
  ["price", /^(?:unit\s+price|price|rate|unit\s+cost|price\s+each)$/i],
  ["discount", /^(?:disc(?:ount)?\.?(?:\s*%)?|%)$/i],
  ["tax", /^(?:tax|vat|tax\s+amount|vat\s+amount)$/i],
  // A line total INCLUDING tax (e.g. a header "Price Incl VAT" split over several baselines).
  ["totalIncl", /^(?:(?:line\s+)?(?:total|price|amount)\s+incl\.?(?:uding|usive)?\.?\s*(?:of\s+)?(?:vat|tax))$/i],
  ["total", /^(?:total|line\s+total|amount|ext(?:ended)?\.?(?:\s+(?:price|total))?|nett?\s+amount)$/i],
];
/** A unit-of-measure TEXT column ("Unit", "UOM"). Its cells may carry a pack size such as "Pack of 10". */
const UOM_HEADER = /^(?:unit|uom|unit\s+of\s+measure)$/i;
/**
 * A UOM cell: "<unit>", "<unit> of N" or "N <unit>", with <unit> from an allow-list. Money and
 * quantity words (price, qty, R, ZAR, free, x, total, amount, ...) are not units. The PACK SIZE is
 * not validated: Cin7's verified sale-line contract carries no unit of measure, so "Pack of 100"
 * where the product is sold in packs of 10 is NOT detected (residual risk).
 */
const UOM_WORDS = "pack|packs|box|boxes|each|case|cases|roll|rolls|bag|bags|set|sets|pair|pairs|kg|g|m|mm|cm|l|ml|unit|units|pc|pcs|ea";
const UOM_CELL = new RegExp(String.raw`^(?:(?:${UOM_WORDS})(?:\s+of\s+\d{1,4})?|\d{1,4}\s*(?:${UOM_WORDS}))$`, "i");
const roleOf = (label: string): Role | null => ROLE_HEADERS.find(([, re]) => re.test(label.replace(/\s+/g, " ").trim()))?.[0] ?? null;

interface Item {
  kind: "line" | "charge";
  /** 1-based position among all items (lines, then charges): the value of a line-number column. */
  no: number;
  ident: string[];
  /** The line's Cin7 SKU, when it has one (charges have none). */
  sku: string | null;
  qty: number;
  price: number;
  discount: number;
  tax: number;
  total: number;
}

const numEq = (a: number, b: number) => Math.abs(a - b) < 1e-9;
const round2 = (n: number) => Math.round(n * 100) / 100;

function roleMatches(role: Role, v: number, it: Item): boolean {
  const centsEq = (a: number, b: number) => exactCents(a) !== null && exactCents(a) === exactCents(round2(b));
  switch (role) {
    case "lineNo":
      return numEq(v, it.no);
    case "qty":
      return numEq(v, it.qty);
    case "price":
      return numEq(v, it.price) || numEq(v, round2(it.price));
    case "discount":
      return numEq(v, it.discount);
    case "tax":
      return centsEq(v, it.tax);
    case "total":
      return centsEq(v, it.total);
    case "totalIncl":
      return centsEq(v, it.total + it.tax);
  }
}

/** Column patterns accepted when no table header was found, left to right (an optional leading line number). */
function headerlessPatterns(it: Item): Role[][] {
  const withDisc: Role[][] = [["qty", "price", "discount", "total"], ["qty", "price", "discount", "tax", "total"], ["qty", "price", "discount", "total", "tax"]];
  const noDisc: Role[][] = [["qty", "price", "total"], ["qty", "price", "tax", "total"], ["qty", "price", "total", "tax"]];
  const base = it.discount === 0 ? [...noDisc, ...withDisc] : withDisc;
  return [...base, ...base.map((p): Role[] => ["lineNo", ...p])];
}

interface Cell {
  text: string;
  num: number | null;
  /** Horizontal centre, when the layout is known. */
  cx: number | null;
}

interface ParsedRow {
  cells: Cell[];
  nums: number[];
  text: string[];
}

function parseRow(line: string, layout: RowLayout | null): ParsedRow {
  const raw = line.split("\t");
  const boxes = layout && layout.cells.length === raw.length ? layout.cells : null;
  const cells: Cell[] = [];
  raw.forEach((c, i) => {
    const t = c.replace(/\s+/g, " ").trim();
    if (t === "") return;
    cells.push({ text: t, num: numericCell(t), cx: boxes ? (boxes[i].x0 + boxes[i].x1) / 2 : null });
  });
  return { cells, nums: cells.filter((c) => c.num !== null).map((c) => c.num!), text: cells.filter((c) => c.num === null).map((c) => c.text) };
}

/** A text cell may contain digits only inside the item's SKU or name. */
function textDigitsExplained(text: string[], it: Item): boolean {
  return text.every((t) => {
    if (!/\d/.test(t)) return true;
    let rest = ` ${t.toUpperCase()} `;
    for (const id of it.ident) rest = rest.split(id.toUpperCase()).join(" ");
    return !/\d/.test(rest);
  });
}

interface Column {
  label: string;
  x0: number;
  x1: number;
  role: Role | null;
  uom: boolean;
}

/** The table header: columns with roles, positioned (layout) or by order (no layout). */
interface Header {
  index: number;
  /** Indices of fragment rows merged into the header (multi-line column labels). */
  fragments: number[];
  /** A column-header word next to the header that could not be merged: the header is ambiguous. */
  strayHeaderWord: boolean;
  columns: Column[];
  positioned: boolean;
}

const FRAGMENT_MAX_DISTANCE = 25;

function buildHeader(lines: string[], layout: RowLayout[] | null, h: number): Header {
  const hdrCells = lines[h].split("\t");
  const lay = layout?.[h];
  if (!layout || !lay || lay.cells.length !== hdrCells.length) {
    const columns = hdrCells.map((c) => c.replace(/\s+/g, " ").trim()).filter((c) => c !== "").map((label) => ({ label, x0: 0, x1: 0, role: roleOf(label), uom: false }));
    return { index: h, fragments: [], columns, positioned: false, strayHeaderWord: false };
  }
  const columns: Column[] = hdrCells.map((c, i) => ({ label: c.replace(/\s+/g, " ").trim(), x0: lay.cells[i].x0, x1: lay.cells[i].x1, role: null, uom: false })).filter((c) => c.label !== "");
  const fragments: number[] = [];
  // Label fragments on the baselines directly above and below the header row (a header cell such
  // as "Price Incl VAT" set over three lines). Only digit-free rows on the same page, close by.
  //   - a fragment cell over an existing header column is merged only if the merged label maps to
  //     a role;
  //   - a fragment cell over no header column becomes a column only when a cell directly above
  //     and a cell directly below the header overlap each other (a label vertically centred on the
  //     header row) and their joint label maps to a role; a lone fragment never makes a column;
  //   - a fragment row is excluded from label scans only if EVERY cell in it was merged.
  const near = (i: number) => i >= 0 && i < lines.length && !!layout[i] && layout[i].page === lay.page && Math.abs(layout[i].y - lay.y) <= FRAGMENT_MAX_DISTANCE && !/\d/.test(lines[i]) && layout[i].cells.length === lines[i].split("\t").length;
  type Frag = { row: number; label: string; box: CellBox; merged: boolean };
  const fragCells = (i: number): Frag[] =>
    near(i)
      ? lines[i]
          .split("\t")
          .map((c, k) => ({ row: i, label: c.replace(/\s+/g, " ").trim(), box: layout[i].cells[k], merged: false }))
          .filter((f) => f.label !== "")
      : [];
  const above = fragCells(h - 1);
  const below = fragCells(h + 1);
  const overlaps = (a: CellBox, b: { x0: number; x1: number }) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0;
  for (const f of [...above, ...below]) {
    const col = columns.find((c) => overlaps(f.box, c));
    if (!col) continue;
    const merged = f.row < h ? `${f.label} ${col.label}` : `${col.label} ${f.label}`;
    if (roleOf(merged) === null) continue;
    col.label = merged;
    col.x0 = Math.min(col.x0, f.box.x0);
    col.x1 = Math.max(col.x1, f.box.x1);
    f.merged = true;
  }
  for (const a of above) {
    if (a.merged || columns.some((c) => overlaps(a.box, c))) continue;
    const b = below.find((x) => !x.merged && overlaps(x.box, a.box) && !columns.some((c) => overlaps(x.box, c)));
    if (!b) continue;
    const label = `${a.label} ${b.label}`;
    const x0 = Math.min(a.box.x0, b.box.x0);
    const x1 = Math.max(a.box.x1, b.box.x1);
    if (roleOf(label) === null || columns.some((c) => overlaps({ x0, x1 }, c))) continue;
    columns.push({ label, x0, x1, role: null, uom: false });
    a.merged = true;
    b.merged = true;
  }
  for (const [row, cells] of [[h - 1, above], [h + 1, below]] as Array<[number, Frag[]]>) {
    if (cells.length > 0 && cells.every((f) => f.merged)) fragments.push(row);
  }
  // Any other digit-free row within the fragment distance (e.g. two rows up) is never merged, so a
  // column-header word there makes the header ambiguous too.
  const others: Frag[] = [];
  for (let i = h - 4; i <= h + 4; i++) if (i !== h && i !== h - 1 && i !== h + 1) others.push(...fragCells(i));
  const strayHeaderWord = [...above, ...below, ...others].some((f) => !f.merged && (roleOf(f.label) !== null || HEADER_WORD.test(f.label)));
  columns.sort((a, b) => a.x0 - b.x0);
  for (const c of columns) {
    c.role = roleOf(c.label);
    c.uom = UOM_HEADER.test(c.label.replace(/\s+/g, " ").trim());
  }
  return { index: h, fragments, columns, positioned: true, strayHeaderWord };
}

/** Column index for a cell centre: the columns partition the line at the midpoints between them. */
function columnAt(cols: Column[], cx: number): number {
  for (let i = 0; i < cols.length; i++) {
    const right = i + 1 < cols.length ? (cols[i].x1 + cols[i + 1].x0) / 2 : Infinity;
    if (cx < right) return i;
  }
  return cols.length - 1;
}

/** Column headings under which a line's own all-digit SKU may be printed (see rowFitsItem). */
const IDENT_COLUMN = /^(?:sku|code|item|item\s+code|product|product\s+code|stock\s+code|description|desc\.?)$/i;

function rowFitsItem(r: ParsedRow, it: Item, header: Header | null, identByWrap = false): boolean {
  // An all-digit SKU (e.g. "2222", common in real Cin7 data) parses as a number. With cell
  // positions it is treated as the line's identifier ONLY when it equals this line's own Cin7 SKU
  // exactly AND sits in a column with no numeric role (the SKU/description column); every amount
  // must still sit in, and match, its own role column. Found on the live sandbox run, 2026-12-04.
  // Independent review: only ONE such cell per row, and only under an identifier heading
  // (SKU / Code / Item / Product / Description). Any other role-less column (e.g. "Free",
  // "Disc Amt") must not be able to print a number that is silently ignored.
  const skuCandidate = (c: Cell) => {
    if (it.sku === null || c.num === null || flat(c.text) !== flat(it.sku) || !header?.positioned || c.cx === null) return false;
    const col = header.columns[columnAt(header.columns, c.cx)];
    return col.role === null && IDENT_COLUMN.test(col.label.replace(/\s+/g, " ").trim());
  };
  const skuCells = r.cells.filter(skuCandidate);
  const skuCell = (c: Cell) => skuCells.length === 1 && skuCells[0] === c;
  const identText = [...r.text, ...r.cells.filter(skuCell).map((c) => c.text)];
  // identByWrap: the caller already proved this row's name EXACTLY from its wrapped lines (wrapMatch).
  if (!identByWrap && !it.ident.some((id) => cellContainsPhrase(identText, id))) return false;
  // Digits in text cells must be part of the SKU or name, except a pack size in a positioned UOM column
  // (real Cin7/Aspose templates print e.g. "Pack of 10" there). UOM text is not validated against Cin7.
  const inUom = (c: Cell) => !!header?.positioned && c.cx !== null && header.columns[columnAt(header.columns, c.cx)].uom && UOM_CELL.test(c.text);
  if (!textDigitsExplained(r.cells.filter((c) => c.num === null && !inUom(c)).map((c) => c.text), it)) return false;
  if (!header) {
    const fits = (roles: Role[]) => roles.length === r.nums.length && roles.every((role, i) => roleMatches(role, r.nums[i], it));
    return headerlessPatterns(it).some(fits);
  }
  const roles = header.columns.map((c) => c.role);
  if (it.discount !== 0 && !roles.includes("discount")) return false;
  if (!header.positioned) {
    const numRoles = roles.filter((x): x is Role => x !== null);
    return numRoles.length === r.nums.length && numRoles.every((role, i) => roleMatches(role, r.nums[i], it));
  }
  // Positioned: every numeric cell sits in a role column and matches it; qty, price and a total are present.
  const seen = new Set<Role>();
  for (const c of r.cells) {
    if (c.num === null || skuCell(c)) continue;
    if (c.cx === null) return false;
    const role = header.columns[columnAt(header.columns, c.cx)].role;
    if (!role || seen.has(role) || !roleMatches(role, c.num, it)) return false;
    seen.add(role);
  }
  return seen.has("qty") && seen.has("price") && (seen.has("total") || seen.has("totalIncl")) && (it.discount === 0 || seen.has("discount"));
}

interface RowReport {
  lines: "PASS" | "UNVERIFIED";
  charges: "PASS" | "UNVERIFIED";
  count: "PASS" | "UNVERIFIED";
  header: "PASS" | "UNVERIFIED";
}

/**
 * Row-anchored matching. Each Cin7 line / charge must own one DISTINCT row, BELOW the table header
 * when there is one, whose text cells carry its SKU, name or description (a text cell may hold
 * digits only inside that SKU or name) and whose numbers are exactly its line number (if a "#"
 * column exists), quantity, unit price, discount (required if non-zero), tax (if printed) and total
 * (or total including tax under a "... incl VAT" column).
 *   - With cell positions (from inspectPdf), each number is placed in the header column whose
 *     span it falls in; header labels split over adjacent baselines are merged by position.
 *   - Without positions, the header's role columns are read in order; with no header, left to
 *     right as [#] qty, price, [discount], [tax], total.
 * More than one header row, or a header that does not map quantity, unit price and a total, is
 * UNVERIFIED. The number of item-like rows (not header, fragment or summary rows; with two or
 * more numbers, or a money amount at least the smallest line total) must equal lines + charges.
 */
interface HeaderInfo {
  header: Header | null;
  ok: boolean;
  /** Header row and its label-fragment rows. */
  skip: Set<number>;
}

/** The single table header (with merged label fragments), or not ok when ambiguous or unmapped. */
function locateHeader(lines: string[], aligned: RowLayout[] | null): HeaderInfo {
  const headerIdxs = lines.map((l, i) => (isHeaderRow(l.split("\t").map((c) => c.replace(/\s+/g, " ").trim())) ? i : -1)).filter((i) => i >= 0);
  if (headerIdxs.length > 1) return { header: null, ok: false, skip: new Set(headerIdxs) };
  if (headerIdxs.length === 0) return { header: null, ok: true, skip: new Set() };
  const header = buildHeader(lines, aligned, headerIdxs[0]);
  const roles = header.columns.map((c) => c.role);
  const ok = !header.strayHeaderWord && roles.includes("qty") && roles.includes("price") && (roles.includes("total") || roles.includes("totalIncl"));
  return { header, ok, skip: new Set([header.index, ...header.fragments]) };
}

/** Largest baseline step between a row and its continuation line (a wrapped name), in PDF units. */
const WRAP_MAX_GAP = 16;
const WRAP_MAX_LINES = 3;

/**
 * A long product name that the quote template wrapped onto further baselines (Cin7 prints do this).
 * Only when a row cannot be identified on its own: the row's identifier-column text plus SOME of its
 * continuation lines, in reading order, must equal the line's Cin7 name (or a charge's description)
 * EXACTLY. Continuation lines are text-only rows directly above/below, same page, within
 * WRAP_MAX_GAP per step, below the header, not summary rows, every cell under an identifier
 * heading (SKU / Code / Item / Product / Description), and not already claimed by another item.
 * Returns the continuation row indices used, or null. Independent review (W1): a row that prints
 * another product's name, or two items sharing one continuation, must never pass.
 */
function wrapMatch(i: number, it: Item, rows: ParsedRow[], lines: string[], aligned: RowLayout[] | null, header: Header | null, skip: Set<number>, claimed: Set<number>, isSummaryRow: (line: string) => boolean): number[] | null {
  if (!aligned || !header?.positioned) return null;
  const identCol = (c: Cell) => c.cx !== null && IDENT_COLUMN.test(header.columns[columnAt(header.columns, c.cx)].label.replace(/\s+/g, " ").trim());
  const continuation = (j: number, from: number) =>
    j > header.index && j < rows.length && !skip.has(j) && !claimed.has(j) && !isSummaryRow(lines[j]) && aligned[j].page === aligned[from].page &&
    Math.abs(aligned[j].y - aligned[from].y) <= WRAP_MAX_GAP && rows[j].cells.length > 0 && rows[j].cells.every((c) => c.num === null && identCol(c));
  const above: number[] = [];
  for (let j = i - 1, from = i; above.length < WRAP_MAX_LINES && continuation(j, from); from = j, j--) above.push(j);
  const below: number[] = [];
  for (let j = i + 1, from = i; below.length < WRAP_MAX_LINES && continuation(j, from); from = j, j++) below.push(j);
  if (!above.length && !below.length) return null;
  // The row's own identifier text, minus a cell that is exactly this line's SKU (its own column).
  const own = rows[i].cells.filter((c) => c.num === null && identCol(c) && (it.sku === null || flat(c.text) !== flat(it.sku))).map((c) => c.text);
  const names = it.ident.filter((id) => it.sku === null || flat(id) !== flat(it.sku)).map(flat);
  const textOf = (j: number) => rows[j].cells.filter((c) => it.sku === null || flat(c.text) !== flat(it.sku)).map((c) => c.text).join(" ");
  for (let a = 0; a <= above.length; a++) {
    for (let b = 0; b <= below.length; b++) {
      if (a + b === 0) continue;
      const used = [...above.slice(0, a).reverse(), ...below.slice(0, b)];
      const joined = flat([...above.slice(0, a).reverse().map(textOf), ...own, ...below.slice(0, b).map(textOf)].join(" "));
      if (names.includes(joined)) return used;
    }
  }
  return null;
}

function matchRows(lines: string[], snapshot: QuoteSnapshot, isSummaryRow: (line: string) => boolean, aligned: RowLayout[] | null, hi: HeaderInfo): RowReport {
  const rows = lines.map((l, i) => parseRow(l, aligned ? aligned[i] : null));
  const header = hi.header;
  const headerOk = hi.ok;
  const items: Item[] = [
    ...snapshot.lines.map((l): Omit<Item, "no"> => ({ kind: "line", ident: [l.sku, l.name].filter((x): x is string => !!x), sku: l.sku || null, qty: l.quantity, price: l.price, discount: l.discount, tax: l.tax, total: l.total })),
    ...snapshot.additionalCharges.map((c): Omit<Item, "no"> => ({ kind: "charge", ident: c.description ? [c.description] : [], sku: null, qty: c.quantity, price: c.price, discount: c.discount, tax: c.tax, total: c.total })),
  ].map((it, i) => ({ ...it, no: i + 1 }));
  const skip = hi.skip;
  const used = new Set<number>();
  /** Continuation lines of wrapped names, each owned by exactly one item. */
  const claimed = new Set<number>();
  let linesOk = headerOk;
  let chargesOk = headerOk;
  if (headerOk) {
    for (const it of items) {
      const eligible = (i: number) => !skip.has(i) && !used.has(i) && !claimed.has(i) && (!header || i > header.index);
      let idx = rows.findIndex((r, i) => eligible(i) && rowFitsItem(r, it, header));
      if (idx === -1) {
        // A wrapped long name (wrapMatch): exact name from the row plus continuation lines, amounts on the row.
        for (let i = 0; i < rows.length && idx === -1; i++) {
          if (!eligible(i) || rows[i].nums.length === 0) continue;
          const cont = wrapMatch(i, it, rows, lines, aligned, header, skip, new Set([...claimed, ...used]), isSummaryRow);
          if (cont && rowFitsItem(rows[i], it, header, true)) {
            idx = i;
            for (const j of cont) claimed.add(j);
          }
        }
      }
      if (idx === -1) {
        if (it.kind === "line") linesOk = false;
        else chargesOk = false;
      } else used.add(idx);
    }
  }
  const minTotal = Math.min(...items.map((it) => exactCents(it.total) ?? Infinity));
  // In or below the table (after the header; the whole document when there is none), ANY row with
  // a two-decimal money cell is an item row unless it is a summary row. Elsewhere, rows with two
  // numbers or a money amount at least the smallest line total.
  const tableStart = header ? header.index + 1 : 0;
  const twoDecimalMoney = (c: Cell) => /^(?:ZAR|R)?\s?-?[\d ,\u00a0\u202f]*\d[.,]\d{2}$/.test(c.text) && readMoneyCell(c.text).kind === "amount";
  const itemLike = rows.filter((r, i) => {
    if (skip.has(i) || isSummaryRow(lines[i])) return false;
    if (r.nums.length >= 2) return true;
    if (i >= tableStart && r.cells.some(twoDecimalMoney)) return true;
    return r.cells.some((c) => /\d[.,]\d{2}(?!\d)/.test(c.text) && centsIn(c.text).some((ct) => Math.abs(ct) >= minTotal));
  }).length;
  return {
    lines: linesOk ? "PASS" : "UNVERIFIED",
    charges: chargesOk ? "PASS" : "UNVERIFIED",
    count: itemLike === items.length ? "PASS" : "UNVERIFIED",
    header: headerOk ? "PASS" : "UNVERIFIED",
  };
}

/** A row that carries a summary/money label word: its amounts are "labelled-looking". */
const LABEL_WORD = /\b(?:total|totals|amount|balance|due|payable|sum|nett?|grand|subtotal|vat|tax|price|value|charge|fee|deposit)\b/i;

const statusCheck = (name: string, status: CheckStatus, reason?: string): Check => (status === "PASS" ? { name, status } : { name, status, reason });

/**
 * `layout` (from inspectPdf, aligned one-to-one with `lines`) enables column-faithful table
 * matching; without it the matcher falls back to column order.
 */
export function matchQuotePdf(lines: string[], snapshot: QuoteSnapshot, layout: RowLayout[] | null = null): PdfMatchReport {
  const checks: Check[] = [];
  const aligned = layout && layout.length === lines.length ? layout : null;
  const hi = locateHeader(lines, aligned);
  const all = lines.join("\n");
  const allCells = lines.flatMap((l) => l.split("\t"));
  const amountSet = new Set(lines.flatMap((l) => centsIn(l)));
  const has = (n: number) => {
    const c = exactCents(n);
    return c !== null && amountSet.has(c);
  };

  // 0. There must be a text layer to read (a scanned image cannot be matched).
  checks.push(all.replace(/\s/g, "").length >= MIN_TEXT_CHARS ? statusCheck("pdf_text_layer", "PASS") : statusCheck("pdf_text_layer", "UNVERIFIED", "no_text_layer"));

  // 1. No unfilled template fields.
  const placeholders = all.match(PLACEHOLDER) ?? [];
  checks.push(placeholders.length === 0 ? statusCheck("no_unfilled_template_fields", "PASS") : statusCheck("no_unfilled_template_fields", "FAIL", "unfilled_placeholders"));

  // 1b. Cin7's default three-column totals block, verified column by column (see splitSummaryBlock).
  const block = splitSummaryBlock(lines, snapshot);
  if (block) checks.push(statusCheck("summary_block_matches_cin7", block.status, block.reason));
  const labelSkip = new Set<number>([...hi.skip, ...(block?.rows ?? [])]);

  // 2. Every grand-total label resolves, and every amount beside one equals the Cin7 Total.
  const grand = scanLabel(lines, GRAND, NOT_GRAND, labelSkip);
  const grandCheck = labelledCheck("labelled_total_equals_cin7_total", grand, snapshot.total, true)!;
  // A verified block carries the grand total; a missing label elsewhere is then not a gap.
  checks.push(grand.hits === 0 && block?.status === "PASS" ? statusCheck("labelled_total_equals_cin7_total", "PASS") : grandCheck);

  // 3/4. Sub-total and tax labels, when the document has them, resolve and match.
  const sub = labelledCheck("labelled_subtotal_equals_cin7", scanLabel(lines, SUBTOTAL, null, labelSkip), snapshot.totalBeforeTax, false);
  if (sub) checks.push(sub);
  const tax = labelledCheck("labelled_tax_equals_cin7", scanLabel(lines, TAX, NOT_TAX, labelSkip), snapshot.tax, false);
  if (tax) checks.push(tax);
  // Cin7's total discount: list price minus line total, summed over lines and charges.
  const cin7Discount = round2([...snapshot.lines, ...snapshot.additionalCharges].reduce((acc, x) => acc + (round2(x.quantity * x.price) - x.total), 0));
  const disc = labelledCheck("labelled_discount_equals_cin7", scanLabel(lines, DISCOUNT, null, labelSkip), cin7Discount, false, true);
  if (disc) checks.push(disc);
  // Cin7's "Prepayments Total" and "Due / (Credit)" rows outside a verified block: prepayments must
  // be 0.00 (a quote with prepayments is not supported) and the amount due must equal the total.
  const prepaidScan = scanLabel(lines, PREPAID, null, labelSkip);
  const dueScan = scanLabel(lines, DUE, null, labelSkip);
  if (snapshot.prepayments.length > 0 && prepaidScan.hits + dueScan.hits > 0) {
    checks.push(statusCheck("labelled_prepayments_equal_cin7", "UNVERIFIED", "prepayments_unsupported"));
  } else {
    const pre = labelledCheck("labelled_prepayments_equal_cin7", prepaidScan, 0, false);
    if (pre) checks.push(pre);
    const due = labelledCheck("labelled_due_equals_cin7", dueScan, snapshot.total, false);
    if (due) checks.push(due);
  }

  // 5. Quote identity: Order.SaleOrderNumber, as a whole identifier.
  if (!snapshot.orderNumber) checks.push(statusCheck("order_number_in_pdf", "UNVERIFIED", "no_order_number_in_cin7"));
  else checks.push(containsIdentifier(all, snapshot.orderNumber) ? statusCheck("order_number_in_pdf", "PASS") : statusCheck("order_number_in_pdf", "FAIL", "order_number_missing"));

  // 6. Customer name, ending its cell (not a prefix of a longer name).
  checks.push(cellEndsWithPhrase(allCells, snapshot.customer) ? statusCheck("customer_in_pdf", "PASS") : statusCheck("customer_in_pdf", "FAIL", "customer_missing"));

  // 7. Terms and memo, when Cin7 has them.
  if (snapshot.terms && snapshot.terms.trim() !== "") {
    checks.push(cellContainsPhrase(allCells, snapshot.terms) ? statusCheck("terms_in_pdf", "PASS") : statusCheck("terms_in_pdf", "UNVERIFIED", "terms_not_found"));
  }
  if (snapshot.memo && snapshot.memo.trim() !== "") {
    checks.push(cellContainsPhrase([lines.map((l) => l.replace(/\t/g, " ")).join(" ")], snapshot.memo) ? statusCheck("memo_in_pdf", "PASS") : statusCheck("memo_in_pdf", "UNVERIFIED", "memo_not_found"));
  }

  // 8. The sub-total and tax amounts are printed somewhere (exact cents).
  checks.push(has(snapshot.totalBeforeTax) ? statusCheck("total_before_tax_in_pdf", "PASS") : statusCheck("total_before_tax_in_pdf", "FAIL", "amount_missing"));
  checks.push(has(snapshot.tax) ? statusCheck("tax_in_pdf", "PASS") : statusCheck("tax_in_pdf", "FAIL", "amount_missing"));

  // 9. Every line and charge: total printed, and one distinct, column-consistent row each; no extra item rows.
  const isSummaryRow = (line: string) => summaryRow(line);
  // Rows of the totals block are never items (its own check above decides whether it is valid).
  const rowReport = matchRows(lines, snapshot, isSummaryRow, aligned, { ...hi, skip: labelSkip });
  checks.push(statusCheck("item_table_header", rowReport.header, "header_ambiguous_or_unmapped"));
  if (snapshot.lines.length > 0) {
    checks.push(snapshot.lines.every((l) => has(l.total)) ? statusCheck("line_totals_in_pdf", "PASS") : statusCheck("line_totals_in_pdf", "FAIL", "line_total_missing"));
    checks.push(statusCheck("line_rows_in_pdf", rowReport.lines, "line_row_not_found"));
  }
  if (snapshot.additionalCharges.length > 0) {
    checks.push(snapshot.additionalCharges.every((c) => has(c.total)) ? statusCheck("charge_totals_in_pdf", "PASS") : statusCheck("charge_totals_in_pdf", "FAIL", "charge_total_missing"));
    checks.push(statusCheck("charge_rows_in_pdf", rowReport.charges, "charge_row_not_found"));
  }
  checks.push(statusCheck("item_row_count", rowReport.count, "item_row_count_mismatch"));

  // 10. No unexplained large amount on a labelled row: any amount at least as large as the
  // largest line total, on a row carrying a money label word, must be a Cin7 value.
  const cin7Cents = new Set(
    [snapshot.total, snapshot.totalBeforeTax, snapshot.tax, ...snapshot.lines.flatMap((l) => [l.total, l.tax, round2(l.price)]), ...snapshot.additionalCharges.flatMap((c) => [c.total, c.tax, round2(c.price)])]
      .map(exactCents)
      .filter((c): c is number => c !== null),
  );
  const maxLine = Math.max(0, ...[...snapshot.lines, ...snapshot.additionalCharges].map((x) => exactCents(x.total) ?? 0));
  const unexplained = lines.some((l, li) => {
    if (block?.status === "PASS" && block.rows.has(li)) return false; // verified column by column above
    const cells = l.split("\t").map((c) => collapseLetterSpacing(c.replace(/\s+/g, " ").trim()));
    if (!cells.some((c) => LABEL_WORD.test(c) && numericCell(c) === null)) return false;
    return cells.some((c) => {
      const a = readMoneyCell(c);
      return a.kind === "amount" && Math.abs(a.cents) >= maxLine && !cin7Cents.has(a.cents);
    });
  });
  checks.push(unexplained ? statusCheck("no_unexplained_labelled_amount", "UNVERIFIED", "labelled_amount_not_a_cin7_value") : statusCheck("no_unexplained_labelled_amount", "PASS"));

  return {
    verdict: checks.every((c) => c.status === "PASS") ? "PASS" : "BLOCKED",
    checks,
    stats: { lines: lines.length, grandTotalLabels: grand.hits, grandTotalAmounts: grand.cents.length, placeholders: placeholders.length },
  };
}
