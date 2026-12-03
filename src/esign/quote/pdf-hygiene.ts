import { inflateSync, constants as zlibConstants } from "node:zlib";
import { getDocumentProxy, getResolvedPDFJS } from "unpdf";
import { buildLines, type TextRun } from "./pdf-text";

/**
 * PDF hygiene (threat T1a) and text extraction, applied to EVERY PDF: a Cin7 attachment proves
 * nothing about its content, because any Cin7 user can attach any file.
 *
 * A PDF is rejected if it carries anything that can make what is rendered differ from what the
 * matcher read, or that can act on the viewer:
 *   - annotations of ANY visibility (including hidden / print-only / no-view ones), JavaScript at
 *     document OR page level, any additional-actions (/AA) or /OpenAction ACTION, and the action
 *     types /Launch, /URI, /SubmitForm, /ImportData, /GoToR, /GoToE, /Named, /RichMedia, /Sound,
 *     /Movie, /Rendition, /Hide, /SetOCGState, /Trans;
 *   - embedded files, optional-content layers, AcroForm/XFA fields, encryption;
 *   - more than one revision (incremental updates);
 *   - HIDDEN TEXT (reviewer option B): text drawn with a rendering mode other than 0 (fill), in a
 *     near-white fill colour, with a fill alpha below 0.5, with horizontal scaling at or below 10%,
 *     with a pattern fill, at a size below 2 pt, or positioned outside the page's crop/media box
 *     (detected as drawn glyphs that pdf.js dropped from the extracted text);
 *   - a simple-font ToUnicode CMap that maps a digit code to a different digit (or a non-digit
 *     code to a digit): text that extracts as one number and renders as another.
 * Size, page-count, parse-time and decompression limits bound a hostile file.
 *
 * Three layers each reject:
 *   1. a byte scan of the raw file;
 *   2. the same byte rules over EVERY Flate-decoded stream (object streams, content streams,
 *      CMaps), so names hidden in compressed PDF-1.5 object streams are seen; a stream with a
 *      filter this module cannot decode (other than an image codec) is refused;
 *   3. a pdf.js structural read: annotations (intent "any"), document and page JS actions, the
 *      open action, attachments, optional content, form fields, the operator list (hidden-text
 *      rules) and text positions.
 *
 * NOT covered (accepted residual risk, to be recorded in the design): a wrong amount drawn as an
 * IMAGE or as VECTOR PATHS (over or instead of correct text), text covered by an opaque shape,
 * text hidden by a clipping path or a non-white page background, and digit re-mapping inside a
 * CID (two-byte, e.g. Identity-H) embedded font, whose glyph shapes cannot be compared with their
 * ToUnicode values without rendering.
 *
 * Linearized ("fast web view") files carry a second xref section and are rejected as
 * MULTIPLE_REVISIONS. That fails closed; it is not an exemption to be added casually.
 *
 * Server-side only by use (pdf.js parsing, zlib). No provider imports. No override parameter.
 */
export interface PdfLimits {
  maxBytes: number;
  maxPages: number;
  /** Wall-clock budget for the structural parse and text extraction. See the note in inspectPdf. */
  parseTimeoutMs: number;
  /** Total bytes all Flate streams together may inflate to (default DEFAULT_MAX_INFLATED_BYTES). */
  maxInflatedBytes?: number;
  /** Per-stream ceiling on inflated size / compressed size (default DEFAULT_MAX_INFLATE_RATIO). */
  maxInflateRatio?: number;
}

export const DEFAULT_PDF_LIMITS: PdfLimits = { maxBytes: 10 * 1024 * 1024, maxPages: 20, parseTimeoutMs: 10_000 };
export const DEFAULT_MAX_INFLATED_BYTES = 50 * 1024 * 1024;
export const DEFAULT_MAX_INFLATE_RATIO = 200;

export type HygieneCode =
  | "EMPTY"
  | "TOO_LARGE"
  | "NOT_A_PDF"
  | "ENCRYPTED"
  | "PARSE_ERROR"
  | "PARSE_TIMEOUT"
  | "TOO_MANY_PAGES"
  | "ANNOTATIONS"
  | "JAVASCRIPT"
  | "ACTIVE_CONTENT"
  | "EMBEDDED_FILES"
  | "OPTIONAL_CONTENT"
  | "ACROFORM"
  | "MULTIPLE_REVISIONS"
  | "DECOMPRESSION_LIMIT"
  | "UNSCANNABLE_STREAM"
  | "HIDDEN_TEXT"
  | "GLYPH_REMAP";

