import { inflateSync, constants as zlibConstants } from "node:zlib";

/**
 * Independent STRUCTURAL reader for PDF hygiene (T1a). Pure: no I/O, no provider imports.
 *
 * pdf.js does not expose its cross-reference table or object fetcher through its public API, so
 * this module parses the file itself with a real tokenizer (names with #-escapes decoded, literal
 * and hex strings skipped correctly, dictionaries and arrays nested) instead of regular
 * expressions. It reads:
 *   - every top-level "N G obj ... endobj" in the file (a superset of the xref entries: also
 *     unreferenced and earlier-revision objects), plus the trailer dictionaries;
 *   - every stream, sliced by its /Length (direct, or an indirect integer object), never by
 *     searching for "endstream";
 *   - every object inside every object stream (/Type /ObjStm), after decoding.
 * Decoding supports FlateDecode, LZWDecode (EarlyChange 1 by default, 0 honoured), ASCIIHexDecode,
 * ASCII85Decode and RunLengthDecode (direct names or arrays of direct names, under /Filter or the
 * abbreviation /F) with PNG (10-15) and TIFF (2, 8 bits per component) predictors after Flate or
 * LZW. Anything else (an indirect /Filter or /DecodeParms, an unknown filter, a bad predictor or
 * EarlyChange, corrupt data, a /Length that does not land on "endstream") is reported as
 * UNSCANNABLE_STREAM, which fails hygiene: a stream this module cannot read is never assumed safe.
 */

export type PdfName = { t: "name"; v: string };
export type PdfRef = { t: "ref"; n: number; g: number };
export type PdfDict = { t: "dict"; v: Map<string, PdfValue> };
export type PdfValue = null | boolean | number | string | PdfName | PdfRef | PdfDict | PdfValue[] | { t: "kw"; v: string };

export class PdfSyntaxError extends Error {}

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set("()<>[]{}/%".split("").map((c) => c.charCodeAt(0)));

/** A small recursive-descent reader over a latin1 string. */
export class PdfReader {
  pos = 0;
  constructor(public readonly s: string) {}

  skipWs(): void {
    const s = this.s;
    while (this.pos < s.length) {
      const c = s.charCodeAt(this.pos);
      if (WS.has(c)) this.pos++;
      else if (c === 0x25 /* % */) {
        while (this.pos < s.length && s[this.pos] !== "\n" && s[this.pos] !== "\r") this.pos++;
      } else break;
    }
  }

  private regular(): string {
    const start = this.pos;
    while (this.pos < this.s.length) {
      const c = this.s.charCodeAt(this.pos);
      if (WS.has(c) || DELIM.has(c)) break;
      this.pos++;
    }
    return this.s.slice(start, this.pos);
  }

