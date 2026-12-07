import { deflateSync } from "node:zlib";

/**
 * Builds small synthetic PDFs for tests (fictitious content only). Lines are drawn with a Type0
 * Identity-H font whose glyph codes map through a ToUnicode CMap, like DocuSeal's audit log, so the
 * extractor is exercised on the same mechanism without committing a real audit log. A line may
 * be split into runs on the same baseline (label in a plain Type1 font, value in the Type0 font).
 */
export function auditLikePdf(lines: (string | [string, string])[]): Buffer {
  const chars = [...new Set(lines.flat().join(""))];
  const code = new Map(chars.map((c, i) => [c, i + 1]));
  const hex = (s: string) => [...s].map((c) => code.get(c)!.toString(16).padStart(4, "0")).join("");
  const utf16 = (c: string) => Buffer.from(c, "utf16le").swap16().toString("hex");
  const cmap = [
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
    "1 begincodespacerange <0000> <FFFF> endcodespacerange",
    `${chars.length} beginbfchar`,
    ...chars.map((c) => `<${code.get(c)!.toString(16).padStart(4, "0")}> <${utf16(c)}>`),
    "endbfchar endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");
  const ops: string[] = [];
  lines.forEach((l, i) => {
    const y = 800 - i * 14;
    if (Array.isArray(l)) {
      ops.push(`BT /F2 9 Tf 1 0 0 1 40 ${y} Tm (${l[0]}) Tj ET`);
      // value with TJ kerning; a large negative number is a word gap
      const [first, ...rest] = l[1].split(" ");
      ops.push(`BT /F1 9 Tf 1 0 0 1 90 ${y} Tm [<${hex(first)}>${rest.map((w) => ` -300 <${hex(w)}>`).join("")}] TJ ET`);
    } else {
      ops.push(`BT /F1 9 Tf 1 0 0 1 40 ${y} Tm <${hex(l)}> Tj ET`);
    }
  });
  const content = deflateSync(Buffer.from(ops.join("\n"), "latin1"));
  const cmapZ = deflateSync(Buffer.from(cmap, "latin1"));
  return assemble([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 7 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /Synthetic /Encoding /Identity-H /ToUnicode 6 0 R >>",
    { dict: `<< /Length ${content.length} /Filter /FlateDecode >>`, stream: content },
    { dict: `<< /Length ${cmapZ.length} /Filter /FlateDecode >>`, stream: cmapZ },
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]);
}

export function assemble(objs: (string | { dict: string; stream: Buffer })[]): Buffer {
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n", "latin1")];
  const offsets: number[] = [];
  let len = parts[0].length;
  objs.forEach((o, i) => {
    offsets.push(len);
    const b =
      typeof o === "string"
        ? Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, "latin1")
        : Buffer.concat([Buffer.from(`${i + 1} 0 obj\n${o.dict}\nstream\n`, "latin1"), o.stream, Buffer.from("\nendstream\nendobj\n", "latin1")]);
    parts.push(b);
    len += b.length;
  });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`;
  parts.push(Buffer.from(xref, "latin1"));
  return Buffer.concat(parts);
}

/** Base64url of a hex digest, as DocuSeal prints it in the audit log. */
export const b64url = (hex: string) => Buffer.from(hex, "hex").toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
