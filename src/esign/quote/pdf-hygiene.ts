import "./pdf-runtime-shims";
import path from "node:path";
import { getDocumentProxy, getResolvedPDFJS } from "unpdf";
import { buildRows, type TextRun, type RowLayout } from "./pdf-text";
import { collectObjects, structuralFindingsDetailed, hasEncrypt, isContentLike, UnscannableStream, DecompressionLimit, PdfSyntaxError, XrefInvalid, type DecodeBudget } from "./pdf-objects";
import { analyseOperators, type RenderOpCodes, type HiddenReason } from "./pdf-render";

/**
 * PDF hygiene (threat T1a) and text extraction, applied to EVERY PDF: a Cin7 attachment proves
 * nothing about its content, because any Cin7 user can attach any file.
 *
 * A PDF is rejected if it carries anything that can make what is rendered differ from what the
 * matcher read, or that can act on the viewer:
 *   - annotations of ANY visibility, JavaScript at any level, any additional-actions (/AA), any
 *     /OpenAction other than a destination array, any action of type Launch, URI, Named,
 *     SubmitForm, ImportData, ResetForm, GoToR, GoToE, RichMediaExecute, Rendition, Sound, Movie,
 *     Hide, SetOCGState, Trans or GoTo3DView;
 *   - embedded files, optional content, AcroForm/XFA fields, encryption;
 *   - more than one revision (incremental updates; linearized files included);
 *   - a stream that cannot be decoded and inspected (UNSCANNABLE_STREAM);
 *   - hidden text (see pdf-render.ts) and text whose extracted width collapses;
 *   - a simple-font ToUnicode CMap that maps any code to a digit other than the code itself.
 * Size, page-count, parse-time and decompression limits bound a hostile file.
 *
 * Layers, each of which rejects on its own:
 *   1. "bytes": a byte scan of the raw file (cheap tripwire);
 *   2. "objects": an independent structural walk (pdf-objects.ts): the cross-reference table is
 *      parsed and EVERY in-use entry fetched at its offset (compressed entries resolved inside the
 *      object streams it decoded); an xref that does not validate is XREF_INVALID (pdf.js would
 *      silently rebuild it). A raw scan for object headers outside stream data runs as well. Real
 *      filter and predictor decoding; the decision does not depend on regular expressions;
 *   3. "streams": decoded content-like streams re-scanned, and every ToUnicode CMap checked;
 *   4. "structure": pdf.js itself (annotations with intent "any", document and page JS actions,
 *      open action, attachments, optional content, form fields, operator-list render analysis,
 *      text positions and widths, drawn-versus-extracted glyph counts).
 *
 * NOT detected (residual risk, see the design record T1a amendment):
 *   - a wrong amount drawn as an IMAGE or as VECTOR PATHS with no text beneath it;
 *   - an opaque shape covering LESS than 25% of a text run's box drawn after it: enough to
 *     overwrite a single digit (one digit of "286.00" is about 8% of the run), and combined with a
 *     digit drawn as a path or image on top, to change the rendered amount;
 *   - text hidden by a non-rectangular clip inside the clip's bounding box, or by a shading;
 *   - DIGIT-FREE text in the page's background colour when that background is not white (any
 *     near-white text containing digits is always refused);
 *   - digit re-mapping inside two-byte (CID, e.g. Identity-H) embedded fonts, glyph substitution
 *     inside any embedded font program, and Type 3 fonts (glyphs are arbitrary drawing
 *     procedures, so a glyph mapped to "1" may draw "7");
 *   - timing: the parse deadline starts before every layer and is checked between objects,
 *     between streams, every 65,536 LZW codes and between pdf.js pages, but it is cooperative: one
 *     zlib inflate (bounded by the decompression caps) or one long synchronous pdf.js step can
 *     overrun it. A hard bound needs a worker thread that can be terminated (PR4).
 * Matcher residuals (pdf-match.ts):
 *   - memo and terms are checked for PRESENCE only; contradicting wording elsewhere is not detected;
 *   - the unit-of-measure column is only checked for shape ("<unit>", "<unit> of N", "N <unit>"
 *     from an allow-list): the PACK SIZE is not compared with Cin7, whose verified sale-line
 *     contract has no unit of measure, so "Pack of 100" printed for a product sold in packs of 10
 *     is NOT detected;
 *   - free text with no amounts, labels or header words is not compared;
 *   - without cell positions (layout) the table is read by column order only, and real templates
 *     fail closed.
 *
 * Server-side only by use (pdf.js parsing, zlib). No provider imports. No override parameter.
 */
