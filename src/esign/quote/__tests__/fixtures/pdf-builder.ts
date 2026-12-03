// Test-only generator for SYNTHETIC PDFs. Every fixture in this directory is built here, in test
// setup, from fictitious content: no real Cin7 PDF, letterhead, customer, VAT or bank detail is
// ever committed. The output is a plain, uncompressed PDF 1.4 (Helvetica, WinAnsi), which is
// enough to exercise text extraction, the matcher and every hygiene rule.

import { deflateSync, deflateRawSync } from "node:zlib";

export interface PdfText {
  x: number;
  y: number;
  text: string;
  size?: number;
}

export interface PdfExtras {
  /** Adds a /Link annotation to the first page. */
  annotation?: boolean;
  /** Adds a document-level /OpenAction JavaScript action. */
  javascript?: boolean;
  /** Adds an /EmbeddedFiles name tree with one small file. */
  embeddedFile?: boolean;
  /** Adds /OCProperties with one optional-content group. */
  optionalContent?: boolean;
  /** Adds an /AcroForm with one text field. */
  acroForm?: boolean;
  /** Appends an incremental update (a second xref section and %%EOF). */
  incrementalUpdate?: boolean;
}

function esc(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function contentStream(items: PdfText[]): string {
  return items.map((t) => `BT /F1 ${t.size ?? 10} Tf ${t.x} ${t.y} Td (${esc(t.text)}) Tj ET`).join("\n");
}

/** Builds a PDF whose pages each hold the given positioned text runs. Text is WinAnsi (latin1). */
export function buildPdf(pages: PdfText[][], extras: PdfExtras = {}): Buffer {
  const objs: string[] = []; // objs[i] is object number i+1
  const add = (body: string): number => {
    objs.push(body);
    return objs.length;
  };
  const catalogNo = add(""); // placeholder, filled below
  const pagesNo = add("");
  const fontNo = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");

  const pageNos: number[] = [];
  let fieldNo: number | null = null;
  pages.forEach((items, i) => {
    const stream = contentStream(items);
    const contentNo = add(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
    let annots = "";
    if (i === 0 && extras.annotation) {
      const a = add("<< /Type /Annot /Subtype /Link /Rect [10 10 100 30] /Border [0 0 0] /A << /S /URI /URI (https://example.invalid/) >> >>");
      annots = ` /Annots [${a} 0 R]`;
    }
    if (i === 0 && extras.acroForm) {
      fieldNo = add("<< /Type /Annot /Subtype /Widget /FT /Tx /T (Field1) /V (x) /Rect [10 40 100 60] /P 0 0 R >>");
      annots = annots ? annots.replace("]", ` ${fieldNo} 0 R]`) : ` /Annots [${fieldNo} 0 R]`;
    }
    const pageNo = add(
      `<< /Type /Page /Parent ${pagesNo} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontNo} 0 R >> >> /Contents ${contentNo} 0 R${annots} >>`,
    );
    pageNos.push(pageNo);
  });
  if (fieldNo !== null) objs[fieldNo - 1] = objs[fieldNo - 1].replace("/P 0 0 R", `/P ${pageNos[0]} 0 R`);

  let catalogExtra = "";
  const names: string[] = [];
  if (extras.javascript) {
    const js = add("<< /S /JavaScript /JS (app.alert\\('synthetic'\\);) >>");
    catalogExtra += ` /OpenAction ${js} 0 R`;
    names.push(`/JavaScript << /Names [(synthetic) ${js} 0 R] >>`);
  }
  if (extras.embeddedFile) {
    const data = "synthetic attachment";
    const ef = add(`<< /Type /EmbeddedFile /Length ${data.length} >>\nstream\n${data}\nendstream`);
    const spec = add(`<< /Type /Filespec /F (synthetic.txt) /UF (synthetic.txt) /EF << /F ${ef} 0 R >> >>`);
    names.push(`/EmbeddedFiles << /Names [(synthetic.txt) ${spec} 0 R] >>`);
  }
  if (names.length) catalogExtra += ` /Names << ${names.join(" ")} >>`;
  if (extras.optionalContent) {
    const ocg = add("<< /Type /OCG /Name (Hidden layer) >>");
    catalogExtra += ` /OCProperties << /OCGs [${ocg} 0 R] /D << /Order [${ocg} 0 R] /OFF [${ocg} 0 R] >> >>`;
  }
  if (extras.acroForm && fieldNo !== null) catalogExtra += ` /AcroForm << /Fields [${fieldNo} 0 R] >>`;

  objs[catalogNo - 1] = `<< /Type /Catalog /Pages ${pagesNo} 0 R${catalogExtra} >>`;
  objs[pagesNo - 1] = `<< /Type /Pages /Kids [${pageNos.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageNos.length} >>`;

  let out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets: number[] = [];
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalogNo} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;

  if (extras.incrementalUpdate) {
    // Revision 2 replaces the first page's content with different text: the classic "what you
    // see is not what was validated" shape that the single-revision rule exists to stop.
    const newNo = objs.length + 1;
    const stream = contentStream([{ x: 50, y: 800, text: "Revised content" }]);
    const objAt = Buffer.byteLength(out, "latin1");
    out += `${newNo} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`;
    const xref2 = Buffer.byteLength(out, "latin1");
    out += `xref\n${newNo} 1\n${String(objAt).padStart(10, "0")} 00000 n \n`;
    out += `trailer\n<< /Size ${newNo + 1} /Root ${catalogNo} 0 R /Prev ${xrefAt} >>\nstartxref\n${xref2}\n%%EOF\n`;
  }
  return Buffer.from(out, "latin1");
}

/** Lays text out top-down as simple rows: each row is a list of [x, text] cells on one baseline. */
export function page(rows: Array<Array<[number, string]>>, top = 800, step = 16): PdfText[] {
  const out: PdfText[] = [];
  rows.forEach((cells, i) => {
    for (const [x, text] of cells) out.push({ x, y: top - i * step, text });
  });
  return out;
}

export interface Pdf15Options {
  /** Raw page content-stream operators. */
  content: string;
  /** Flate-compress the content stream (default true). */
  compressContent?: boolean;
  /** Extra entries appended to the page dictionary (e.g. " /AA << ... >>"). */
  pageExtra?: string;
  /** One annotation dictionary placed (with the page, catalog and font) inside the object stream. */
  annot?: string | null;
  /** Extra entries appended to the catalog dictionary. */
  catalogExtra?: string;
  mediaBox?: string;
  cropBox?: string;
  /** A ToUnicode CMap body for font /F1, stored as a Flate-compressed stream. */
  toUnicode?: string;
}

/**
 * A PDF-1.5 file whose catalog, pages, page, font and annotation live inside a Flate-compressed
 * OBJECT STREAM, indexed by a compressed XREF STREAM: the layout in which forbidden names are
 * invisible to a raw byte scan. Adapted from the financial-correctness reviewer's reproduction.
 */
export function buildPdf15(o: Pdf15Options): Buffer {
  const pageDict = `<< /Type /Page /Parent 2 0 R /MediaBox ${o.mediaBox ?? "[0 0 595 842]"}${o.cropBox ? ` /CropBox ${o.cropBox}` : ""} /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R${o.annot ? " /Annots [6 0 R]" : ""}${o.pageExtra ?? ""} >>`;
  const inStm: Array<[number, string]> = [
    [1, `<< /Type /Catalog /Pages 2 0 R${o.catalogExtra ?? ""} >>`],
    [2, "<< /Type /Pages /Kids [5 0 R] /Count 1 >>"],
    [3, `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding${o.toUnicode ? " /ToUnicode 9 0 R" : ""} >>`],
    [5, pageDict],
  ];
  if (o.annot) inStm.push([6, o.annot]);
  let body = "";
  const hdr: string[] = [];
  for (const [n, s] of inStm) {
    hdr.push(`${n} ${body.length}`);
    body += s + "\n";
  }
  const head = hdr.join(" ") + "\n";
  const stmData = deflateSync(Buffer.from(head + body, "latin1"));
  const parts: Buffer[] = [];
  let off = 0;
  const offs: Record<number, number> = {};
  const push = (b: Buffer) => {
    parts.push(b);
    off += b.length;
  };
  const streamObj = (n: number, data: Buffer, compressed: boolean) => {
    offs[n] = off;
    push(Buffer.from(`${n} 0 obj\n<< /Length ${data.length}${compressed ? " /Filter /FlateDecode" : ""} >>\nstream\n`, "latin1"));
    push(data);
    push(Buffer.from("\nendstream\nendobj\n", "latin1"));
  };
  push(Buffer.from("%PDF-1.5\n%\xE2\xE3\xCF\xD3\n", "latin1"));
  const compress = o.compressContent ?? true;
  const content = Buffer.from(o.content, "latin1");
  streamObj(4, compress ? deflateSync(content) : content, compress);
  if (o.toUnicode) streamObj(9, deflateSync(Buffer.from(o.toUnicode, "latin1")), true);
  offs[7] = off;
  push(Buffer.from(`7 0 obj\n<< /Type /ObjStm /N ${inStm.length} /First ${head.length} /Filter /FlateDecode /Length ${stmData.length} >>\nstream\n`, "latin1"));
  push(stmData);
  push(Buffer.from("\nendstream\nendobj\n", "latin1"));
  offs[8] = off;
  const rows: Buffer[] = [];
  const row = (t: number, a: number, b: number) => {
    const r = Buffer.alloc(7);
    r[0] = t;
    r.writeUInt32BE(a, 1);
    r.writeUInt16BE(b, 5);
    rows.push(r);
  };
  row(0, 0, 65535);
  const idx = new Map(inStm.map(([n], i) => [n, i]));
  for (let n = 1; n <= 9; n++) {
    if (idx.has(n)) row(2, 7, idx.get(n)!);
    else if (offs[n] !== undefined) row(1, offs[n], 0);
    else row(0, 0, 0);
  }
  const x = deflateSync(Buffer.concat(rows));
  push(Buffer.from(`8 0 obj\n<< /Type /XRef /Size 10 /W [1 4 2] /Root 1 0 R /Filter /FlateDecode /Length ${x.length} >>\nstream\n`, "latin1"));
  push(x);
  push(Buffer.from(`\nendstream\nendobj\nstartxref\n${offs[8]}\n%%EOF\n`, "latin1"));
  return Buffer.concat(parts);
}

/** Text-showing content: one BT/ET block per [x, y, text], with optional operators before it. */
export function textOps(runs: Array<[number, number, string]>, before = ""): string {
  return `${before}\n` + runs.map(([x, y, t]) => `BT /F1 10 Tf ${x} ${y} Td (${esc(t)}) Tj ET`).join("\n");
}

/** A ToUnicode CMap body with single-byte bfchar mappings: [code, unicode] pairs. */
export function toUnicodeCMap(pairs: Array<[number, number]>): string {
  const hex = (n: number, w: number) => n.toString(16).toUpperCase().padStart(w, "0");
  return [
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Synthetic-UCS def /CMapType 2 def",
    "1 begincodespacerange <00> <FF> endcodespacerange",
    `${pairs.length} beginbfchar`,
    ...pairs.map(([c, u]) => `<${hex(c, 2)}> <${hex(u, 4)}>`),
    "endbfchar endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");
}

export interface ReviewPdfOptions {
  pageExtra?: string;
  annot?: string;
  catalogExtra?: string;
  content?: string;
  /** Extra entries inside the page /Resources dictionary. */
  resources?: string;
  /** Extra entries in the object-stream dictionary. */
  stmDictExtra?: string;
  /** Replaces "/Filter /FlateDecode" on the object stream. */
  stmFilter?: string;
  /** Encodes the object-stream body (default: deflate). */
  encodeStm?: (b: Buffer) => Buffer;
  /** Extra top-level objects: number -> body. */
  extraObjs?: Record<number, string>;
  contentFilter?: boolean;
}

/**
 * The second financial-correctness review's builder (scratchpad hyg2.mts), ported verbatim in
 * behaviour: PDF-1.5, catalog/pages/font/page(/annot) in an object stream, UNCOMPRESSED xref stream,
 * hooks for the object-stream filter, its decode parameters and extra objects.
 */
export function buildReviewPdf(o: ReviewPdfOptions = {}): Buffer {
  const content = o.content ?? "BT /F1 10 Tf 50 800 Td (Synthetic quotation Total 286.00) Tj ET";
  const inStm: Array<[number, string]> = [
    [1, `<< /Type /Catalog /Pages 2 0 R${o.catalogExtra ?? ""} >>`],
    [2, "<< /Type /Pages /Kids [5 0 R] /Count 1 >>"],
    [3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"],
    [5, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >>${o.resources ?? ""} >> /Contents 4 0 R${o.annot ? " /Annots [6 0 R]" : ""}${o.pageExtra ?? ""} >>`],
  ];
  if (o.annot) inStm.push([6, o.annot]);
  let body = "";
  const hdr: string[] = [];
  for (const [n, s] of inStm) {
    hdr.push(`${n} ${body.length}`);
    body += s + "\n";
  }
  const head = hdr.join(" ") + "\n";
  const plain = Buffer.from(head + body, "latin1");
  const stmData = o.encodeStm ? o.encodeStm(plain) : deflateSync(plain);
  const parts: Buffer[] = [];
  let off = 0;
  const offs: Record<number, number> = {};
  const push = (b: Buffer) => {
    parts.push(b);
    off += b.length;
  };
  push(Buffer.from("%PDF-1.5\n%\xE2\xE3\xCF\xD3\n", "latin1"));
  const cBytes = o.contentFilter ? deflateSync(Buffer.from(content, "latin1")) : Buffer.from(content, "latin1");
  offs[4] = off;
  push(Buffer.from(`4 0 obj\n<< /Length ${cBytes.length}${o.contentFilter ? " /Filter /FlateDecode" : ""} >>\nstream\n`, "latin1"));
  push(cBytes);
  push(Buffer.from("\nendstream\nendobj\n", "latin1"));
  for (const [n, s] of Object.entries(o.extraObjs ?? {})) {
    offs[Number(n)] = off;
    push(Buffer.from(`${n} 0 obj\n${s}\nendobj\n`, "latin1"));
  }
  offs[7] = off;
  push(Buffer.from(`7 0 obj\n<< /Type /ObjStm /N ${inStm.length} /First ${head.length} ${o.stmFilter ?? "/Filter /FlateDecode"}${o.stmDictExtra ?? ""} /Length ${stmData.length} >>\nstream\n`, "latin1"));
  push(stmData);
  push(Buffer.from("\nendstream\nendobj\n", "latin1"));
  const maxN = 20;
  offs[8] = off;
  const rows: Buffer[] = [];
  const row = (t: number, a: number, b: number) => {
    const r = Buffer.alloc(7);
    r[0] = t;
    r.writeUInt32BE(a, 1);
    r.writeUInt16BE(b, 5);
    rows.push(r);
  };
  row(0, 0, 65535);
  const idx = new Map(inStm.map(([n], i) => [n, i]));
  for (let n = 1; n < maxN; n++) {
    if (idx.has(n)) row(2, 7, idx.get(n)!);
    else if (offs[n] !== undefined) row(1, offs[n], 0);
    else row(0, 0, 0);
  }
  const x = Buffer.concat(rows);
  push(Buffer.from(`8 0 obj\n<< /Type /XRef /Size ${maxN} /W [1 4 2] /Root 1 0 R /Length ${x.length} >>\nstream\n`, "latin1"));
  push(x);
  push(Buffer.from(`\nendstream\nendobj\nstartxref\n${offs[8]}\n%%EOF\n`, "latin1"));
  return Buffer.concat(parts);
}

/** PNG "Up" predictor encoding (Predictor 12) with the given column count. */
export function pngUp(buf: Buffer, c: number): Buffer {
  const rowsN = Math.ceil(buf.length / c);
  const padded = Buffer.alloc(rowsN * c, 0x20);
  buf.copy(padded);
  const out: Buffer[] = [];
  let prev = Buffer.alloc(c);
  for (let r = 0; r < rowsN; r++) {
    const cur = padded.subarray(r * c, (r + 1) * c);
    const enc = Buffer.alloc(c + 1);
    enc[0] = 2;
    for (let i = 0; i < c; i++) enc[i + 1] = (cur[i] - prev[i]) & 0xff;
    out.push(enc);
    prev = Buffer.from(cur);
  }
  return Buffer.concat(out);
}

/** A zlib stream whose first (stored) block contains the bytes "endstream" (review case b_endstream_in_data). */
export function zlibWithEndstreamInside(b: Buffer): Buffer {
  const pre = Buffer.from("% endstream marker\n", "latin1");
  const raw1 = Buffer.concat([Buffer.from([0x00, pre.length & 0xff, pre.length >> 8, ~pre.length & 0xff, (~pre.length >> 8) & 0xff]), pre]);
  return Buffer.concat([Buffer.from([0x78, 0x9c]), raw1, deflateRawSync(b), Buffer.alloc(4)]);
}

/** Test-only PDF LZW encoder (clear code first, 9-12 bit codes, EarlyChange 0 or 1). */
export function lzwEncode(input: Buffer, earlyChange = 1): Buffer {
  const out: number[] = [];
  let acc = 0;
  let accBits = 0;
  let width = 9;
  const emit = (code: number) => {
    acc = (acc << width) | code;
    accBits += width;
    while (accBits >= 8) {
      out.push((acc >>> (accBits - 8)) & 255);
      accBits -= 8;
    }
    acc &= (1 << accBits) - 1;
  };
  const dict = new Map<string, number>();
  for (let i = 0; i < 256; i++) dict.set(String.fromCharCode(i), i);
  let next = 258;
  let decNext = 258;
  let emitted = 0;
  // Mirror the decoder's code-width schedule (it adds an entry from its second code on).
  const afterEmit = () => {
    emitted++;
    if (emitted >= 2 && decNext < 4096) decNext++;
    const n = decNext + earlyChange;
    if ((n & (n - 1)) === 0 && width < 12) width = Math.min(Math.log2(n) + 1, 12);
  };
  emit(256);
  let w = "";
  for (const byte of input) {
    const c = String.fromCharCode(byte);
    const wc = w + c;
    if (dict.has(wc)) {
      w = wc;
      continue;
    }
    emit(dict.get(w)!);
    afterEmit();
    if (next < 4096) dict.set(wc, next++);
    w = c;
  }
  if (w) {
    emit(dict.get(w)!);
    afterEmit();
  }
  emit(257);
  if (accBits > 0) out.push((acc << (8 - accBits)) & 255);
  return Buffer.from(out);
}

export type XrefAttackMode = "plain" | "nested" | "comment" | "nul";

/**
 * Third review's builder (scratchpad hyg5.mts): the object stream is reached only through the xref,
 * (nested) inside another stream's data, or with comments / NUL bytes between its header tokens.
 */
export function buildXrefAttackPdf(mode: XrefAttackMode, catalogExtra = "", pageExtra = ""): Buffer {
  const content = "BT /F1 10 Tf 50 800 Td (Synthetic quotation Total 286.00) Tj ET";
  const inStm: Array<[number, string]> = [
    [1, `<< /Type /Catalog /Pages 2 0 R${catalogExtra} >>`],
    [2, "<< /Type /Pages /Kids [5 0 R] /Count 1 >>"],
    [3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"],
    [5, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R${pageExtra} >>`],
  ];
  let body = "";
  const hdr: string[] = [];
  for (const [n, s] of inStm) {
    hdr.push(`${n} ${body.length}`);
    body += s + "\n";
  }
  const head = hdr.join(" ") + "\n";
  const stmData = deflateSync(Buffer.from(head + body, "latin1"));
  const sep = mode === "comment" ? " %x\n" : mode === "nul" ? "\x00" : " ";
  const objStm = Buffer.concat([Buffer.from(`7${sep}0${sep}obj\n<< /Type /ObjStm /N ${inStm.length} /First ${head.length} /Filter /FlateDecode /Length ${stmData.length} >>\nstream\n`, "latin1"), stmData, Buffer.from("\nendstream\nendobj\n", "latin1")]);
  const parts: Buffer[] = [];
  let off = 0;
  const offs: Record<number, number> = {};
  const push = (b: Buffer) => {
    parts.push(b);
    off += b.length;
  };
  push(Buffer.from("%PDF-1.5\n%\xE2\xE3\xCF\xD3\n", "latin1"));
  offs[4] = off;
  push(Buffer.from(`4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`, "latin1"));
  if (mode === "nested") {
    push(Buffer.from(`20 0 obj\n<< /Length ${objStm.length + 2} >>\nstream\n`, "latin1"));
    offs[7] = off;
    push(objStm);
    push(Buffer.from("\n\nendstream\nendobj\n", "latin1"));
  } else {
    offs[7] = off;
    push(objStm);
  }
  offs[8] = off;
  const rows: Buffer[] = [];
  const row = (t: number, a: number, b: number) => {
    const r = Buffer.alloc(7);
    r[0] = t;
    r.writeUInt32BE(a, 1);
    r.writeUInt16BE(b, 5);
    rows.push(r);
  };
  row(0, 0, 65535);
  const idx = new Map(inStm.map(([n], i) => [n, i]));
  for (let n = 1; n < 21; n++) {
    if (idx.has(n)) row(2, 7, idx.get(n)!);
    else if (offs[n] !== undefined) row(1, offs[n], 0);
    else row(0, 0, 0);
  }
  const x = Buffer.concat(rows);
  push(Buffer.from(`8 0 obj\n<< /Type /XRef /Size 21 /W [1 4 2] /Root 1 0 R /Length ${x.length} >>\nstream\n`, "latin1"));
  push(x);
  push(Buffer.from(`\nendstream\nendobj\nstartxref\n${offs[8]}\n%%EOF\n`, "latin1"));
  return Buffer.concat(parts);
}
