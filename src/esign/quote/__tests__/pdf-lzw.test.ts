import { describe, expect, it } from "vitest";
import { lzwDecode, DecompressionLimit, UnscannableStream } from "../pdf-objects";
import { inspectPdf } from "../pdf-hygiene";
import { buildReviewPdf, lzwEncode } from "./fixtures/pdf-builder";

// Real-PDF finding (Aspose.Words output): an LZWDecode stream made a correct Cin7 quote UNSCANNABLE.
const sample = Buffer.from(Array.from({ length: 6000 }, (_, i) => String.fromCharCode(32 + ((i * 7919) % 90))).join("") + "TOBEORNOTTOBEORTOBEORNOT".repeat(50), "latin1");

describe("LZWDecode", () => {
  it.each([1, 0])("round-trips across the 9 -> 12 bit code widths with EarlyChange %i", (early) => {
    expect(lzwDecode(lzwEncode(sample, early), early, 1e6).equals(sample)).toBe(true);
  });
  it("the classic KwKwK case decodes", () => {
    const s = Buffer.from("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "latin1");
    expect(lzwDecode(lzwEncode(s), 1, 1e6).equals(s)).toBe(true);
  });
  it("respects the output cap", () => {
    expect(() => lzwDecode(lzwEncode(sample), 1, 100)).toThrow(DecompressionLimit);
  });
  it("refuses a bad EarlyChange and corrupt codes", () => {
    expect(() => lzwDecode(lzwEncode(sample), 2, 1e6)).toThrow(UnscannableStream);
    expect(() => lzwDecode(Buffer.from([0x80, 0x7f, 0xff, 0xff]), 1, 1e6)).toThrow(UnscannableStream);
  });
});

describe("LZW streams in files", () => {
  it("JavaScript hidden in an LZW object stream is found by the object walk", async () => {
    const r = await inspectPdf(buildReviewPdf({ pageExtra: " /AA << /O << /S /JavaScript /JS (app.alert\\(1\\)) >> >>", stmFilter: "/Filter /LZWDecode", encodeStm: (b) => lzwEncode(b) }));
    expect(r.hygiene.violations).toContainEqual(expect.objectContaining({ code: "JAVASCRIPT", layer: "objects" }));
  });
  it("EarlyChange 0 in /DecodeParms is honoured (and the hidden action still found)", async () => {
    const r = await inspectPdf(buildReviewPdf({ pageExtra: " /AA << /O << /S /Launch /F (calc.exe) >> >>", stmFilter: "/Filter /LZWDecode", stmDictExtra: " /DecodeParms << /EarlyChange 0 >>", encodeStm: (b) => lzwEncode(b, 0) }));
    expect(r.hygiene.violations).toContainEqual(expect.objectContaining({ code: "ACTIVE_CONTENT", layer: "objects", detail: expect.stringContaining("/S /Launch") }));
  });
  it("a clean LZW object stream passes", async () => {
    const r = await inspectPdf(buildReviewPdf({ stmFilter: "/Filter /LZWDecode", encodeStm: (b) => lzwEncode(b) }));
    expect(r.hygiene.status).toBe("PASS");
  });
  it("Aspose-like structure: an LZW-compressed DeviceGray image XObject drawn before the text passes", async () => {
    const pixels = Buffer.alloc(16 * 16, 0x80);
    const enc = lzwEncode(pixels);
    const img = Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width 16 /Height 16 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /LZWDecode /Length ${enc.length} >>\nstream\n`, "latin1"), enc, Buffer.from("\nendstream", "latin1")]);
    const r = await inspectPdf(
      buildReviewPdf({
        content: "q 40 0 0 40 400 760 cm /Im1 Do Q\nBT /F1 10 Tf 50 800 Td (Synthetic quotation Total 286.00) Tj ET",
        resources: " /XObject << /Im1 15 0 R >>",
        extraObjs: { 15: img.toString("latin1") },
      }),
    );
    expect(r.hygiene).toMatchObject({ status: "PASS" });
  });
});