export interface PdfLimits {
  maxBytes: number;
  maxPages: number;
  /** Wall-clock budget for the structural parse and text extraction. See the note in inspectPdf. */
  parseTimeoutMs: number;
  /** Total bytes all decoded streams together may reach (default DEFAULT_MAX_INFLATED_BYTES). */
  maxInflatedBytes?: number;
  /** Per-stream ceiling on decoded size / encoded size (default DEFAULT_MAX_INFLATE_RATIO). */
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
  | "GLYPH_REMAP"
  | "XREF_INVALID";

export interface HygieneViolation {
  code: HygieneCode;
  layer: "bytes" | "objects" | "streams" | "structure";
  /**
   * Diagnosis without content: the PDF name, action type, filter or hidden-text reason(s) that
   * triggered the violation (e.g. "/S /URI", "unsupported filter LZWDecode", "near_white_fill").
   * Never document text.
   */
  detail?: string;
}

export interface PdfInspection {
  hygiene: { status: "PASS" | "FAIL"; violations: HygieneViolation[]; pageCount: number | null };
  /** Reading lines (see pdf-text.ts). Null unless hygiene PASSED. */
  lines: string[] | null;
  /** Cell positions aligned one-to-one with `lines` (for column-faithful table matching). */
  layout: RowLayout[] | null;
}

class ParseTimeout extends Error {}

// A PDF name token ends at whitespace or a delimiter.
const END = String.raw`(?=[\s()<>\[\]{}/%]|$)`;
const BYTE_RULES: Array<[HygieneCode, RegExp]> = [
  ["ENCRYPTED", new RegExp(String.raw`/Encrypt${END}`)],
  ["JAVASCRIPT", new RegExp(String.raw`/(?:JavaScript|JS)${END}`)],
  ["ACTIVE_CONTENT", new RegExp(String.raw`/(?:AA|Launch|URI|SubmitForm|ImportData|RichMedia|GoToR|GoToE|Named|Sound|Movie|Rendition|Hide|SetOCGState|Trans)${END}`)],
  ["ACTIVE_CONTENT", new RegExp(String.raw`/OpenAction${END}(?!\s*\[)`)],
  ["EMBEDDED_FILES", new RegExp(String.raw`/(?:EmbeddedFiles?|FileAttachment)${END}`)],
  ["OPTIONAL_CONTENT", new RegExp(String.raw`/(?:OCProperties|OCG|OCMD|OC)${END}`)],
  ["ACROFORM", new RegExp(String.raw`/(?:AcroForm|XFA)${END}`)],
  ["ANNOTATIONS", new RegExp(String.raw`/Annots${END}(?!\s*\[\s*\])`)],
];

function countOf(hay: string, needle: string): number {
  let n = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
}

const unescapeNames = (s: string) => s.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

function applyByteRules(text: string, layer: HygieneViolation["layer"], out: HygieneViolation[]): void {
  const t = unescapeNames(text);
  for (const [code, re] of BYTE_RULES) {
    const names = new Set([...t.matchAll(new RegExp(re.source, "g"))].map((m) => m[0]));
    if (names.size > 0) out.push({ code, layer, detail: [...names].sort().join(" ") });
  }
}

const hexClean = (h: string) => h.replace(/\s+/g, "");
function utf16(hex: string): string {
  let out = "";
  for (let i = 0; i + 4 <= hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  if (hex.length % 4 !== 0) out += "\uFFFD"; // odd-length destination: treat as suspicious content
  return out;
}

/**
 * Checks single-byte ToUnicode mappings for digit substitution. Whitespace inside hex strings is
 * ignored. A single-byte code may map to a destination containing a digit (any script) ONLY if
 * the code is that same ASCII digit and the destination is exactly that digit; a destination
 * that cannot be decoded cleanly also fails. Two-byte (CID) codes cannot be judged this way and
 * are residual risk. Exported for tests.
 */
export function toUnicodeRemapsDigits(cmap: string): boolean {
  const DIGIT = /\p{Nd}/u;
  const bad = (code: number, dst: string) => {
    const isAsciiDigit = code >= 0x30 && code <= 0x39;
    if (isAsciiDigit) return dst !== String.fromCharCode(code);
    return DIGIT.test(dst) || dst.includes("\uFFFD");
  };
  const hexes = (s: string) => [...s.matchAll(/<([0-9A-Fa-f\s]*)>/g)].map((m) => hexClean(m[1]));
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    const h = hexes(block[1]);
    for (let i = 0; i + 1 < h.length; i += 2) {
      if (h[i].length !== 2) continue;
      if (bad(parseInt(h[i], 16), utf16(h[i + 1]))) return true;
    }
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>\s*(<[0-9A-Fa-f\s]+>|\[[^\]]*\])/g)) {
      const loH = hexClean(m[1]);
      const hiH = hexClean(m[2]);
      if (loH.length !== 2 || hiH.length !== 2) continue;
      const lo = parseInt(loH, 16);
      const hi = parseInt(hiH, 16);
      if (hi < lo) return true;
      if (m[3].startsWith("[")) {
        const dsts = hexes(m[3]);
        for (let c = lo; c <= hi; c++) if (dsts[c - lo] !== undefined && bad(c, utf16(dsts[c - lo]))) return true;
      } else {
        const start = hexClean(m[3].slice(1, -1));
        const base = utf16(start);
        for (let c = lo; c <= hi; c++) {
          const dst = base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (c - lo));
          if (bad(c, dst)) return true;
        }
      }
    }
  }
  return false;
}

