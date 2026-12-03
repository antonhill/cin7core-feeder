// Test-only generator for SYNTHETIC PDFs. Every fixture in this directory is built here, in test
// setup, from fictitious content: no real Cin7 PDF, letterhead, customer, VAT or bank detail is
// ever committed. The output is a plain, uncompressed PDF 1.4 (Helvetica, WinAnsi), which is
// enough to exercise text extraction, the matcher and every hygiene rule.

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
