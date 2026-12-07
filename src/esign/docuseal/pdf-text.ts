import "server-only";
import { inflateSync } from "node:zlib";

/**
 * Minimal text extraction for DocuSeal-generated audit-log PDFs (adapter-owned audit-log parsing,
 * design §4.3). It is NOT a general PDF parser: it reads uncompressed object tables, inflates
 * FlateDecode content streams, maps glyph codes through each font's ToUnicode CMap and joins
 * text runs that share a baseline. Anything it cannot read yields less text, and the audit-log
 * parser then reports the missing fields as null, which fails closed (completion source
 * "unknown"). Bounded: input size, stream count and inflated size are capped.
 */

const MAX_INPUT = 25 * 1024 * 1024;
const MAX_INFLATED = 8 * 1024 * 1024;
const MAX_OBJECTS = 5000;

type PdfObject = { dict: string; stream: Buffer | null };

function parseObjects(buf: Buffer): Map<number, PdfObject> {
  const src = buf.toString("latin1");
  const objs = new Map<number, PdfObject>();
  const re = /(\d+)\s+\d+\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) && objs.size < MAX_OBJECTS) {
    const start = m.index + m[0].length;
    const end = src.indexOf("endobj", start);
    if (end < 0) break;
    const body = src.slice(start, end);
    const sIdx = body.search(/\bstream\r?\n/);
    let dict = body;
    let stream: Buffer | null = null;
    if (sIdx >= 0) {
      dict = body.slice(0, sIdx);
      const nl = body.indexOf("\n", sIdx) + 1;
      const eIdx = body.lastIndexOf("endstream");
      if (eIdx > nl) {
        let raw = Buffer.from(body.slice(nl, eIdx), "latin1");
        const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
        if (len && Number(len[1]) <= raw.length) raw = raw.subarray(0, Number(len[1]));
        stream = raw;
      }
    }
    objs.set(Number(m[1]), { dict, stream });
    re.lastIndex = end;
  }
  return objs;
}

function decodeStream(o: PdfObject): Buffer | null {
  if (!o.stream) return null;
  if (!/\/Filter\s*\/FlateDecode/.test(o.dict)) return /\/Filter/.test(o.dict) ? null : o.stream;
  try {
    return inflateSync(o.stream, { maxOutputLength: MAX_INFLATED });
  } catch {
    return null;
  }
}

/** Returns the balanced `<< ... >>` dictionary text that follows `key` in `text`, or a ref id. */
function dictOrRef(text: string, key: string): { dict?: string; ref?: number } | null {
  const i = text.indexOf(key);
  if (i < 0) return null;
  const rest = text.slice(i + key.length);
  const ref = /^\s*(\d+)\s+\d+\s+R/.exec(rest);
  if (ref) return { ref: Number(ref[1]) };
  const open = rest.indexOf("<<");
  if (open < 0 || rest.slice(0, open).trim() !== "") return null;
  let depth = 0;
  for (let k = open; k < rest.length - 1; k++) {
    if (rest[k] === "<" && rest[k + 1] === "<") { depth++; k++; continue; }
    if (rest[k] === ">" && rest[k + 1] === ">") { depth--; k++; if (depth === 0) return { dict: rest.slice(open + 2, k - 1) }; }
  }
  return null;
}

function resolveDict(objs: Map<number, PdfObject>, d: { dict?: string; ref?: number } | null): string | null {
  if (!d) return null;
  if (d.dict !== undefined) return d.dict;
  return d.ref !== undefined ? objs.get(d.ref)?.dict ?? null : null;
}

type CMap = { map: Map<number, string>; bytes: 1 | 2 };

function hexToUtf16(hex: string): string {
  const b = Buffer.from(hex.length % 2 ? hex + "0" : hex, "hex");
  let s = "";
  for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode(b.readUInt16BE(i));
  return s;
}

/** Total bfchar/bfrange entries one CMap may expand to (a 2-byte code space has 65,536). */
const MAX_CMAP_ENTRIES = 65_536;