/**
 * Layers 1 to 3: raw byte scan, the structural object walk, and decoded content-like streams
 * (byte rules again plus the ToUnicode digit check). Exported for tests.
 */
export function scanPdfBytes(bytes: Uint8Array, limits: Pick<PdfLimits, "maxInflatedBytes" | "maxInflateRatio"> = {}, checkDeadline: () => void = () => undefined): HygieneViolation[] {
  const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  const out: HygieneViolation[] = [];
  applyByteRules(raw, "bytes", out);
  if (countOf(raw, "%%EOF") > 1 || countOf(raw, "startxref") > 1 || new RegExp(String.raw`/Prev${END}`).test(unescapeNames(raw))) {
    out.push({ code: "MULTIPLE_REVISIONS", layer: "bytes" });
  }
  if (raw.includes("begincmap") && toUnicodeRemapsDigits(raw)) out.push({ code: "GLYPH_REMAP", layer: "bytes" });

  const budget: DecodeBudget = { remaining: limits.maxInflatedBytes ?? DEFAULT_MAX_INFLATED_BYTES, ratio: limits.maxInflateRatio ?? DEFAULT_MAX_INFLATE_RATIO, checkDeadline };
  try {
    const objs = collectObjects(raw, budget);
    for (const [code, details] of structuralFindingsDetailed(objs.values)) out.push({ code, layer: "objects", detail: [...details].sort().join(" ") });
    if (hasEncrypt(objs.values)) out.push({ code: "ENCRYPTED", layer: "objects", detail: "/Encrypt" });
    for (const so of objs.streams) {
      if (!isContentLike(so)) continue;
      const text = so.decoded!.toString("latin1");
      applyByteRules(text, "streams", out);
      if (text.includes("begincmap") && toUnicodeRemapsDigits(text)) out.push({ code: "GLYPH_REMAP", layer: "streams" });
    }
  } catch (e) {
    if (e instanceof ParseTimeout) out.push({ code: "PARSE_TIMEOUT", layer: "streams", detail: "deadline passed while decoding or walking objects" });
    else if (e instanceof DecompressionLimit) out.push({ code: "DECOMPRESSION_LIMIT", layer: "streams", detail: e.message });
    else if (e instanceof UnscannableStream) out.push({ code: "UNSCANNABLE_STREAM", layer: "streams", detail: e.message });
    else if (e instanceof XrefInvalid) out.push({ code: "XREF_INVALID", layer: "objects", detail: e.message });
    else if (e instanceof PdfSyntaxError) out.push({ code: "PARSE_ERROR", layer: "objects", detail: e.message });
    else throw e;
  }
  return out;
}