export interface HygieneViolation {
  code: HygieneCode;
  layer: "bytes" | "streams" | "structure";
}

export interface PdfInspection {
  hygiene: { status: "PASS" | "FAIL"; violations: HygieneViolation[]; pageCount: number | null };
  /** Reading lines (see pdf-text.ts). Null unless hygiene PASSED. */
  lines: string[] | null;
}

// A PDF name token ends at whitespace or a delimiter.
const END = String.raw`(?=[\s()<>\[\]{}/%]|$)`;
const BYTE_RULES: Array<[HygieneCode, RegExp]> = [
  ["ENCRYPTED", new RegExp(String.raw`/Encrypt${END}`)],
  ["JAVASCRIPT", new RegExp(String.raw`/(?:JavaScript|JS)${END}`)],
  ["ACTIVE_CONTENT", new RegExp(String.raw`/(?:AA|Launch|URI|SubmitForm|ImportData|RichMedia|GoToR|GoToE|Named|Sound|Movie|Rendition|Hide|SetOCGState|Trans)${END}`)],
  // An /OpenAction that is an explicit destination array ("/OpenAction [3 0 R /Fit]") is benign;
  // an action dictionary or an indirect reference (which could be one) is not.
  ["ACTIVE_CONTENT", new RegExp(String.raw`/OpenAction${END}(?!\s*\[)`)],
  ["EMBEDDED_FILES", new RegExp(String.raw`/(?:EmbeddedFiles?|FileAttachment)${END}`)],
  ["OPTIONAL_CONTENT", new RegExp(String.raw`/(?:OCProperties|OCG|OCMD|OC)${END}`)],
  ["ACROFORM", new RegExp(String.raw`/(?:AcroForm|XFA)${END}`)],
  // "/Annots []" (an explicitly empty array) is harmless; any other /Annots value is not.
  ["ANNOTATIONS", new RegExp(String.raw`/Annots${END}(?!\s*\[\s*\])`)],
];

const IMAGE_FILTERS = new Set(["DCTDecode", "JPXDecode", "CCITTFaxDecode", "JBIG2Decode"]);

function countOf(hay: string, needle: string): number {
  let n = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
}

const unescapeNames = (s: string) => s.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

function applyByteRules(text: string, layer: HygieneViolation["layer"], out: HygieneViolation[]): void {
  const t = unescapeNames(text);
  for (const [code, re] of BYTE_RULES) if (re.test(t)) out.push({ code, layer });
}

/**
 * Checks single-byte ToUnicode mappings for digit substitution: a code in 0x30..0x39 must map to
 * that same digit, and no other code may map to a digit. Two-byte (CID) codes cannot be judged
 * this way and are left to the residual risk noted above. Exported for tests.
 */
export function toUnicodeRemapsDigits(cmap: string): boolean {
  const isDigit = (u: number) => u >= 0x30 && u <= 0x39;
  const bad = (code: number, uni: number) => (isDigit(code) && uni !== code) || (!isDigit(code) && isDigit(uni));
  const hexes = (s: string) => [...s.matchAll(/<([0-9A-Fa-f]*)>/g)].map((m) => m[1]);
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    const h = hexes(block[1]);
    for (let i = 0; i + 1 < h.length; i += 2) {
      if (h[i].length !== 2) continue;
      const dst = h[i + 1];
      if (dst.length === 4 && bad(parseInt(h[i], 16), parseInt(dst, 16))) return true;
    }
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<[0-9A-Fa-f]+>|\[[^\]]*\])/g)) {
      if (m[1].length !== 2) continue;
      const lo = parseInt(m[1], 16);
      const hi = parseInt(m[2], 16);
      if (hi < lo || hi - lo > 255) return true;
      const dsts = m[3].startsWith("[") ? hexes(m[3]).map((d) => parseInt(d.slice(0, 4), 16)) : null;
      const start = dsts ? 0 : parseInt(m[3].slice(1, 5), 16);
      for (let c = lo; c <= hi; c++) {
        const uni = dsts ? dsts[c - lo] : start + (c - lo);
        if (uni !== undefined && bad(c, uni)) return true;
      }
    }
  }
  return false;
}