export function parseCMap(text: string): CMap {
  const map = new Map<number, string>();
  let budget = MAX_CMAP_ENTRIES;
  let bytes: 1 | 2 = 1;
  const cs = /begincodespacerange\s*<([0-9a-fA-F]+)>/.exec(text);
  if (cs && cs[1].length >= 4) bytes = 2;
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const p of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      if (budget-- <= 0) return { map, bytes };
      map.set(parseInt(p[1], 16), hexToUtf16(p[2]));
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const p of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(p[1], 16);
      const hi = Math.min(parseInt(p[2], 16), lo + 0xffff, lo + budget - 1);
      if (hi < lo) return { map, bytes };
      budget -= hi - lo + 1;
      if (p[4] !== undefined) {
        const base = Buffer.from(p[4], "hex");
        if (base.length < 2) continue;
        for (let c = lo; c <= hi; c++) {
          const dst = Buffer.from(base);
          dst.writeUInt16BE((dst.readUInt16BE(dst.length - 2) + (c - lo)) & 0xffff, dst.length - 2);
          map.set(c, hexToUtf16(dst.toString("hex")));
        }
      } else if (p[5] !== undefined) {
        const items = [...p[5].matchAll(/<([0-9a-fA-F]+)>/g)].map((x) => hexToUtf16(x[1]));
        items.forEach((v, k) => map.set(lo + k, v));
      }
    }
  }
  return { map, bytes };
}

function fontsForPage(objs: Map<number, PdfObject>, pageDict: string): Map<string, CMap | null> {
  const fonts = new Map<string, CMap | null>();
  const resources = resolveDict(objs, dictOrRef(pageDict, "/Resources"));
  if (!resources) return fonts;
  const fontDict = resolveDict(objs, dictOrRef(resources, "/Font"));
  if (!fontDict) return fonts;
  for (const f of fontDict.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
    const fo = objs.get(Number(f[2]));
    const tu = fo ? /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(fo.dict) : null;
    const cmapObj = tu ? objs.get(Number(tu[1])) : undefined;
    const cmapText = cmapObj ? decodeStream(cmapObj) : null;
    fonts.set(f[1], cmapText ? parseCMap(cmapText.toString("latin1")) : null);
  }
  return fonts;
}

type Tok = { t: "num"; v: number } | { t: "str"; v: Buffer } | { t: "name"; v: string } | { t: "op"; v: string } | { t: "arr"; v: Tok[] };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const stack: Tok[][] = [out];
  let i = 0;
  const push = (t: Tok) => stack[stack.length - 1].push(t);
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "%") { while (i < src.length && src[i] !== "\n" && src[i] !== "\r") i++; continue; }
    if (c === "[") { const arr: Tok[] = []; push({ t: "arr", v: arr }); stack.push(arr); i++; continue; }
    if (c === "]") { if (stack.length > 1) stack.pop(); i++; continue; }
    if (c === "(") {
      let depth = 1; i++;
      const bytes: number[] = [];
      while (i < src.length && depth > 0) {
        const ch = src[i];
        if (ch === "\\") {
          const n = src[i + 1];
          const esc: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 };
          if (n in esc) { bytes.push(esc[n]); i += 2; continue; }
          const oct = /^[0-7]{1,3}/.exec(src.slice(i + 1, i + 4));
          if (oct) { bytes.push(parseInt(oct[0], 8) & 0xff); i += 1 + oct[0].length; continue; }
          i += 2; continue;
        }
        if (ch === "(") depth++;
        if (ch === ")") { depth--; if (depth === 0) { i++; break; } }
        bytes.push(ch.charCodeAt(0) & 0xff); i++;
      }
      push({ t: "str", v: Buffer.from(bytes) });
      continue;
    }
    if (c === "<" && src[i + 1] === "<") { i += 2; continue; }
    if (c === ">" && src[i + 1] === ">") { i += 2; continue; }
    if (c === "<") {
      const end = src.indexOf(">", i);
      const hex = src.slice(i + 1, end < 0 ? src.length : end).replace(/\s+/g, "");
      push({ t: "str", v: Buffer.from(hex.length % 2 ? hex + "0" : hex, "hex") });
      i = end < 0 ? src.length : end + 1;
      continue;
    }
    if (c === "/") {
      const m = /^\/[^\s/<>[\]()%{}]*/.exec(src.slice(i, i + 128));
      push({ t: "name", v: m ? m[0].slice(1) : "" });
      i += m ? m[0].length : 1;
      continue;
    }
    const m = /^[^\s/<>[\]()%{}]+/.exec(src.slice(i, i + 64));
    if (!m) { i++; continue; }
    const w = m[0];
    i += w.length;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) push({ t: "num", v: Number(w) });
    else push({ t: "op", v: w });
  }
  return out;
}