interface PdfJsPage {
  view: number[];
  getAnnotations(params?: { intent?: string }): Promise<unknown[]>;
  getTextContent(): Promise<{ items: Array<Record<string, unknown>> }>;
  getJSActions(): Promise<unknown>;
  getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[][] }>;
  commonObjs?: { get(id: string): unknown };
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
/** Minimum average extracted glyph width as a fraction of the text size. */
const MIN_GLYPH_WIDTH_RATIO = 0.1;

/**
 * True for a visible extracted run that is tiny, squashed (average glyph width below 10% of its
 * size, or a non-positive width), or not fully inside the page view. Exported for tests.
 */
export function runOutsideOrTiny(r: TextRun, view: number[]): boolean {
  const [x0, y0, x1, y1] = view;
  const chars = r.str.replace(/\s/g, "").length;
  if (chars === 0) return false;
  if (!(r.size >= MIN_TEXT_SIZE)) return true;
  if (chars >= 2 && !(r.width / chars >= MIN_GLYPH_WIDTH_RATIO * r.size)) return true;
  return r.x < x0 - BOX_TOLERANCE || r.x + r.width > x1 + BOX_TOLERANCE || r.y < y0 - BOX_TOLERANCE || r.y > y1 + BOX_TOLERANCE;
}

/**
 * Non-blank characters drawn by text-showing operators. pdf.js silently DROPS text positioned
 * outside the page view from getTextContent, so text drawn off-page shows up as fewer extracted
 * characters than drawn ones. Exported for tests.
 */
export function shownCharCount(fnArray: number[], argsArray: unknown[][], ops: RenderOpCodes): number {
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
      if (typeof u === "string") n += u.normalize("NFKC").replace(/\s/g, "").length;
    }
  }
  return n;
}

/**
 * pdf.js standard-font data (the 14 standard fonts' outlines and metrics), from the pdfjs-dist
 * package pinned to the same version as the pdf.js build unpdf bundles. Without it pdf.js warns
 * "Ensure that the `standardFontDataUrl` API parameter is provided" and falls back to built-in
 * metrics for non-embedded fonts. Read from local files only; never fetched over the network.
 */
export function standardFontDataUrl(): string {
  // A plain file path under the app root, not require.resolve(): the bundler rewrites a resolve of
  // pdfjs-dist/package.json (it threw at run time on Vercel, so every PDF failed hygiene as
  // PARSE_ERROR on the e-sign sandbox Preview, 2026-12-04), and a resolve of a .ttf fails the
  // build ("Unknown module type"). next.config.ts traces this folder into the e-sign routes.
  return path.join(process.cwd(), "node_modules", "pdfjs-dist", "standard_fonts") + path.sep;
}