/**
 * Layers 1 and 2: raw byte scan, then every Flate stream inflated (bounded) and scanned with the
 * same rules, plus the ToUnicode digit check. Exported for tests.
 */
export function scanPdfBytes(bytes: Uint8Array, limits: Pick<PdfLimits, "maxInflatedBytes" | "maxInflateRatio"> = {}): HygieneViolation[] {
  const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  const out: HygieneViolation[] = [];
  applyByteRules(raw, "bytes", out);
  if (countOf(raw, "%%EOF") > 1 || countOf(raw, "startxref") > 1 || new RegExp(String.raw`/Prev${END}`).test(unescapeNames(raw))) {
    out.push({ code: "MULTIPLE_REVISIONS", layer: "bytes" });
  }

  const budget = limits.maxInflatedBytes ?? DEFAULT_MAX_INFLATED_BYTES;
  const ratio = limits.maxInflateRatio ?? DEFAULT_MAX_INFLATE_RATIO;
  let inflatedTotal = 0;
  const streamRe = /\bstream(?:\r\n|\n|\r)/g;
  for (let m = streamRe.exec(raw); m; m = streamRe.exec(raw)) {
    const dataStart = m.index + m[0].length;
    const dataEnd = raw.indexOf("endstream", dataStart);
    if (dataEnd === -1) {
      out.push({ code: "UNSCANNABLE_STREAM", layer: "streams" });
      break;
    }
    const objAt = raw.lastIndexOf(" obj", m.index);
    const dict = unescapeNames(raw.slice(Math.max(objAt, m.index - 4096, 0), m.index));
    const fm = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(dict);
    const filters = fm ? [...fm[1].matchAll(/\/([A-Za-z0-9]+)/g)].map((x) => x[1]) : [];
    streamRe.lastIndex = dataEnd;
    if (filters.length === 0) continue; // already covered by the raw scan
    if (filters.every((f) => IMAGE_FILTERS.has(f))) continue;
    if (!(filters.length === 1 && (filters[0] === "FlateDecode" || filters[0] === "Fl"))) {
      out.push({ code: "UNSCANNABLE_STREAM", layer: "streams" });
      continue;
    }
    const data = Buffer.from(raw.slice(dataStart, dataEnd), "latin1");
    const cap = Math.min(budget - inflatedTotal, Math.max(1024, data.length * ratio));
    let inflated: Buffer;
    try {
      inflated = inflateSync(data, { maxOutputLength: Math.max(1, cap + 1), finishFlush: zlibConstants.Z_SYNC_FLUSH });
    } catch (e) {
      const tooBig = e instanceof RangeError || (e as { code?: string })?.code === "ERR_BUFFER_TOO_LARGE";
      out.push({ code: tooBig ? "DECOMPRESSION_LIMIT" : "UNSCANNABLE_STREAM", layer: "streams" });
      if (tooBig) break;
      continue;
    }
    if (inflated.length > cap) {
      out.push({ code: "DECOMPRESSION_LIMIT", layer: "streams" });
      break;
    }
    inflatedTotal += inflated.length;
    const text = inflated.toString("latin1");
    applyByteRules(text, "streams", out);
    if (text.includes("begincmap") && toUnicodeRemapsDigits(text)) out.push({ code: "GLYPH_REMAP", layer: "streams" });
  }
  // Uncompressed CMaps.
  if (raw.includes("begincmap") && toUnicodeRemapsDigits(raw)) out.push({ code: "GLYPH_REMAP", layer: "bytes" });
  return out;
}

/** Operator codes this module needs, resolved from pdf.js at run time. */
export interface OpCodes {
  save: number;
  restore: number;
  paintFormXObjectBegin: number;
  paintFormXObjectEnd: number;
  setFillRGBColor: number;
  setFillColorN: number;
  setGState: number;
  setTextRenderingMode: number;
  setHScale: number;
  showText: number;
  showSpacedText: number;
  nextLineShowText: number;
  nextLineSetSpacingShowText: number;
}

/** Channels at or above this (0..255) on all of R, G and B count as near-white. */
const NEAR_WHITE = 0xe6;

