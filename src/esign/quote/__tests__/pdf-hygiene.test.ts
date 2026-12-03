import { describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import { analyseOperators } from "../pdf-render";
import { inspectPdf, scanPdfBytes, pdfOpCodes, runOutsideOrTiny, toUnicodeRemapsDigits, DEFAULT_PDF_LIMITS, type HygieneCode } from "../pdf-hygiene";
import { buildPdf, buildPdf15, page, textOps, toUnicodeCMap, type PdfExtras, type Pdf15Options } from "./fixtures/pdf-builder";

/** Byte-rule unit snippets have no xref; XREF_INVALID is asserted separately. */
const noXref = <T extends { code: string }>(v: T[]) => v.filter((x) => x.code !== "XREF_INVALID");
const clean = () => buildPdf([page([[[50, "Synthetic quotation"]], [[50, "Total"], [300, "250.00"]]])]);
const codes = (r: Awaited<ReturnType<typeof inspectPdf>>) => [...new Set(r.hygiene.violations.map((v) => v.code))];

describe("PDF hygiene (T1a): clean file", () => {
  it("passes and yields reading lines", async () => {
    const r = await inspectPdf(clean());
    expect(r.hygiene).toEqual({ status: "PASS", violations: [], pageCount: 1 });
    expect(r.lines).toEqual(["Synthetic quotation", "Total\t250.00"]);
  });

  it("does not detach or alter the caller's buffer", async () => {
    const pdf = clean();
    const copy = Buffer.from(pdf);
    await inspectPdf(pdf);
    expect(pdf.equals(copy)).toBe(true);
  });
});

describe("PDF hygiene: one synthetic fixture per forbidden feature is rejected", () => {
  it.each<[string, PdfExtras, HygieneCode]>([
    ["annotation", { annotation: true }, "ANNOTATIONS"],
    ["JavaScript", { javascript: true }, "JAVASCRIPT"],
    ["embedded file", { embeddedFile: true }, "EMBEDDED_FILES"],
    ["optional-content layer", { optionalContent: true }, "OPTIONAL_CONTENT"],
    ["AcroForm field", { acroForm: true }, "ACROFORM"],
    ["incremental update (second revision)", { incrementalUpdate: true }, "MULTIPLE_REVISIONS"],
  ])("%s -> FAIL %s, no lines returned", async (_, extras, code) => {
    const r = await inspectPdf(buildPdf([page([[[50, "Synthetic quotation"]]])], extras));
    expect(r.hygiene.status).toBe("FAIL");
    expect(codes(r)).toContain(code);
    expect(r.lines).toBeNull();
  });

  it("the structural layer catches each feature on its own (not just the byte scan)", async () => {
    for (const [extras, code] of [
      [{ annotation: true }, "ANNOTATIONS"],
      [{ javascript: true }, "JAVASCRIPT"],
      [{ embeddedFile: true }, "EMBEDDED_FILES"],
      [{ optionalContent: true }, "OPTIONAL_CONTENT"],
      [{ acroForm: true }, "ACROFORM"],
    ] as Array<[PdfExtras, HygieneCode]>) {
      const r = await inspectPdf(buildPdf([page([[[50, "x"]]])], extras));
      expect(r.hygiene.violations).toContainEqual(expect.objectContaining({ code, layer: "structure" }));
    }
  });
});

describe("PDF hygiene: byte layer", () => {
  it("sees #-escaped names (/J#53 is /JS)", () => {
    expect(scanPdfBytes(Buffer.from("%PDF-1.4\n1 0 obj << /S /JavaScript /J#53 (x) >> endobj"))).toContainEqual(expect.objectContaining({ code: "JAVASCRIPT", layer: "bytes" }));
    expect(scanPdfBytes(Buffer.from("%PDF-1.4\n<< /Acro#46orm 1 0 R >>"))).toContainEqual(expect.objectContaining({ code: "ACROFORM", layer: "bytes" }));
  });
  it("ignores an explicitly empty /Annots array but not a non-empty one", () => {
    expect(noXref(scanPdfBytes(Buffer.from("%PDF-1.4\n<< /Annots [ ] >>\n%%EOF")))).toEqual([]);
    expect(scanPdfBytes(Buffer.from("%PDF-1.4\n<< /Annots [4 0 R] >>\n%%EOF"))).toContainEqual(expect.objectContaining({ code: "ANNOTATIONS", layer: "bytes" }));
  });
  it("does not confuse longer names with forbidden ones (/JSX is not /JS)", () => {
    expect(noXref(scanPdfBytes(Buffer.from("%PDF-1.4\n<< /JSX 1 /OCGroup 2 >>\n%%EOF")))).toEqual([]);
  });
  it("flags encryption", () => {
    expect(scanPdfBytes(Buffer.from("%PDF-1.4\ntrailer << /Encrypt 5 0 R >>\n%%EOF"))).toContainEqual(expect.objectContaining({ code: "ENCRYPTED", layer: "bytes" }));
  });
  it("flags a /Prev trailer key (an update or a linearized file) as more than one revision", () => {
    expect(scanPdfBytes(Buffer.from("%PDF-1.4\ntrailer << /Prev 100 >>\n%%EOF"))).toContainEqual(expect.objectContaining({ code: "MULTIPLE_REVISIONS", layer: "bytes" }));
  });
});

describe("PDF hygiene: limits", () => {
  it("defaults are 10 MiB, 20 pages, 10 s", () => {
    expect(DEFAULT_PDF_LIMITS).toEqual({ maxBytes: 10 * 1024 * 1024, maxPages: 20, parseTimeoutMs: 10_000 });
  });

  it("an oversized file is refused before parsing", async () => {
    const big = Buffer.alloc(DEFAULT_PDF_LIMITS.maxBytes + 1, 0x20);
    big.write("%PDF-1.4\n", 0, "latin1");
    const r = await inspectPdf(big);
    expect(r.hygiene).toEqual({ status: "FAIL", violations: [{ code: "TOO_LARGE", layer: "bytes" }], pageCount: null });
  });

  it("too many pages is refused", async () => {
    const pages = Array.from({ length: 3 }, (_, i) => page([[[50, `Page ${i + 1}`]]]));
    const r = await inspectPdf(buildPdf(pages), { ...DEFAULT_PDF_LIMITS, maxPages: 2 });
    expect(codes(r)).toEqual(["TOO_MANY_PAGES"]);
    expect(r.hygiene.pageCount).toBe(3);
    expect(r.lines).toBeNull();
  });

  it("a parse that exceeds the time budget is refused (deterministic clock: 1 s per step)", async () => {
    let t = 0;
    const clock = () => (t += 1000);
    const pages = Array.from({ length: 5 }, (_, i) => page([[[50, `Page ${i + 1}`]]]));
    const r = await inspectPdf(buildPdf(pages), { ...DEFAULT_PDF_LIMITS, parseTimeoutMs: 2500 }, clock);
    expect(codes(r)).toEqual(["PARSE_TIMEOUT"]);
    expect(r.lines).toBeNull();
  });

  it("the same file within budget passes", async () => {
    const pages = Array.from({ length: 5 }, (_, i) => page([[[50, `Page ${i + 1}`]]]));
    expect((await inspectPdf(buildPdf(pages))).hygiene.status).toBe("PASS");
  });

  it("empty input, non-PDF input and a corrupt PDF are refused", async () => {
    expect(codes(await inspectPdf(new Uint8Array(0)))).toEqual(["EMPTY"]);
    expect(codes(await inspectPdf(Buffer.from("<html>not a pdf</html>")))).toEqual(["NOT_A_PDF"]);
    expect(codes(await inspectPdf(Buffer.from("%PDF-1.4\ngarbage with no objects\n%%EOF")))).toEqual(expect.arrayContaining(["XREF_INVALID", "PARSE_ERROR"]));
  });
});

// ---- Financial-correctness review, blocker B2: names hidden in compressed object streams ----
const T = textOps([[50, 800, "Synthetic quotation Total 250.00"]]);
const layersFor = (r: Awaited<ReturnType<typeof inspectPdf>>, code: HygieneCode) => r.hygiene.violations.filter((v) => v.code === code).map((v) => v.layer);

describe("B2: PDF-1.5 object-stream + xref-stream fixtures (reviewer reproduction)", () => {
  it("control: a clean compressed PDF passes and reads", async () => {
    const r = await inspectPdf(buildPdf15({ content: T }));
    expect(r.hygiene).toEqual({ status: "PASS", violations: [], pageCount: 1 });
    expect(r.lines).toEqual(["Synthetic quotation Total 250.00"]);
  });

  it.each<[string, Pdf15Options, HygieneCode]>([
    ["visible annotation (/F 4)", { content: T, annot: "<< /Type /Annot /Subtype /FreeText /Rect [40 790 300 812] /F 4 /Contents (Total 125.00) /DA (/Helv 10 Tf 0 g) >>" }, "ANNOTATIONS"],
    ["no-view print-only annotation (/F 36)", { content: T, annot: "<< /Type /Annot /Subtype /FreeText /Rect [40 790 300 812] /F 36 /Contents (Total 125.00) /DA (/Helv 10 Tf 0 g) >>" }, "ANNOTATIONS"],
    ["hidden annotation (/F 2)", { content: T, annot: "<< /Type /Annot /Subtype /FreeText /Rect [40 790 300 812] /F 2 /Contents (x) >>" }, "ANNOTATIONS"],
    ["page-level /AA JavaScript", { content: T, pageExtra: " /AA << /O << /S /JavaScript /JS (app.alert\\(1\\)) >> >>" }, "JAVASCRIPT"],
    ["page-level /AA (any action)", { content: T, pageExtra: " /AA << /O << /S /JavaScript /JS (app.alert\\(1\\)) >> >>" }, "ACTIVE_CONTENT"],
    ["/OpenAction /Launch", { content: T, catalogExtra: " /OpenAction << /S /Launch /F (calc.exe) >>" }, "ACTIVE_CONTENT"],
    ["/OpenAction /URI", { content: T, catalogExtra: " /OpenAction << /S /URI /URI (https://evil.invalid/) >>" }, "ACTIVE_CONTENT"],
    ["/OpenAction /Named", { content: T, catalogExtra: " /OpenAction << /S /Named /N /Print >>" }, "ACTIVE_CONTENT"],
    ["/OpenAction /SubmitForm", { content: T, catalogExtra: " /OpenAction << /S /SubmitForm /F (https://evil.invalid/) >>" }, "ACTIVE_CONTENT"],
    ["/OpenAction /ImportData", { content: T, catalogExtra: " /OpenAction << /S /ImportData /F (x.fdf) >>" }, "ACTIVE_CONTENT"],
    ["/OpenAction /GoToR", { content: T, catalogExtra: " /OpenAction << /S /GoToR /F (other.pdf) /D [0 /Fit] >>" }, "ACTIVE_CONTENT"],
    ["optional content inside a compressed content stream", { content: `/OC /oc1 BDC ${T} EMC` }, "OPTIONAL_CONTENT"],
  ])("%s -> FAIL %s, seen beneath the raw byte layer", async (_, opts, code) => {
    const r = await inspectPdf(buildPdf15(opts));
    expect(r.hygiene.status).toBe("FAIL");
    expect(layersFor(r, code).length).toBeGreaterThan(0);
    expect(layersFor(r, code)).not.toEqual(["bytes"]);
    expect(r.lines).toBeNull();
  });

  it("the no-view annotation is caught by pdf.js itself (intent \"any\"), not only by the stream scan", async () => {
    const r = await inspectPdf(buildPdf15({ content: T, annot: "<< /Type /Annot /Subtype /FreeText /Rect [40 790 300 812] /F 36 /Contents (Total 125.00) >>" }));
    expect(r.hygiene.violations).toContainEqual(expect.objectContaining({ code: "ANNOTATIONS", layer: "structure" }));
  });

  it("page-level JavaScript is caught by pdf.js itself (page.getJSActions)", async () => {
    const r = await inspectPdf(buildPdf15({ content: T, pageExtra: " /AA << /O << /S /JavaScript /JS (app.alert\\(1\\)) >> >>" }));
    expect(r.hygiene.violations).toContainEqual(expect.objectContaining({ code: "JAVASCRIPT", layer: "structure" }));
  });

  it("an /OpenAction destination array (no action) is not flagged", () => {
    expect(noXref(scanPdfBytes(Buffer.from("%PDF-1.4\n<< /Type /Catalog /OpenAction [3 0 R /Fit] >>\n%%EOF")))).toEqual([]);
  });

  it("a stream with a filter that cannot be scanned is refused", () => {
    const pdf = Buffer.from("%PDF-1.5\n4 0 obj\n<< /Length 4 /Filter /LZWDecode >>\nstream\n2F4A\nendstream\nendobj\n%%EOF", "latin1");
    expect(scanPdfBytes(pdf)).toContainEqual(expect.objectContaining({ code: "UNSCANNABLE_STREAM", layer: "streams" }));
  });

  it("a decompression bomb is refused before parsing (ratio cap)", async () => {
    const bomb = deflateSync(Buffer.alloc(4 * 1024 * 1024));
    const pdf = Buffer.concat([
      Buffer.from(`%PDF-1.5\n4 0 obj\n<< /Length ${bomb.length} /Filter /FlateDecode >>\nstream\n`, "latin1"),
      bomb,
      Buffer.from("\nendstream\nendobj\n%%EOF", "latin1"),
    ]);
    const r = await inspectPdf(pdf);
    expect(codes(r)).toContain("DECOMPRESSION_LIMIT");
    expect(r.hygiene.pageCount).toBeNull();
  });

  it("the total inflated budget is enforced across streams", () => {
    const data = deflateSync(Buffer.alloc(3000, 0x41));
    const obj = (n: number) => `${n} 0 obj\n<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`;
    const pdf = Buffer.concat([Buffer.from("%PDF-1.5\n" + obj(4), "latin1"), data, Buffer.from("\nendstream\nendobj\n" + obj(5), "latin1"), data, Buffer.from("\nendstream\nendobj\n%%EOF", "latin1")]);
    expect(scanPdfBytes(pdf, { maxInflatedBytes: 5000 })).toContainEqual(expect.objectContaining({ code: "DECOMPRESSION_LIMIT", layer: "streams" }));
    expect(noXref(scanPdfBytes(pdf, { maxInflatedBytes: 7000 }))).toEqual([]);
  });
});

// ---- Financial-correctness review, blocker B3: hidden text (option B) ----
describe("B3: hidden text is rejected", () => {
  const run = (before: string, x = 50, y = 800, extra: Partial<Pdf15Options> = {}) => inspectPdf(buildPdf15({ content: textOps([[x, y, "Total 125.00"]], before), ...extra }));

  it.each<[string, string]>([
    ["rendering mode 3 (invisible)", "BT 3 Tr ET"],
    ["rendering mode 1 (stroke only)", "BT 1 Tr ET"],
    ["rendering mode 7 (clip)", "BT 7 Tr ET"],
    ["white fill (rg)", "1 1 1 rg"],
    ["near-white fill (gray)", "0.95 g"],
    ["white fill (CMYK)", "0 0 0 0 k"],
    ["horizontal scaling 5%", "BT 5 Tz ET"],
  ])("%s -> HIDDEN_TEXT", async (_, before) => {
    const r = await run(before);
    expect(r.hygiene.violations).toContainEqual(expect.objectContaining({ code: "HIDDEN_TEXT", layer: "structure" }));
    expect(r.lines).toBeNull();
  });

  it("text outside the media box -> HIDDEN_TEXT", async () => {
    expect(codes(await run("", 700, 800))).toContain("HIDDEN_TEXT");
    expect(codes(await run("", 50, 900))).toContain("HIDDEN_TEXT");
  });

  it("text inside the media box but outside the crop box -> HIDDEN_TEXT", async () => {
    expect(codes(await run("", 50, 800, { cropBox: "[0 0 300 300]" }))).toContain("HIDDEN_TEXT");
  });

  it("a 0.5 pt font -> HIDDEN_TEXT", async () => {
    const r = await inspectPdf(buildPdf15({ content: "BT /F1 0.5 Tf 50 800 Td (Total 125.00) Tj ET" }));
    expect(codes(r)).toContain("HIDDEN_TEXT");
  });

  it.each<[string, string]>([
    ["black", "0 0 0 rg"],
    ["dark grey", "0.3 g"],
    ["white fill restored by Q before the text", "q 1 1 1 rg Q"],
    ["fill mode set explicitly", "BT 0 Tr ET"],
  ])("controls pass: %s", async (_, before) => {
    const r = await run(before);
    expect(r.hygiene).toMatchObject({ status: "PASS" });
  });

  it("operator-level rules: alpha, pattern fill and form XObject state", async () => {
    const ops = await pdfOpCodes();
    const glyph = [[{ unicode: "1", width: 556 }]];
    const pre0: Array<[number, unknown[]]> = [[ops.beginText, []], [ops.setFont, ["f", 10]], [ops.moveText, [50, 700]]];
    const show = (pre: Array<[number, unknown[]]>) => {
      const all = [...pre, ...pre0];
      return analyseOperators([...all.map((p) => p[0]), ops.showText], [...all.map((p) => p[1]), glyph], ops).length > 0;
    };
    expect(show([])).toBe(false);
    expect(show([[ops.setGState, [[["ca", 0]]]]])).toBe(true);
    expect(show([[ops.setGState, [[["ca", 0.4]]]]])).toBe(true);
    expect(show([[ops.setGState, [[["ca", 0.8]]]]])).toBe(false);
    expect(show([[ops.setFillColorN, ["pattern"]]])).toBe(true);
    expect(show([[ops.paintFormXObjectBegin, [null, null]], [ops.setFillRGBColor, ["#ffffff"]], [ops.paintFormXObjectEnd, []]])).toBe(false);
    // whitespace-only glyphs in white are not hidden content
    expect(analyseOperators([ops.setFont, ops.setFillRGBColor, ops.showText], [["f", 10], ["#ffffff"], [[{ unicode: " ", width: 278 }]]], ops)).toEqual([]);
  });

  it("runOutsideOrTiny ignores blank runs and tolerates 1 pt on the edge", () => {
    expect(runOutsideOrTiny({ str: " ", x: 900, y: 900, width: 1, size: 10 }, [0, 0, 595, 842])).toBe(false);
    expect(runOutsideOrTiny({ str: "x", x: 594.5, y: 842.5, width: 1, size: 10 }, [0, 0, 595, 842])).toBe(false);
  });
});

describe("B3: ToUnicode digit re-mapping (simple fonts)", () => {
  it("a font whose ToUnicode maps the glyph code for 1 to the digit 2 -> GLYPH_REMAP", async () => {
    const r = await inspectPdf(buildPdf15({ content: T, toUnicode: toUnicodeCMap([[0x31, 0x32]]) }));
    expect(r.hygiene.violations).toContainEqual(expect.objectContaining({ code: "GLYPH_REMAP", layer: "streams" }));
  });
  it("a letter code mapped to a digit -> GLYPH_REMAP", () => {
    expect(toUnicodeRemapsDigits(toUnicodeCMap([[0x41, 0x35]]))).toBe(true);
  });
  it("bfrange shifting digits -> GLYPH_REMAP", () => {
    expect(toUnicodeRemapsDigits("beginbfrange\n<30> <39> <0031>\nendbfrange")).toBe(true);
    expect(toUnicodeRemapsDigits("beginbfrange\n<30> <31> [<0031> <0030>]\nendbfrange")).toBe(true);
  });
  it("identity digit mappings pass", async () => {
    expect(toUnicodeRemapsDigits("beginbfrange\n<20> <7E> <0020>\nendbfrange")).toBe(false);
    const r = await inspectPdf(buildPdf15({ content: T, toUnicode: toUnicodeCMap([[0x31, 0x31], [0x41, 0x41]]) }));
    expect(r.hygiene.status).toBe("PASS");
  });
  it("two-byte (CID) mappings are not judged here (documented residual risk)", () => {
    expect(toUnicodeRemapsDigits("beginbfchar\n<0013> <0032>\nendbfchar")).toBe(false);
  });
});