let opCodes: RenderOpCodes | null = null;
/** The pdf.js operator codes the render analysis needs, resolved at run time. */
export async function pdfOpCodes(): Promise<RenderOpCodes> {
  if (opCodes) return opCodes;
  const pdfjs = (await getResolvedPDFJS()) as unknown as { OPS: Record<string, number> };
  const keys: Array<keyof RenderOpCodes> = [
    "save", "restore", "transform", "paintFormXObjectBegin", "paintFormXObjectEnd", "setFillRGBColor", "setFillColorN", "setGState",
    "beginText", "setFont", "setTextMatrix", "moveText", "setLeadingMoveText", "nextLine", "setLeading", "setCharSpacing", "setWordSpacing",
    "setHScale", "setTextRise", "setTextRenderingMode", "showText", "showSpacedText", "nextLineShowText", "nextLineSetSpacingShowText",
    "clip", "eoClip", "constructPath", "fill", "eoFill", "fillStroke", "eoFillStroke", "closeFillStroke", "closeEOFillStroke",
    "paintImageXObject", "paintInlineImageXObject", "paintImageMaskXObject", "paintSolidColorImageMask",
  ];
  const codes = {} as RenderOpCodes;
  for (const k of keys) {
    if (typeof pdfjs.OPS[k] !== "number") throw new Error(`pdf.js OPS.${k} missing`);
    codes[k] = pdfjs.OPS[k];
  }
  opCodes = codes;
  return codes;
}

/** Layer 4: pdf.js structural read plus text extraction. */
type Structure = { pageCount: number; lines: string[] | null; layout: RowLayout[] | null };

async function readStructure(doc: PdfJsDoc, limits: PdfLimits, out: HygieneViolation[], checkDeadline: () => void, hiddenReasons: Set<HiddenReason | "extracted">): Promise<Structure> {
  checkDeadline();
  const pageCount = doc.numPages;
  const v = (code: HygieneCode) => out.push({ code, layer: "structure" });
  if (pageCount < 1) {
    v("PARSE_ERROR");
    return { pageCount, lines: null, layout: null };
  }
  if (pageCount > limits.maxPages) {
    v("TOO_MANY_PAGES");
    return { pageCount, lines: null, layout: null };
  }
  const ops = await pdfOpCodes();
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
  for (let p = 1; p <= pageCount; p++) {
    const page = await doc.getPage(p);
    annotations += (await page.getAnnotations({ intent: "any" })).length;
    if ((await page.getJSActions()) != null) pageJs = true;
    const ol = await page.getOperatorList();
    for (const r of analyseOperators(ol.fnArray, ol.argsArray, ops, page.view)) hiddenReasons.add(r);
    const tc = await page.getTextContent();
    const pageRuns = tc.items.map(toRun).filter((r): r is TextRun => r !== null);
    if (pageRuns.some((r) => runOutsideOrTiny(r, page.view))) hiddenReasons.add("extracted");
    const extracted = pageRuns.reduce((acc, r) => acc + r.str.normalize("NFKC").replace(/\s/g, "").length, 0);
    const drawn = shownCharCount(ol.fnArray, ol.argsArray, ops);
    if (extracted < drawn) hiddenReasons.add("outside_page");
    // Integrity: pdf.js can return a silently truncated operator list (observed on Node 20 when a
    // runtime API was missing, with stopAtErrors set) while text extraction still succeeds. The
    // render analysis would then miss content, so more extracted than drawn text fails closed.
    if (extracted > drawn) out.push({ code: "PARSE_ERROR", layer: "structure", detail: "operator list incomplete" });
    // Integrity: pdf.js replaces a font it cannot load with an error font, whatever stopAtErrors
    // says, and drops that font's text; a viewer may still render it. Any such font fails closed.
    for (let i = 0; i < ol.fnArray.length; i++) {
      if (ol.fnArray[i] !== ops.setFont) continue;
      const id = String((ol.argsArray[i] ?? [])[0]);
      let ok = false;
      try {
        const f = page.commonObjs?.get(id);
        ok = !!f && typeof f === "object" && !("error" in (f as object));
      } catch {
        ok = false;
      }
      if (!ok) out.push({ code: "PARSE_ERROR", layer: "structure", detail: "font could not be loaded" });
    }
    runs.push(pageRuns);
    checkDeadline();
  }
  if (annotations > 0) v("ANNOTATIONS");
  if (pageJs) v("JAVASCRIPT");
  if (hiddenReasons.size > 0) out.push({ code: "HIDDEN_TEXT", layer: "structure", detail: [...hiddenReasons].sort().join(" ") });
  const rows = runs.flatMap((pr, i) => buildRows(pr, i + 1));
  return { pageCount, lines: rows.map((r) => r.text), layout: rows.map((r) => r.layout) };
}