function isNearWhite(hex: unknown): boolean {
  if (typeof hex !== "string" || !/^#[0-9a-fA-F]{6}$/.test(hex)) return false;
  return [1, 3, 5].every((i) => parseInt(hex.slice(i, i + 2), 16) >= NEAR_WHITE);
}

function glyphsVisible(arg: unknown): boolean {
  const glyphs = Array.isArray(arg) ? arg : [];
  return glyphs.some((g) => g && typeof g === "object" && typeof (g as { unicode?: unknown }).unicode === "string" && (g as { unicode: string }).unicode.trim() !== "");
}

/**
 * Hidden-text rules over a pdf.js operator list (fill colour, alpha, rendering mode, horizontal
 * scaling and pattern fill, tracked through save/restore and form XObjects). Exported for tests.
 */
export function hiddenTextInOperators(fnArray: number[], argsArray: unknown[][], ops: OpCodes): boolean {
  type St = { fill: string; pattern: boolean; alpha: number; mode: number; hscale: number };
  let st: St = { fill: "#000000", pattern: false, alpha: 1, mode: 0, hscale: 100 };
  const stack: St[] = [];
  const shows = new Set([ops.showText, ops.showSpacedText, ops.nextLineShowText, ops.nextLineSetSpacingShowText]);
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i] ?? [];
    if (fn === ops.save || fn === ops.paintFormXObjectBegin) stack.push({ ...st });
    else if (fn === ops.restore || fn === ops.paintFormXObjectEnd) st = stack.pop() ?? st;
    else if (fn === ops.setFillRGBColor) st = { ...st, fill: String(args[0]), pattern: false };
    else if (fn === ops.setFillColorN) st = { ...st, pattern: true };
    else if (fn === ops.setTextRenderingMode) st = { ...st, mode: Number(args[0]) };
    else if (fn === ops.setHScale) st = { ...st, hscale: Number(args[0]) };
    else if (fn === ops.setGState) {
      for (const pair of (Array.isArray(args[0]) ? args[0] : []) as unknown[]) {
        if (Array.isArray(pair) && pair[0] === "ca") st = { ...st, alpha: Number(pair[1]) };
      }
    } else if (shows.has(fn)) {
      const glyphArg = fn === ops.nextLineSetSpacingShowText ? args[2] : args[0];
      if (!glyphsVisible(glyphArg)) continue;
      if (st.mode !== 0 || st.pattern || isNearWhite(st.fill) || !(st.alpha >= 0.5) || !(Math.abs(st.hscale) > 10)) return true;
    }
  }
  return false;
}

/**
 * Non-blank characters drawn by text-showing operators. pdf.js silently DROPS text positioned
 * outside the page view from getTextContent, so text drawn off-page (or outside the crop box)
 * shows up as fewer extracted characters than drawn ones. Exported for tests.
 */
export function shownCharCount(fnArray: number[], argsArray: unknown[][], ops: OpCodes): number {
  let n = 0;
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i] ?? [];
    let glyphs: unknown = null;
    if (fn === ops.showText || fn === ops.showSpacedText || fn === ops.nextLineShowText) glyphs = args[0];
    else if (fn === ops.nextLineSetSpacingShowText) glyphs = args[2];
    if (!Array.isArray(glyphs)) continue;
    for (const g of glyphs) {
      const u = g && typeof g === "object" ? (g as { unicode?: unknown }).unicode : undefined;
      if (typeof u === "string") n += u.replace(/\s/g, "").length;
    }
  }
  return n;
}

class ParseTimeout extends Error {}

interface PdfJsPage {
  view: number[];
  getAnnotations(params?: { intent?: string }): Promise<unknown[]>;
  getTextContent(): Promise<{ items: Array<Record<string, unknown>> }>;
  getJSActions(): Promise<unknown>;
  getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[][] }>;
}

interface PdfJsDoc {
  numPages: number;
  getPage(n: number): Promise<PdfJsPage>;
  getAttachments(): Promise<unknown>;
  getJSActions(): Promise<unknown>;
  getOpenAction(): Promise<unknown>;
  getOptionalContentConfig(): Promise<unknown>;
  getFieldObjects(): Promise<unknown>;
  isPureXfa?: boolean;
  loadingTask?: { destroy(): Promise<void> };
}

