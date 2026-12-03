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

// Fourth review (scratchpad lzw.mts): LZW CPU denial of service.
function pack(codes: number[], width = 9): Buffer {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const c of codes) {
    acc = (acc << width) | c;
    bits += width;
    while (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 255);
      bits -= 8;
      acc &= (1 << bits) - 1;
    }
  }
  if (bits > 0) out.push((acc << (8 - bits)) & 255);
  return Buffer.from(out);
}
const timed = <T>(f: () => T): [T | Error, number] => {
  const t = Date.now();
  try {
    return [f(), Date.now() - t];
  } catch (e) {
    return [e as Error, Date.now() - t];
  }
};

describe("review 4, SF1: LZW clear-code floods and growth bombs are refused fast", () => {
  it.each([10_000, 100_000, 1_000_000])("a stream of %i clear codes is refused in well under a second", (n) => {
    const [r, ms] = timed(() => lzwDecode(pack(new Array(n).fill(256)), 1, 1e9));
    expect(r).toBeInstanceOf(UnscannableStream);
    expect(ms).toBeLessThan(500);
  });
  it("the reviewer's 12-bit growth sequence is refused quickly (it is not valid 9-bit-start LZW)", () => {
    const codes = [97];
    for (let c = 258; c < 4095; c++) codes.push(c);
    const [r, ms] = timed(() => lzwDecode(pack(codes, 12), 1, 1e9));
    expect(ms).toBeLessThan(1000);
    expect(r).toBeInstanceOf(UnscannableStream);
  });
  it("a valid maximal KwKwK growth stream (1 MB) decodes in linear time and respects the cap", () => {
    // 1 MB keeps the (slow, test-only) encoder well inside the test timeout under full-suite load.
    const big = Buffer.alloc(1_000_000, 0x61);
    const enc = lzwEncode(big);
    const [r, ms] = timed(() => lzwDecode(enc, 1, 1e9));
    expect(ms).toBeLessThan(2000);
    expect((r as Buffer).length).toBe(big.length);
    expect(timed(() => lzwDecode(enc, 1, 1000))[0]).toBeInstanceOf(DecompressionLimit);
  }, 30_000);
  it("a 9 MB clear-code flood inside a PDF fails the byte/object layers within the time budget", async () => {
    const { scanPdfBytes, inspectPdf, DEFAULT_PDF_LIMITS } = await import("../pdf-hygiene");
    const data = pack(new Array(8_000_000).fill(256));
    const pdf = Buffer.concat([Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${data.length} /Filter /LZWDecode >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream\nendobj\nxref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer << /Size 2 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n", "latin1")]);
    const [v, ms] = timed(() => scanPdfBytes(pdf));
    expect(ms).toBeLessThan(DEFAULT_PDF_LIMITS.parseTimeoutMs);
    expect((v as Array<{ code: string }>).map((x) => x.code)).toContain("UNSCANNABLE_STREAM");
    const t = Date.now();
    const r = await inspectPdf(pdf);
    expect(Date.now() - t).toBeLessThan(DEFAULT_PDF_LIMITS.parseTimeoutMs);
    expect(r.hygiene.status).toBe("FAIL");
  }, 30_000);
  it("the deadline starts before the byte layers: an injected clock fails the decode as PARSE_TIMEOUT", async () => {
    const { inspectPdf, DEFAULT_PDF_LIMITS } = await import("../pdf-hygiene");
    const { buildReviewPdf, lzwEncode } = await import("./fixtures/pdf-builder");
    let t = 0;
    const r = await inspectPdf(buildReviewPdf({ stmFilter: "/Filter /LZWDecode", encodeStm: (b) => lzwEncode(b) }), { ...DEFAULT_PDF_LIMITS, parseTimeoutMs: 1 }, () => (t += 1000));
    expect(r.hygiene.violations).toContainEqual(expect.objectContaining({ code: "PARSE_TIMEOUT" }));
  });
});