  private name(): PdfName {
    this.pos++; // "/"
    const raw = this.regular();
    return { t: "name", v: raw.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))) };
  }

  private literalString(): string {
    const s = this.s;
    this.pos++; // "("
    let depth = 1;
    let out = "";
    while (this.pos < s.length) {
      const ch = s[this.pos++];
      if (ch === "\\") {
        const n = s[this.pos++];
        if (n === undefined) break;
        if (/[0-7]/.test(n)) {
          let oct = n;
          while (oct.length < 3 && /[0-7]/.test(s[this.pos] ?? "")) oct += s[this.pos++];
          out += String.fromCharCode(parseInt(oct, 8) & 0xff);
        } else if (n === "\r") {
          if (s[this.pos] === "\n") this.pos++;
        } else if (n !== "\n") out += { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" }[n] ?? n;
      } else if (ch === "(") {
        depth++;
        out += ch;
      } else if (ch === ")") {
        if (--depth === 0) return out;
        out += ch;
      } else out += ch;
    }
    throw new PdfSyntaxError("unterminated string");
  }

  private hexString(): string {
    const end = this.s.indexOf(">", this.pos + 1);
    if (end === -1) throw new PdfSyntaxError("unterminated hex string");
    const hex = this.s.slice(this.pos + 1, end).replace(/\s+/g, "");
    this.pos = end + 1;
    if (/[^0-9A-Fa-f]/.test(hex)) throw new PdfSyntaxError("bad hex string");
    const h = hex.length % 2 ? hex + "0" : hex;
    let out = "";
    for (let i = 0; i < h.length; i += 2) out += String.fromCharCode(parseInt(h.slice(i, i + 2), 16));
    return out;
  }

  /** Reads one value. Integers followed by "G R" become references. */
  value(depth = 0): PdfValue {
    if (depth > 64) throw new PdfSyntaxError("nesting too deep");
    this.skipWs();
    const s = this.s;
    if (this.pos >= s.length) throw new PdfSyntaxError("unexpected end");
    const c = s[this.pos];
    if (c === "/") return this.name();
    if (c === "(") return this.literalString();
    if (c === "<") {
      if (s[this.pos + 1] === "<") {
        this.pos += 2;
        const m = new Map<string, PdfValue>();
        for (;;) {
          this.skipWs();
          if (s.startsWith(">>", this.pos)) {
            this.pos += 2;
            return { t: "dict", v: m };
          }
          const k = this.value(depth + 1);
          if (!k || typeof k !== "object" || Array.isArray(k) || k.t !== "name") throw new PdfSyntaxError("dictionary key is not a name");
          m.set(k.v, this.value(depth + 1));
        }
      }
      return this.hexString();
    }
    if (c === "[") {
      this.pos++;
      const arr: PdfValue[] = [];
      for (;;) {
        this.skipWs();
        if (s[this.pos] === "]") {
          this.pos++;
          return arr;
        }
        arr.push(this.value(depth + 1));
      }
    }
    if (c === "]" || c === ">" || c === ")" || c === "{" || c === "}") throw new PdfSyntaxError(`unexpected ${c}`);
    const tok = this.regular();
    if (tok === "") throw new PdfSyntaxError("empty token");
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) {
      const num = Number(tok);
      // Reference lookahead: "n g R".
      if (/^\d+$/.test(tok)) {
        const save = this.pos;
        this.skipWs();
        const g = this.regular();
        if (/^\d+$/.test(g)) {
          this.skipWs();
          if (this.s[this.pos] === "R" && (this.pos + 1 >= this.s.length || WS.has(this.s.charCodeAt(this.pos + 1)) || DELIM.has(this.s.charCodeAt(this.pos + 1)))) {
            this.pos++;
            return { t: "ref", n: num, g: Number(g) };
          }
        }
        this.pos = save;
      }
      return num;
    }
    if (tok === "true") return true;
    if (tok === "false") return false;
    if (tok === "null") return null;
    return { t: "kw", v: tok };
  }
}

export const isDict = (v: PdfValue | undefined): v is PdfDict => !!v && typeof v === "object" && !Array.isArray(v) && (v as PdfDict).t === "dict";
export const isName = (v: PdfValue | undefined, n?: string): v is PdfName => !!v && typeof v === "object" && !Array.isArray(v) && (v as PdfName).t === "name" && (n === undefined || (v as PdfName).v === n);
const isRef = (v: PdfValue | undefined): v is PdfRef => !!v && typeof v === "object" && !Array.isArray(v) && (v as PdfRef).t === "ref";

// ---------------------------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------------------------

export class UnscannableStream extends Error {}
export class DecompressionLimit extends Error {}

function asciiHex(data: Buffer): Buffer {
  const t = data.toString("latin1");
  const end = t.indexOf(">");
  const hex = (end === -1 ? t : t.slice(0, end)).replace(/\s+/g, "");
  if (/[^0-9A-Fa-f]/.test(hex)) throw new UnscannableStream("bad ASCIIHex data");
  return Buffer.from(hex.length % 2 ? hex + "0" : hex, "hex");
}

