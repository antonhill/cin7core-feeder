import type { QuoteSnapshot } from "./normalize";
import type { Check, CheckStatus } from "./validate";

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
const SUBTOTAL = /^(?:sub\s*-?\s*total|nett?\s+total|total\s+(?:before\s+(?:tax|vat)|excl\.?(?:uding)?\s*(?:vat|tax)?|ex\.?\s*(?:vat|tax)))\s*:?/i;
const TAX = /^(?:total\s+(?:tax|vat)|(?:vat|tax)(?:\s*(?:amount|@?\s*\(?\s*\d{1,2}(?:\.\d+)?\s*%\s*\)?))?)\s*:?/i;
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

function scanLabel(lines: string[], label: RegExp, exclude: RegExp | null): LabelScan {
  const res: LabelScan = { hits: 0, cents: [], unreadable: 0 };
  for (const line of lines) {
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

function labelledCheck(name: string, scan: LabelScan, expected: number, required: boolean): Check | null {
  if (scan.hits === 0) return required ? { name, status: "UNVERIFIED", reason: "no_labelled_amount_found" } : null;
  const want = exactCents(expected);
  if (want === null) return { name, status: "UNVERIFIED", reason: "cin7_amount_not_whole_cents" };
  if (scan.cents.some((c) => c !== want)) return { name, status: "FAIL", reason: "labelled_amount_differs" };
  if (scan.unreadable > 0) return { name, status: "UNVERIFIED", reason: "labelled_amount_unreadable" };
  return { name, status: "PASS" };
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

type Role = "qty" | "price" | "discount" | "tax" | "total";
const ROLE_HEADERS: Array<[Role, RegExp]> = [
  ["qty", /^(?:qty|quantity|units?|no\.?\s+of\s+units)$/i],
  ["price", /^(?:unit\s+price|price|rate|unit\s+cost|price\s+each)$/i],
  ["discount", /^(?:disc(?:ount)?\.?(?:\s*%)?|%)$/i],
  ["tax", /^(?:tax|vat|tax\s+amount|vat\s+amount)$/i],
  ["total", /^(?:total|line\s+total|amount|ext(?:ended)?\.?(?:\s+(?:price|total))?|nett?\s+amount)$/i],
];

interface Item {
  kind: "line" | "charge";
  ident: string[];
  qty: number;
  price: number;
  discount: number;
  tax: number;
  total: number;
}

const numEq = (a: number, b: number) => Math.abs(a - b) < 1e-9;
const round2 = (n: number) => Math.round(n * 100) / 100;

function roleMatches(role: Role, v: number, it: Item): boolean {
  switch (role) {
    case "qty":
      return numEq(v, it.qty);
    case "price":
      return numEq(v, it.price) || numEq(v, round2(it.price));
    case "discount":
      return numEq(v, it.discount);
    case "tax":
      return exactCents(v) !== null && exactCents(v) === exactCents(it.tax);
    case "total":
      return exactCents(v) !== null && exactCents(v) === exactCents(it.total);
  }
}

/** Column patterns accepted when no table header was found, left to right. */
function headerlessPatterns(it: Item): Role[][] {
  const withDisc: Role[][] = [["qty", "price", "discount", "total"], ["qty", "price", "discount", "tax", "total"], ["qty", "price", "discount", "total", "tax"]];
  const noDisc: Role[][] = [["qty", "price", "total"], ["qty", "price", "tax", "total"], ["qty", "price", "total", "tax"]];
  return it.discount === 0 ? [...noDisc, ...withDisc] : withDisc;
}

interface ParsedRow {
  cells: string[];
  nums: number[];
  text: string[];
}

function parseRow(line: string): ParsedRow {
  const cells = line.split("\t").map((c) => c.replace(/\s+/g, " ").trim()).filter((c) => c !== "");
  const nums: number[] = [];
  const text: string[] = [];
  for (const c of cells) {
    const n = numericCell(c);
    if (n === null) text.push(c);
    else nums.push(n);
  }
  return { cells, nums, text };
}

function rowFitsItem(r: ParsedRow, it: Item, headerRoles: Role[] | null): boolean {
  if (!it.ident.some((id) => cellContainsPhrase(r.text, id))) return false;
  const fits = (roles: Role[]) => roles.length === r.nums.length && roles.every((role, i) => roleMatches(role, r.nums[i], it));
  if (headerRoles && headerRoles.length > 0) return (it.discount === 0 || headerRoles.includes("discount")) && fits(headerRoles);
  return headerlessPatterns(it).some(fits);
}

interface RowReport {
  lines: "PASS" | "UNVERIFIED";
  charges: "PASS" | "UNVERIFIED";
  count: "PASS" | "UNVERIFIED";
}

/**
 * Row-anchored matching. Each Cin7 line / charge must own one DISTINCT row whose text cells carry
 * its SKU, name or description and whose numeric cells are exactly its quantity, unit price,
 * discount (where printed or non-zero), tax (where printed) and total, in the column order of the
 * table header when one is found, otherwise left to right as qty, price, [discount], [tax], total.
 * Numbers inside text cells (e.g. "x 2 pack" in a name) are ignored. The number of item-like rows
 * (three or more numeric cells, not a summary label row) must equal lines + charges.
 */
function matchRows(lines: string[], snapshot: QuoteSnapshot, isSummaryRow: (line: string) => boolean): RowReport {
  const rows = lines.map(parseRow);
  const headerIdx = lines.findIndex((l) => isHeaderRow(l.split("\t").map((c) => c.replace(/\s+/g, " ").trim())));
  let headerRoles: Role[] | null = null;
  if (headerIdx >= 0) {
    headerRoles = [];
    for (const c of rows[headerIdx].cells) {
      const role = ROLE_HEADERS.find(([, re]) => re.test(c));
      if (role) headerRoles.push(role[0]);
    }
  }
  const items: Item[] = [
    ...snapshot.lines.map((l): Item => ({ kind: "line", ident: [l.sku, l.name].filter((x): x is string => !!x), qty: l.quantity, price: l.price, discount: l.discount, tax: l.tax, total: l.total })),
    ...snapshot.additionalCharges.map((c): Item => ({ kind: "charge", ident: c.description ? [c.description] : [], qty: c.quantity, price: c.price, discount: c.discount, tax: c.tax, total: c.total })),
  ];
  const used = new Set<number>();
  let linesOk = true;
  let chargesOk = true;
  for (const it of items) {
    const idx = rows.findIndex((r, i) => i !== headerIdx && !used.has(i) && rowFitsItem(r, it, headerRoles));
    if (idx === -1) {
      if (it.kind === "line") linesOk = false;
      else chargesOk = false;
    } else used.add(idx);
  }
  const itemLike = rows.filter((r, i) => i !== headerIdx && r.nums.length >= 3 && !isSummaryRow(lines[i])).length;
  return { lines: linesOk ? "PASS" : "UNVERIFIED", charges: chargesOk ? "PASS" : "UNVERIFIED", count: itemLike === items.length ? "PASS" : "UNVERIFIED" };
}

/** A row that carries a summary/money label word: its amounts are "labelled-looking". */
const LABEL_WORD = /\b(?:total|totals|amount|balance|due|payable|sum|nett?|grand|subtotal|vat|tax|price|value|charge|fee|deposit)\b/i;

const statusCheck = (name: string, status: CheckStatus, reason?: string): Check => (status === "PASS" ? { name, status } : { name, status, reason });

export function matchQuotePdf(lines: string[], snapshot: QuoteSnapshot): PdfMatchReport {
  const checks: Check[] = [];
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

  // 2. Every grand-total label resolves, and every amount beside one equals the Cin7 Total.
  const grand = scanLabel(lines, GRAND, NOT_GRAND);
  checks.push(labelledCheck("labelled_total_equals_cin7_total", grand, snapshot.total, true)!);

  // 3/4. Sub-total and tax labels, when the document has them, resolve and match.
  const sub = labelledCheck("labelled_subtotal_equals_cin7", scanLabel(lines, SUBTOTAL, null), snapshot.totalBeforeTax, false);
  if (sub) checks.push(sub);
  const tax = labelledCheck("labelled_tax_equals_cin7", scanLabel(lines, TAX, NOT_TAX), snapshot.tax, false);
  if (tax) checks.push(tax);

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
  const isSummaryRow = (line: string) => [GRAND, SUBTOTAL, TAX].some((re) => scanLabel([line], re, null).hits > 0);
  const rowReport = matchRows(lines, snapshot, isSummaryRow);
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
  const unexplained = lines.some((l) => {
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
