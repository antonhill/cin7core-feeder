import { getDocumentProxy } from "unpdf";
import { buildLines, type TextRun } from "./pdf-text";

/**
 * PDF hygiene (threat T1a) and text extraction, applied to EVERY PDF: a Cin7 attachment proves
 * nothing about its content, because any Cin7 user can attach any file.
 *
 * A PDF is rejected if it carries anything that can make what is rendered differ from what the
 * matcher read, or that can act on the viewer: annotations, JavaScript (or other active
 * actions), embedded files, optional-content layers, AcroForm/XFA fields, encryption, or more
 * than one revision (incremental updates). Size, page-count and parse-time limits bound a hostile
 * file. Two independent layers each reject:
 *   1. a byte scan (catches structures pdf.js tolerates or ignores, e.g. a second revision);
 *   2. a pdf.js structural read (catches names hidden in compressed object streams or written
 *      with #-escapes, which a byte scan cannot see).
 *
 * Linearized ("fast web view") files carry a second xref section and are rejected as
 * MULTIPLE_REVISIONS. That fails closed; it is not an exemption to be added casually.
 *
 * Server-side only by use (pdf.js parsing). No provider imports. No override parameter.
 */
export interface PdfLimits {
  maxBytes: number;
  maxPages: number;
  /** Wall-clock budget for the structural parse and text extraction. See the note in inspectPdf. */
  parseTimeoutMs: number;
}

export const DEFAULT_PDF_LIMITS: PdfLimits = { maxBytes: 10 * 1024 * 1024, maxPages: 20, parseTimeoutMs: 10_000 };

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
  | "MULTIPLE_REVISIONS";

export interface HygieneViolation {
  code: HygieneCode;
  layer: "bytes" | "structure";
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
  ["ACTIVE_CONTENT", new RegExp(String.raw`/(?:Launch|SubmitForm|ImportData|RichMedia|GoToR|GoToE|Sound|Movie)${END}`)],
  ["EMBEDDED_FILES", new RegExp(String.raw`/(?:EmbeddedFiles?|FileAttachment)${END}`)],
  ["OPTIONAL_CONTENT", new RegExp(String.raw`/(?:OCProperties|OCG|OCMD)${END}`)],
  ["ACROFORM", new RegExp(String.raw`/(?:AcroForm|XFA)${END}`)],
  // "/Annots []" (an explicitly empty array) is harmless; any other /Annots value is not.
  ["ANNOTATIONS", new RegExp(String.raw`/Annots${END}(?!\s*\[\s*\])`)],
];

function countOf(hay: string, needle: string): number {
  let n = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
}

/** Layer 1: byte scan. Exported for tests. */
export function scanPdfBytes(bytes: Uint8Array): HygieneViolation[] {
  const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  // Undo #xx escapes in names (e.g. "/J#53" is "/JS") so they cannot hide from the scan.
  const text = raw.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  const out: HygieneViolation[] = [];
  for (const [code, re] of BYTE_RULES) if (re.test(text)) out.push({ code, layer: "bytes" });
  const revisions = countOf(raw, "%%EOF");
  if (revisions > 1 || countOf(raw, "startxref") > 1 || new RegExp(String.raw`/Prev${END}`).test(text)) {
    out.push({ code: "MULTIPLE_REVISIONS", layer: "bytes" });
  }
  return out;
}

class ParseTimeout extends Error {}

interface PdfJsDoc {
  numPages: number;
  getPage(n: number): Promise<{
    getAnnotations(): Promise<unknown[]>;
    getTextContent(): Promise<{ items: Array<Record<string, unknown>> }>;
  }>;
  getAttachments(): Promise<unknown>;
  getJSActions(): Promise<unknown>;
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

/** Layer 2: pdf.js structural read plus text extraction. */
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
  if ((await doc.getAttachments()) != null) v("EMBEDDED_FILES");
  if ((await doc.getJSActions()) != null) v("JAVASCRIPT");
  if (countGroups(await doc.getOptionalContentConfig()) > 0) v("OPTIONAL_CONTENT");
  if ((await doc.getFieldObjects()) != null || doc.isPureXfa) v("ACROFORM");
  checkDeadline();

  const runs: TextRun[][] = [];
  let annotations = 0;
  for (let p = 1; p <= pageCount; p++) {
    const page = await doc.getPage(p);
    annotations += (await page.getAnnotations()).length;
    const tc = await page.getTextContent();
    runs.push(tc.items.map(toRun).filter((r): r is TextRun => r !== null));
    checkDeadline();
  }
  if (annotations > 0) v("ANNOTATIONS");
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
 * Runs both hygiene layers and, only for a clean file, returns its reading lines.
 *
 * Parse-time limit. pdf.js runs in-process here (no worker thread), and its steps resolve as
 * promise microtasks, so a plain setTimeout does not get a chance to fire until the parse is over
 * (observed while writing the tests). The budget is therefore enforced COOPERATIVELY: the elapsed
 * time is checked after loading, after the document-level checks and after every page, and a
 * timer race is kept as a second net. Neither can pre-empt one long synchronous pdf.js step; the
 * byte cap is the primary bound on parser cost. A hard bound would need a worker thread that can
 * be terminated (a follow-up for PR4, which owns the send path).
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

  const violations = scanPdfBytes(bytes);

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