function ascii85(data: Buffer): Buffer {
  let t = data.toString("latin1").replace(/\s+/g, "");
  if (t.startsWith("<~")) t = t.slice(2);
  const end = t.indexOf("~>");
  if (end !== -1) t = t.slice(0, end);
  const out: number[] = [];
  let group: number[] = [];
  for (const ch of t) {
    if (ch === "z" && group.length === 0) {
      out.push(0, 0, 0, 0);
      continue;
    }
    const c = ch.charCodeAt(0) - 33;
    if (c < 0 || c > 84) throw new UnscannableStream("bad ASCII85 data");
    group.push(c);
    if (group.length === 5) {
      let v = 0;
      for (const g of group) v = v * 85 + g;
      out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
      group = [];
    }
  }
  if (group.length > 0) {
    const n = group.length;
    while (group.length < 5) group.push(84);
    let v = 0;
    for (const g of group) v = v * 85 + g;
    const bytes = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    out.push(...bytes.slice(0, n - 1));
  }
  return Buffer.from(out);
}

function runLength(data: Buffer): Buffer {
  const out: number[] = [];
  for (let i = 0; i < data.length; ) {
    const len = data[i++];
    if (len === 128) break;
    if (len < 128) {
      for (let k = 0; k <= len && i < data.length; k++) out.push(data[i++]);
    } else {
      const b = data[i++];
      for (let k = 0; k < 257 - len; k++) out.push(b);
    }
  }
  return Buffer.from(out);
}

/**
 * PDF LZW decoder (MSB-first, 9 to 12-bit codes, 256 = clear, 257 = end of data). With EarlyChange
 * 1 (the default) the code width grows one code early, as pdf.js does. Output is capped. Exported
 * for tests.
 */
export function lzwDecode(data: Buffer, earlyChange: number, cap: number): Buffer {
  if (earlyChange !== 0 && earlyChange !== 1) throw new UnscannableStream("bad EarlyChange");
  const chunks: Buffer[] = [];
  let total = 0;
  let dict: Buffer[] = [];
  const reset = () => {
    dict = [];
    for (let i = 0; i < 256; i++) dict.push(Buffer.from([i]));
    dict.push(Buffer.alloc(0), Buffer.alloc(0));
  };
  reset();
  let codeLen = 9;
  let prev: Buffer | null = null;
  let bitBuf = 0;
  let bits = 0;
  let pos = 0;
  for (;;) {
    while (bits < codeLen && pos < data.length) {
      bitBuf = ((bitBuf << 8) | data[pos++]) >>> 0;
      bits += 8;
    }
    if (bits < codeLen) break;
    const code = (bitBuf >>> (bits - codeLen)) & ((1 << codeLen) - 1);
    bits -= codeLen;
    bitBuf &= (1 << bits) - 1;
    if (code === 256) {
      reset();
      codeLen = 9;
      prev = null;
      continue;
    }
    if (code === 257) break;
    let entry: Buffer;
    if (code < dict.length && code > 257) entry = dict[code];
    else if (code < 256) entry = dict[code];
    else if (code === dict.length && prev) entry = Buffer.concat([prev, prev.subarray(0, 1)]);
    else throw new UnscannableStream("corrupt LZW data");
    total += entry.length;
    if (total > cap) throw new DecompressionLimit("LZW cap");
    chunks.push(entry);
    if (prev && dict.length < 4096) dict.push(Buffer.concat([prev, entry.subarray(0, 1)]));
    prev = entry;
    const n = dict.length + earlyChange;
    if ((n & (n - 1)) === 0 && codeLen < 12) codeLen = Math.min(Math.log2(n) + 1, 12);
  }
  return Buffer.concat(chunks);
}

function intParam(p: PdfDict | null, key: string, dflt: number): number {
  const v = p?.v.get(key);
  if (v === undefined || v === null) return dflt;
  if (typeof v !== "number" || !Number.isInteger(v)) throw new UnscannableStream(`non-integer /${key}`);
  return v;
}