function toRun(item: Record<string, unknown>): TextRun | null {
  const t = item.transform;
  if (typeof item.str !== "string" || !Array.isArray(t) || t.length < 6) return null;
  const size = typeof item.height === "number" && item.height > 0 ? item.height : Math.hypot(Number(t[2]) || 0, Number(t[3]) || 0);
  return { str: item.str, x: Number(t[4]), y: Number(t[5]), width: typeof item.width === "number" ? item.width : 0, size };
}

function countGroups(config: unknown): number {
  if (!config || typeof config !== "object") return 0;
  const it = (config as { [Symbol.iterator]?: () => Iterator<unknown> })[Symbol.iterator];
  return typeof it === "function" ? [...(config as Iterable<unknown>)].length : 0;
}

/** Minimum rendered size (pt) for visible text. */
const MIN_TEXT_SIZE = 2;
/** Tolerance (pt) for text sitting on a box edge. */
const BOX_TOLERANCE = 1;

/** True for visible text that is tiny or not fully inside the page view (crop box within media box). Exported for tests. */
export function runOutsideOrTiny(r: TextRun, view: number[]): boolean {
  const [x0, y0, x1, y1] = view;
  if (r.str.trim() === "") return false;
  if (!(r.size >= MIN_TEXT_SIZE)) return true;
  return r.x < x0 - BOX_TOLERANCE || r.x + r.width > x1 + BOX_TOLERANCE || r.y < y0 - BOX_TOLERANCE || r.y > y1 + BOX_TOLERANCE;
}

let opCodes: OpCodes | null = null;
async function resolveOpCodes(): Promise<OpCodes> {
  if (opCodes) return opCodes;
  const pdfjs = (await getResolvedPDFJS()) as unknown as { OPS: Record<string, number> };
  const O = pdfjs.OPS;
  const need = (k: keyof OpCodes) => {
    if (typeof O[k] !== "number") throw new Error(`pdf.js OPS.${k} missing`);
    return O[k];
  };
  opCodes = {
    save: need("save"),
    restore: need("restore"),
    paintFormXObjectBegin: need("paintFormXObjectBegin"),
    paintFormXObjectEnd: need("paintFormXObjectEnd"),
    setFillRGBColor: need("setFillRGBColor"),
    setFillColorN: need("setFillColorN"),
    setGState: need("setGState"),
    setTextRenderingMode: need("setTextRenderingMode"),
    setHScale: need("setHScale"),
    showText: need("showText"),
    showSpacedText: need("showSpacedText"),
    nextLineShowText: need("nextLineShowText"),
    nextLineSetSpacingShowText: need("nextLineSetSpacingShowText"),
  };
  return opCodes;
}

/** Exposed for tests: the resolved pdf.js operator codes. */
export const pdfOpCodes = resolveOpCodes;

/** Layer 3: pdf.js structural read plus text extraction. */
async function readStructure(doc: PdfJsDoc, limits: PdfLimits, out: HygieneViolation[], checkDeadline: () => void): Promise<{ pageCount: number; lines: string[] | null }> {
  checkDeadline();
  const pageCount = doc.numPages;
  const v = (code: HygieneCode) => out.push({ code, layer: "structure" });
  if (pageCount < 1) {
    v("PARSE_ERROR");
    return { pageCount, lines: null };
  }
  if (pageCount > limits.maxPages) {
    v("TOO_MANY_PAGES");
    return { pageCount, lines: null };
  }
  const ops = await resolveOpCodes();
  if ((await doc.getAttachments()) != null) v("EMBEDDED_FILES");
  if ((await doc.getJSActions()) != null) v("JAVASCRIPT");
  const open = (await doc.getOpenAction()) as { action?: unknown } | null;
  if (open && open.action != null) v("ACTIVE_CONTENT");
  if (countGroups(await doc.getOptionalContentConfig()) > 0) v("OPTIONAL_CONTENT");
  if ((await doc.getFieldObjects()) != null || doc.isPureXfa) v("ACROFORM");
  checkDeadline();

  const runs: TextRun[][] = [];
  let annotations = 0;
  let pageJs = false;
  let hidden = false;
  for (let p = 1; p <= pageCount; p++) {
    const page = await doc.getPage(p);
    annotations += (await page.getAnnotations({ intent: "any" })).length;
    if ((await page.getJSActions()) != null) pageJs = true;
    const ol = await page.getOperatorList();
    if (hiddenTextInOperators(ol.fnArray, ol.argsArray, ops)) hidden = true;
    const tc = await page.getTextContent();
    const pageRuns = tc.items.map(toRun).filter((r): r is TextRun => r !== null);
    if (pageRuns.some((r) => runOutsideOrTiny(r, page.view))) hidden = true;
    const extracted = pageRuns.reduce((acc, r) => acc + r.str.replace(/\s/g, "").length, 0);
    if (extracted < shownCharCount(ol.fnArray, ol.argsArray, ops)) hidden = true;
    runs.push(pageRuns);
    checkDeadline();
  }
  if (annotations > 0) v("ANNOTATIONS");
  if (pageJs) v("JAVASCRIPT");
  if (hidden) v("HIDDEN_TEXT");
  return { pageCount, lines: runs.flatMap(buildLines) };
}