function dedupe(vs: HygieneViolation[]): HygieneViolation[] {
  const byKey = new Map<string, HygieneViolation>();
  for (const x of vs) {
    const k = `${x.code}:${x.layer}`;
    const prev = byKey.get(k);
    if (!prev) byKey.set(k, { ...x });
    else if (x.detail && !(prev.detail ?? "").split(" ").includes(x.detail)) prev.detail = prev.detail ? `${prev.detail} ${x.detail}` : x.detail;
  }
  return [...byKey.values()];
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
 * `now` is injectable for tests only. `hiddenReasons`, when given, receives the detailed
 * hidden-text reasons (diagnostics and tests; never needed for the verdict).
 */
export async function inspectPdf(bytes: Uint8Array, limits: PdfLimits = DEFAULT_PDF_LIMITS, now: () => number = Date.now, hiddenReasons: Set<HiddenReason | "extracted"> = new Set()): Promise<PdfInspection> {
  const failed = (violations: HygieneViolation[], pageCount: number | null = null): PdfInspection => ({
    hygiene: { status: "FAIL", violations: dedupe(violations), pageCount },
    lines: null,
    layout: null,
  });
  if (bytes.byteLength === 0) return failed([{ code: "EMPTY", layer: "bytes" }]);
  if (bytes.byteLength > limits.maxBytes) return failed([{ code: "TOO_LARGE", layer: "bytes" }]);
  if (Buffer.from(bytes.subarray(0, 5)).toString("latin1") !== "%PDF-") return failed([{ code: "NOT_A_PDF", layer: "bytes" }]);

  // The deadline starts before ANY layer: the byte scan, decoders and object walk check it too.
  const startedAt = now();
  const checkDeadline = () => {
    if (now() - startedAt > limits.parseTimeoutMs) throw new ParseTimeout();
  };
  const violations = scanPdfBytes(bytes, limits, checkDeadline);
  // A decompression bomb or a timed-out decode is not handed to the parser.
  if (violations.some((x) => x.code === "DECOMPRESSION_LIMIT" || x.code === "PARSE_TIMEOUT")) return failed(violations);

  let doc: PdfJsDoc | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let structure: Structure | null = null;
  try {
    const work = (async () => {
      // A copy: pdf.js may transfer (detach) the buffer it is given.
      doc = (await getDocumentProxy(new Uint8Array(bytes), {
        disableFontFace: true,
        useSystemFonts: false,
        standardFontDataUrl: standardFontDataUrl(),
        enableXfa: false,
        stopAtErrors: true,
      })) as unknown as PdfJsDoc;
      return readStructure(doc, limits, violations, checkDeadline, hiddenReasons);
    })();
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ParseTimeout()), limits.parseTimeoutMs);
    });
    structure = await Promise.race([work, deadline]);
  } catch (e) {
    if (e instanceof ParseTimeout) violations.push({ code: "PARSE_TIMEOUT", layer: "structure" });
    else if (e instanceof Error && e.name === "PasswordException") violations.push({ code: "ENCRYPTED", layer: "structure" });
    else {
      // Error class only (never the message or any document content), so a runtime fault is
      // diagnosable instead of looking like a bad document.
      const kind = e instanceof Error ? e.name : typeof e;
      console.warn("[esign] pdf parse failed", { kind });
      violations.push({ code: "PARSE_ERROR", layer: "structure", detail: kind });
    }
  } finally {
    if (timer) clearTimeout(timer);
    const d = doc as PdfJsDoc | null;
    await d?.loadingTask?.destroy().catch(() => undefined);
  }

  if (violations.length > 0 || !structure) return failed(violations, structure?.pageCount ?? null);
  return { hygiene: { status: "PASS", violations: [], pageCount: structure.pageCount }, lines: structure.lines, layout: structure.layout };
}
