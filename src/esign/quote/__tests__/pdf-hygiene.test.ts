import { describe, expect, it } from "vitest";
import { inspectPdf, scanPdfBytes, DEFAULT_PDF_LIMITS, type HygieneCode } from "../pdf-hygiene";
import { buildPdf, page, type PdfExtras } from "./fixtures/pdf-builder";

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
      expect(r.hygiene.violations).toContainEqual({ code, layer: "structure" });
    }
  });
});

describe("PDF hygiene: byte layer", () => {
  it("sees #-escaped names (/J#53 is /JS)", () => {
    expect(scanPdfBytes(Buffer.from("%PDF-1.4\n1 0 obj << /S /JavaScript /J#53 (x) >> endobj"))).toContainEqual({ code: "JAVASCRIPT", layer: "bytes" });
    expect(scanPdfBytes(Buffer.from("%PDF-1.4\n<< /Acro#46orm 1 0 R >>"))).toContainEqual({ code: "ACROFORM", layer: "bytes" });
  });
  it("ignores an explicitly empty /Annots array but not a non-empty one", () => {
    expect(scanPdfBytes(Buffer.from("%PDF-1.4\n<< /Annots [ ] >>\n%%EOF"))).toEqual([]);
    expect(scanPdfBytes(Buffer.from("%PDF-1.4\n<< /Annots [4 0 R] >>\n%%EOF"))).toContainEqual({ code: "ANNOTATIONS", layer: "bytes" });
  });
  it("does not confuse longer names with forbidden ones (/JSX is not /JS)", () => {
    expect(scanPdfBytes(Buffer.from("%PDF-1.4\n<< /JSX 1 /OCGroup 2 >>\n%%EOF"))).toEqual([]);
  });
  it("flags encryption", () => {
    expect(scanPdfBytes(Buffer.from("%PDF-1.4\ntrailer << /Encrypt 5 0 R >>\n%%EOF"))).toContainEqual({ code: "ENCRYPTED", layer: "bytes" });
  });
  it("flags a /Prev trailer key (an update or a linearized file) as more than one revision", () => {
    expect(scanPdfBytes(Buffer.from("%PDF-1.4\ntrailer << /Prev 100 >>\n%%EOF"))).toContainEqual({ code: "MULTIPLE_REVISIONS", layer: "bytes" });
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
    expect(codes(await inspectPdf(Buffer.from("%PDF-1.4\ngarbage with no objects\n%%EOF")))).toEqual(["PARSE_ERROR"]);
  });
});