function decodeText(bytes: Buffer, cmap: CMap | null | undefined): string {
  if (!cmap) return bytes.toString("latin1");
  let s = "";
  if (cmap.bytes === 2) {
    for (let i = 0; i + 1 < bytes.length; i += 2) s += cmap.map.get(bytes.readUInt16BE(i)) ?? "";
  } else {
    for (const b of bytes) s += cmap.map.get(b) ?? String.fromCharCode(b);
  }
  return s;
}

function contentText(content: string, fonts: Map<string, CMap | null>): string {
  const toks = tokenize(content);
  const lines: string[] = [];
  let line = "";
  let cmap: CMap | null | undefined;
  let y = 0;
  let lineY: number | null = null;
  const operands: Tok[] = [];
  const emit = (s: string) => {
    if (!s) return;
    if (lineY !== null && Math.abs(lineY - y) > 0.5) { lines.push(line); line = ""; }
    lineY = y;
    line += s;
  };
  for (const tok of toks) {
    if (tok.t !== "op") { operands.push(tok); continue; }
    const nums = operands.filter((o): o is { t: "num"; v: number } => o.t === "num").map((o) => o.v);
    switch (tok.v) {
      case "Tf": { const n = operands.find((o) => o.t === "name"); if (n && n.t === "name") cmap = fonts.get(n.v); break; }
      case "Tm": if (nums.length >= 6) y = nums[5]; break;
      case "Td": case "TD": if (nums.length >= 2) y += nums[1]; break;
      case "T*": y -= 1; break;
      case "BT": y = 0; lineY = lineY === null ? null : lineY; break;
      case "Tj": case "'": case '"': {
        if (tok.v !== "Tj") y -= 1;
        const s = operands.find((o) => o.t === "str");
        if (s && s.t === "str") emit(decodeText(s.v, cmap));
        break;
      }
      case "TJ": {
        const arr = operands.find((o) => o.t === "arr");
        if (arr && arr.t === "arr") {
          let s = "";
          for (const el of arr.v) {
            if (el.t === "str") s += decodeText(el.v, cmap);
            else if (el.t === "num" && el.v < -200) s += " ";
          }
          emit(s);
        }
        break;
      }
    }
    operands.length = 0;
  }
  if (line) lines.push(line);
  return lines.join("\n");
}

/** Extracts page text in page order. Never throws on malformed input; returns what it could read. */
export function extractPdfText(buf: Buffer): string {
  if (buf.length > MAX_INPUT || buf.subarray(0, 5).toString("latin1") !== "%PDF-") return "";
  const objs = parseObjects(buf);
  const pages = [...objs.entries()].filter(([, o]) => /\/Type\s*\/Page(?![s\w])/.test(o.dict)).sort((a, b) => a[0] - b[0]);
  const out: string[] = [];
  let inflated = 0;
  for (const [, page] of pages) {
    const fonts = fontsForPage(objs, page.dict);
    const contents = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(page.dict);
    if (!contents) continue;
    for (const r of contents[1].matchAll(/(\d+)\s+\d+\s+R/g)) {
      const o = objs.get(Number(r[1]));
      const data = o ? decodeStream(o) : null;
      if (!data) continue;
      inflated += data.length;
      if (inflated > MAX_INFLATED) return out.join("\n");
      out.push(contentText(data.toString("latin1"), fonts));
    }
  }
  return out.join("\n");
}