/** Applies a PNG (10-15) or TIFF (2) predictor. Exported for tests. */
export function unpredict(data: Buffer, parms: PdfDict | null): Buffer {
  const predictor = intParam(parms, "Predictor", 1);
  if (predictor === 1) return data;
  const colors = intParam(parms, "Colors", 1);
  const bpc = intParam(parms, "BitsPerComponent", 8);
  const columns = intParam(parms, "Columns", 1);
  if (colors < 1 || colors > 32 || ![1, 2, 4, 8, 16].includes(bpc) || columns < 1 || columns > 1 << 20) throw new UnscannableStream("bad predictor parameters");
  const rowBytes = Math.ceil((colors * bpc * columns) / 8);
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  if (predictor === 2) {
    if (bpc !== 8) throw new UnscannableStream("TIFF predictor only supported at 8 bits");
    const out = Buffer.from(data);
    for (let r = 0; r * rowBytes < out.length; r++) for (let i = r * rowBytes + bpp; i < Math.min((r + 1) * rowBytes, out.length); i++) out[i] = (out[i] + out[i - bpp]) & 255;
    return out;
  }
  if (predictor < 10 || predictor > 15) throw new UnscannableStream("unknown predictor");
  const rows = Math.floor(data.length / (rowBytes + 1));
  const out = Buffer.alloc(rows * rowBytes);
  let prev = Buffer.alloc(rowBytes);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (rowBytes + 1)];
    const src = data.subarray(r * (rowBytes + 1) + 1, (r + 1) * (rowBytes + 1));
    const cur = out.subarray(r * rowBytes, (r + 1) * rowBytes);
    for (let i = 0; i < rowBytes; i++) {
      const left = i >= bpp ? cur[i - bpp] : 0;
      const up = prev[i];
      const ul = i >= bpp ? prev[i - bpp] : 0;
      let v: number;
      switch (type) {
        case 0: v = src[i]; break;
        case 1: v = src[i] + left; break;
        case 2: v = src[i] + up; break;
        case 3: v = src[i] + ((left + up) >> 1); break;
        case 4: {
          const p = left + up - ul;
          const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - ul);
          v = src[i] + (pa <= pb && pa <= pc ? left : pb <= pc ? up : ul);
          break;
        }
        default: throw new UnscannableStream("bad PNG row filter");
      }
      cur[i] = v & 255;
    }
    prev = Buffer.from(cur);
  }
  return out;
}

const FILTER_ALIASES: Record<string, string> = { Fl: "FlateDecode", AHx: "ASCIIHexDecode", A85: "ASCII85Decode", RL: "RunLengthDecode", LZW: "LZWDecode", DCT: "DCTDecode", CCF: "CCITTFaxDecode" };
export const IMAGE_FILTERS = new Set(["DCTDecode", "JPXDecode", "CCITTFaxDecode", "JBIG2Decode"]);

export interface DecodeBudget {
  remaining: number;
  ratio: number;
}

/**
 * The stream's filter chain as direct names, or throws UnscannableStream. Image codecs are only
 * accepted as the LAST filter. Returns { filters, parms, image } where image = last filter is an
 * image codec (its output is pixels, never PDF objects or text).
 */