function dedupe(vs: HygieneViolation[]): HygieneViolation[] {
  const seen = new Set<string>();
  return vs.filter((x) => {
    const k = `${x.code}:${x.layer}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Runs every hygiene layer and, only for a clean file, returns its reading lines.
 *
 * Parse-time limit. pdf.js runs in-process here (no worker thread), and its steps resolve as
 * promise microtasks, so a plain setTimeout does not get a chance to fire until the parse is over
 * (observed while writing the tests). The budget is therefore enforced COOPERATIVELY: the elapsed
 * time is checked after loading, after the document-level checks and after every page, and a
 * timer race is kept as a second net. Neither can pre-empt one long synchronous pdf.js step; the
 * byte and decompression caps are the primary bound on parser cost. A hard bound would need a
 * worker thread that can be terminated (a follow-up for PR4, which owns the send path).
 *
 * `now` is injectable for tests only.
 */
export async function inspectPdf(bytes: Uint8Array, limits: PdfLimits = DEFAULT_PDF_LIMITS, now: () => number = Date.now): Promise<PdfInspection> {
  const failed = (violations: HygieneViolation[], pageCount: number | null = null): PdfInspection => ({
    hygiene: { status: "FAIL", violations: dedupe(violations), pageCount },
    lines: null,
  });
  if (bytes.byteLength === 0) return failed([{ code: "EMPTY", layer: "bytes" }]);
  if (bytes.byteLength > limits.maxBytes) return failed([{ code: "TOO_LARGE", layer: "bytes" }]);
  if (Buffer.from(bytes.subarray(0, 5)).toString("latin1") !== "%PDF-") return failed([{ code: "NOT_A_PDF", layer: "bytes" }]);

  const violations = scanPdfBytes(bytes, limits);
  // A decompression bomb is not handed to the parser.
  if (violations.some((x) => x.code === "DECOMPRESSION_LIMIT")) return failed(violations);

  let doc: PdfJsDoc | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let structure: { pageCount: number; lines: string[] | null } | null = null;
  const startedAt = now();
  const checkDeadline = () => {
    if (now() - startedAt > limits.parseTimeoutMs) throw new ParseTimeout();
  };
  try {
    const work = (async () => {
      // A copy: pdf.js may transfer (detach) the buffer it is given.
      doc = (await getDocumentProxy(new Uint8Array(bytes), {
        disableFontFace: true,
        useSystemFonts: false,
        enableXfa: false,
        stopAtErrors: true,
      })) as unknown as PdfJsDoc;
      return readStructure(doc, limits, violations, checkDeadline);
    })();
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ParseTimeout()), limits.parseTimeoutMs);
    });
    structure = await Promise.race([work, deadline]);
  } catch (e) {
    if (e instanceof ParseTimeout) violations.push({ code: "PARSE_TIMEOUT", layer: "structure" });
    else if (e instanceof Error && e.name === "PasswordException") violations.push({ code: "ENCRYPTED", layer: "structure" });
    else violations.push({ code: "PARSE_ERROR", layer: "structure" });
  } finally {
    if (timer) clearTimeout(timer);
    const d = doc as PdfJsDoc | null;
    await d?.loadingTask?.destroy().catch(() => undefined);
  }

  if (violations.length > 0 || !structure) return failed(violations, structure?.pageCount ?? null);
  return { hygiene: { status: "PASS", violations: [], pageCount: structure.pageCount }, lines: structure.lines };
}