export function filterChain(dict: PdfDict): { filters: string[]; parms: Array<PdfDict | null>; image: boolean } {
  const f = dict.v.get("Filter") ?? dict.v.get("F");
  const dp = dict.v.get("DecodeParms") ?? dict.v.get("DP");
  const list = f === undefined || f === null ? [] : Array.isArray(f) ? f : [f];
  const filters = list.map((x) => {
    if (!isName(x)) throw new UnscannableStream("filter is not a direct name");
    return FILTER_ALIASES[x.v] ?? x.v;
  });
  const dps = dp === undefined || dp === null ? [] : Array.isArray(dp) ? dp : [dp];
  const parms = filters.map((_, i) => {
    const p = dps[i];
    if (p === undefined || p === null) return null;
    if (!isDict(p)) throw new UnscannableStream("decode parameters are not a direct dictionary");
    for (const v of p.v.values()) if (isRef(v)) throw new UnscannableStream("indirect decode parameter");
    return p;
  });
  const image = filters.length > 0 && IMAGE_FILTERS.has(filters[filters.length - 1]);
  filters.forEach((name, i) => {
    if (IMAGE_FILTERS.has(name) && i !== filters.length - 1) throw new UnscannableStream("image filter not last");
  });
  return { filters, parms, image };
}

/** Decodes a stream's data (all non-image filters), bounded by the budget. */
export function decodeStream(data: Buffer, dict: PdfDict, budget: DecodeBudget): { data: Buffer; image: boolean } {
  const { filters, parms, image } = filterChain(dict);
  let out = data;
  const decodable = image ? filters.length - 1 : filters.length;
  for (let i = 0; i < decodable; i++) {
    const name = filters[i];
    const cap = Math.min(budget.remaining, Math.max(1024, out.length * budget.ratio));
    switch (name) {
      case "FlateDecode": {
        let inflated: Buffer;
        try {
          inflated = inflateSync(out, { maxOutputLength: Math.max(1, cap + 1), finishFlush: zlibConstants.Z_SYNC_FLUSH });
        } catch (e) {
          if (e instanceof RangeError || (e as { code?: string })?.code === "ERR_BUFFER_TOO_LARGE") throw new DecompressionLimit("inflate cap");
          throw new UnscannableStream("corrupt FlateDecode data");
        }
        if (inflated.length > cap) throw new DecompressionLimit("inflate cap");
        out = unpredict(inflated, parms[i]);
        break;
      }
      case "ASCIIHexDecode":
        out = asciiHex(out);
        break;
      case "ASCII85Decode":
        out = ascii85(out);
        break;
      case "RunLengthDecode":
        out = runLength(out);
        if (out.length > cap) throw new DecompressionLimit("run-length cap");
        break;
      case "LZWDecode":
        out = unpredict(lzwDecode(out, intParam(parms[i], "EarlyChange", 1), cap), parms[i]);
        break;
      default:
        throw new UnscannableStream(`unsupported filter ${name}`);
    }
    if (name !== "FlateDecode" && name !== "LZWDecode" && parms[i] && intParam(parms[i], "Predictor", 1) !== 1) throw new UnscannableStream(`predictor on ${name}`);
  }
  budget.remaining -= out.length;
  if (budget.remaining < 0) throw new DecompressionLimit("total budget");
  return { data: out, image };
}

// ---------------------------------------------------------------------------------------------
// Object collection
// ---------------------------------------------------------------------------------------------

export interface PdfStreamObj {
  dict: PdfDict;
  /** Decoded bytes, or null for an image codec. */
  decoded: Buffer | null;
}

export interface PdfObjects {
  /** Every non-stream object value and every stream dictionary, including object-stream members and trailers. */
  values: PdfValue[];
  streams: PdfStreamObj[];
}

const OBJ_RE = /(?<![0-9])(\d+)\s+(\d+)\s+obj(?![A-Za-z0-9])/g;

/** Collects every object in the file. Throws UnscannableStream, DecompressionLimit or PdfSyntaxError. */
export function collectObjects(raw: string, budget: DecodeBudget): PdfObjects {
  const values: PdfValue[] = [];
  const streams: PdfStreamObj[] = [];

  // Indirect /Length values: "n g obj <int> endobj".
  const ints = new Map<string, number>();
  for (const m of raw.matchAll(/(?<![0-9])(\d+)\s+(\d+)\s+obj\s*(\d+)\s*endobj/g)) ints.set(`${m[1]} ${m[2]}`, Number(m[3]));

  const objStms: PdfStreamObj[] = [];
  OBJ_RE.lastIndex = 0;
  for (let m = OBJ_RE.exec(raw); m; m = OBJ_RE.exec(raw)) {
    const r = new PdfReader(raw);
    r.pos = m.index + m[0].length;
    const v = r.value();
    r.skipWs();
    if (raw.startsWith("stream", r.pos) && isDict(v)) {
      let p = r.pos + 6;
      if (raw[p] === "\r") p++;
      if (raw[p] === "\n") p++;
      const lenV = v.v.get("Length");
      const len = typeof lenV === "number" ? lenV : isRef(lenV) ? ints.get(`${lenV.n} ${lenV.g}`) : undefined;
      if (len === undefined || !Number.isInteger(len) || len < 0 || p + len > raw.length) throw new UnscannableStream("stream length unknown");
      const after = new PdfReader(raw);
      after.pos = p + len;
      after.skipWs();
      if (!raw.startsWith("endstream", after.pos)) throw new UnscannableStream("stream length does not reach endstream");
      const data = Buffer.from(raw.slice(p, p + len), "latin1");
      const isXref = isName(v.v.get("Type"), "XRef");
      const dec = decodeStream(data, v, budget);
      const so: PdfStreamObj = { dict: v, decoded: dec.image ? null : dec.data };
      values.push(v);
      if (!isXref) streams.push(so);
      if (isName(v.v.get("Type"), "ObjStm")) objStms.push(so);
      OBJ_RE.lastIndex = after.pos + 9;
    } else {
      values.push(v);
      OBJ_RE.lastIndex = r.pos;
    }
  }

  for (const t of raw.matchAll(/(?<![A-Za-z])trailer\s*<</g)) {
    const r = new PdfReader(raw);
    r.pos = t.index + 7;
    values.push(r.value());
  }

  for (const so of objStms) {
    if (!so.decoded) throw new UnscannableStream("object stream with an image filter");
    const n = so.dict.v.get("N");
    const first = so.dict.v.get("First");
    if (typeof n !== "number" || typeof first !== "number" || !Number.isInteger(n) || !Number.isInteger(first) || n < 0 || n > 1_000_000) throw new UnscannableStream("bad object stream header");
    const text = so.decoded.toString("latin1");
    const hdr = new PdfReader(text.slice(0, first));
    const offsets: number[] = [];
    for (let i = 0; i < n; i++) {
      const num = hdr.value();
      const off = hdr.value();
      if (typeof num !== "number" || typeof off !== "number") throw new UnscannableStream("bad object stream index");
      offsets.push(off);
    }
    for (const off of offsets) {
      const r = new PdfReader(text);
      r.pos = first + off;
      values.push(r.value());
    }
  }
  return { values, streams };
}

// ---------------------------------------------------------------------------------------------
// Structural rules
// ---------------------------------------------------------------------------------------------

export type StructuralCode = "ENCRYPTED" | "JAVASCRIPT" | "ACTIVE_CONTENT" | "EMBEDDED_FILES" | "OPTIONAL_CONTENT" | "ACROFORM" | "ANNOTATIONS";

/** Action types (/S) that are refused. /GoTo (an in-document jump) is not one of them. */
const ACTION_TYPES = new Set(["Launch", "URI", "Named", "SubmitForm", "ImportData", "ResetForm", "GoToR", "GoToE", "RichMediaExecute", "Rendition", "Sound", "Movie", "Hide", "SetOCGState", "Trans", "GoTo3DView"]);
const ANNOT_SUBTYPES = new Set(["Text", "Link", "FreeText", "Line", "Square", "Circle", "Polygon", "PolyLine", "Highlight", "Underline", "Squiggly", "StrikeOut", "Stamp", "Caret", "Ink", "Popup", "FileAttachment", "Sound", "Movie", "Widget", "Screen", "PrinterMark", "TrapNet", "Watermark", "3D", "Redact", "RichMedia", "Projection"]);

/** Walks every value and reports every forbidden structure, with the key or action name that triggered it. */
export function structuralFindingsDetailed(values: PdfValue[]): Map<StructuralCode, Set<string>> {
  const found = new Map<StructuralCode, Set<string>>();
  const out = {
    add(code: StructuralCode, detail: string) {
      if (!found.has(code)) found.set(code, new Set());
      found.get(code)!.add(detail);
    },
  };
  const seen = new Set<unknown>();
  const visit = (v: PdfValue, depth: number): void => {
    if (depth > 200 || v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const x of v) visit(x, depth + 1);
      return;
    }
    if (!isDict(v)) return;
    const d = v.v;
    for (const [k, val] of d) {
      if (k === "AA") out.add("ACTIVE_CONTENT", "/AA");
      if (k === "OpenAction" && !Array.isArray(val)) out.add("ACTIVE_CONTENT", "/OpenAction");
      if (k === "JS" || k === "JavaScript") out.add("JAVASCRIPT", `/${k}`);
      if (k === "URI" || k.startsWith("RichMedia")) out.add("ACTIVE_CONTENT", `/${k}`);
      if (k === "EmbeddedFiles" || k === "EmbeddedFile" || k === "EF") out.add("EMBEDDED_FILES", `/${k}`);
      if (k === "OCProperties" || k === "OC") out.add("OPTIONAL_CONTENT", `/${k}`);
      if (k === "AcroForm" || k === "XFA") out.add("ACROFORM", `/${k}`);
      if (k === "Annots" && !(Array.isArray(val) && val.length === 0)) out.add("ANNOTATIONS", "/Annots");
    }
    const s = d.get("S");
    if (isName(s)) {
      if (s.v === "JavaScript") out.add("JAVASCRIPT", "/S /JavaScript");
      else if (ACTION_TYPES.has(s.v)) out.add("ACTIVE_CONTENT", `/S /${s.v}`);
    }
    const type = d.get("Type");
    if (isName(type, "OCG") || isName(type, "OCMD")) out.add("OPTIONAL_CONTENT", `/Type /${(type as PdfName).v}`);
    if (isName(type, "EmbeddedFile")) out.add("EMBEDDED_FILES", "/Type /EmbeddedFile");
    if (isName(type, "Annot")) out.add("ANNOTATIONS", "/Type /Annot");
    const sub = d.get("Subtype");
    if (isName(sub) && d.has("Rect") && ANNOT_SUBTYPES.has(sub.v)) out.add(sub.v === "Widget" ? "ACROFORM" : sub.v === "FileAttachment" ? "EMBEDDED_FILES" : "ANNOTATIONS", `/Subtype /${sub.v}`);
    for (const val of d.values()) visit(val, depth + 1);
  };
  for (const v of values) visit(v, 0);
  return found;
}

/** The finding codes only (see structuralFindingsDetailed). Exported for tests. */
export function structuralFindings(values: PdfValue[]): Set<StructuralCode> {
  return new Set(structuralFindingsDetailed(values).keys());
}

/** True if any value carries an /Encrypt entry. */
export function hasEncrypt(values: PdfValue[]): boolean {
  return values.some((v) => isDict(v) && v.v.has("Encrypt"));
}

/** Streams whose decoded bytes are content-like (not fonts, not XRef, not images). */
export function isContentLike(so: PdfStreamObj): boolean {
  if (!so.decoded) return false;
  const d = so.dict.v;
  if (isName(d.get("Subtype"), "Image") || isName(d.get("Type"), "ObjStm")) return false;
  if (d.has("Length1") || d.has("Length2") || d.has("Length3")) return false;
  const st = d.get("Subtype");
  if (isName(st) && ["Type1C", "CIDFontType0C", "OpenType"].includes(st.v)) return false;
  return true;
}
