import { describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import { inspectPdf, scanPdfBytes, toUnicodeRemapsDigits, type HygieneCode } from "../pdf-hygiene";
import { collectObjects, structuralFindings, unpredict, PdfReader, type PdfDict } from "../pdf-objects";
import type { HiddenReason } from "../pdf-render";
import { buildReviewPdf, pngUp, zlibWithEndstreamInside, type ReviewPdfOptions } from "./fixtures/pdf-builder";

// Second financial-correctness review (scratchpad hyg2/hyg3/hyg4/cmap/cmap2.mts). Every case must FAIL.
const codes = (r: Awaited<ReturnType<typeof inspectPdf>>) => [...new Set(r.hygiene.violations.map((v) => v.code))];
const LAUNCH = " /AA << /O << /S /Launch /F (calc.exe) >> >>";
const NOVIEW = "<< /Type /Annot /Subtype /FreeText /Rect [40 790 300 812] /F 36 /Contents (Total 125.00) /DA (/Helv 10 Tf 0 g) >>";
const IND: ReviewPdfOptions = { stmFilter: "/Filter 9 0 R", extraObjs: { 9: "/FlateDecode" } };

describe("review 2, B2: stream-scan bypasses (hyg2)", () => {
  it("control: a clean file passes", async () => {
    expect((await inspectPdf(buildReviewPdf())).hygiene.status).toBe("PASS");
  });

  it.each<[string, ReviewPdfOptions, HygieneCode]>([
    ["no-view annotation", { annot: NOVIEW }, "ANNOTATIONS"],
    ["page /AA Launch (non-JS)", { pageExtra: LAUNCH }, "ACTIVE_CONTENT"],
    ["/OpenAction Launch", { catalogExtra: " /OpenAction << /S /Launch /F (calc.exe) >>" }, "ACTIVE_CONTENT"],
    ["abbreviated /F /FlateDecode on the object stream", { pageExtra: LAUNCH, stmFilter: "/F /FlateDecode" }, "ACTIVE_CONTENT"],
    ["PNG Up predictor on the object stream", { pageExtra: LAUNCH, stmDictExtra: " /DecodeParms << /Predictor 12 /Columns 7 >>", encodeStm: (b) => deflateSync(pngUp(b, 7)) }, "ACTIVE_CONTENT"],
    ["ASCIIHex + Flate chain", { pageExtra: LAUNCH, stmFilter: "/Filter [/ASCIIHexDecode /FlateDecode]", encodeStm: (b) => Buffer.from(deflateSync(b).toString("hex") + ">", "latin1") }, "ACTIVE_CONTENT"],
    ["stream dictionary padded past any fixed window", { pageExtra: LAUNCH, stmDictExtra: " /Pad [" + "0 ".repeat(2500) + "]" }, "ACTIVE_CONTENT"],
  ])("%s -> FAIL %s found by the structural object walk", async (_, o, code) => {
    const r = await inspectPdf(buildReviewPdf(o));
    expect(r.hygiene.status).toBe("FAIL");
    expect(r.hygiene.violations).toContainEqual(expect.objectContaining({ code, layer: "objects" }));
  });

  it.each<[string, ReviewPdfOptions]>([
    ["indirect /Filter (9 0 R)", { pageExtra: LAUNCH, ...IND }],
    ["indirect /Filter hiding a no-view annotation", { annot: NOVIEW, ...IND }],
    ["LZW claimed", { pageExtra: LAUNCH, stmFilter: "/Filter /LZWDecode" }],
    ["'endstream' bytes inside the compressed data", { pageExtra: LAUNCH, encodeStm: zlibWithEndstreamInside }],
  ])("%s -> UNSCANNABLE_STREAM (FAIL)", async (_, o) => {
    const r = await inspectPdf(buildReviewPdf(o));
    expect(r.hygiene.status).toBe("FAIL");
    expect(codes(r)).toContain("UNSCANNABLE_STREAM");
  });
});

describe("review 2, B2: indirect-filter cases (hyg4)", () => {
  it.each<[string, ReviewPdfOptions]>([
    ["OpenAction Launch", { ...IND, catalogExtra: " /OpenAction << /S /Launch /F (calc.exe) >>" }],
    ["OpenAction URI", { ...IND, catalogExtra: " /OpenAction << /S /URI /URI (https://evil.invalid/) >>" }],
    ["OpenAction Named", { ...IND, catalogExtra: " /OpenAction << /S /Named /N /Print >>" }],
    ["catalog /AA JavaScript", { ...IND, catalogExtra: " /AA << /WC << /S /JavaScript /JS (app.alert\\(1\\)) >> >>" }],
    ["page /AA JavaScript", { ...IND, pageExtra: " /AA << /O << /S /JavaScript /JS (app.alert\\(1\\)) >> >>" }],
    ["page /AA URI", { ...IND, pageExtra: " /AA << /O << /S /URI /URI (https://evil.invalid/) >> >>" }],
    ["optional content", { ...IND, catalogExtra: " /OCProperties << /OCGs [] /D << >> >>" }],
    ["embedded files", { ...IND, catalogExtra: " /Names << /EmbeddedFiles << /Names [] >> >>" }],
    ["indirect filter alone", { ...IND }],
    ["predictor claimed but data not predicted", { stmDictExtra: " /DecodeParms << /Predictor 12 /Columns 7 >>", catalogExtra: " /OpenAction << /S /Launch /F (calc.exe) >>" }],
  ])("%s -> FAIL", async (_, o) => {
    expect((await inspectPdf(buildReviewPdf(o))).hygiene.status).toBe("FAIL");
  });

  it("without the indirect filter, each structure is named by the object walk", () => {
    const f = (o: ReviewPdfOptions) => scanPdfBytes(buildReviewPdf(o)).filter((v) => v.layer === "objects").map((v) => v.code);
    expect(f({ catalogExtra: " /OpenAction << /S /URI /URI (https://evil.invalid/) >>" })).toContain("ACTIVE_CONTENT");
    expect(f({ catalogExtra: " /OpenAction << /S /Named /N /Print >>" })).toContain("ACTIVE_CONTENT");
    expect(f({ catalogExtra: " /AA << /WC << /S /JavaScript /JS (x) >> >>" })).toEqual(expect.arrayContaining(["ACTIVE_CONTENT", "JAVASCRIPT"]));
    expect(f({ catalogExtra: " /OCProperties << /OCGs [] /D << >> >>" })).toContain("OPTIONAL_CONTENT");
    expect(f({ catalogExtra: " /Names << /EmbeddedFiles << /Names [] >> >>" })).toContain("EMBEDDED_FILES");
    expect(f({ catalogExtra: " /OpenAction [5 0 R /Fit]" })).toEqual([]);
  });
});

describe("structural reader units", () => {
  it("names inside strings are not structure; #-escaped names are", () => {
    const v = new PdfReader("<< /Title (/JavaScript /AA) /J#53 (x) >>").value();
    expect([...structuralFindings([v])]).toEqual(["JAVASCRIPT"]);
  });
  it("PNG predictor round-trip", () => {
    const src = Buffer.from("0123456789abcdefghij", "latin1");
    const parms = new PdfReader("<< /Predictor 12 /Columns 5 >>").value() as PdfDict;
    expect(unpredict(pngUp(src, 5), parms).toString("latin1")).toBe("0123456789abcdefghij");
  });
  it("an indirect /DecodeParms is unscannable", () => {
    expect(() => collectObjects("1 0 obj\n<< /Length 1 /Filter /FlateDecode /DecodeParms 2 0 R >>\nstream\nx\nendstream\nendobj", { remaining: 1e6, ratio: 200 })).toThrow();
  });
});

describe("review 2: hidden text (hyg3)", () => {
  const V = "BT /F1 10 Tf 50 800 Td (Synthetic quotation for customer) Tj ET\n";
  it.each<[string, ReviewPdfOptions, HiddenReason | "extracted"]>([
    ["blend mode Lighten", { content: V + "q /GS1 gs BT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET Q", resources: " /ExtGState << /GS1 << /BM /Lighten >> >>" }, "blend_mode"],
    ["blend mode Screen", { content: V + "q /GS1 gs BT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET Q", resources: " /ExtGState << /GS1 << /BM /Screen >> >>" }, "blend_mode"],
    ["soft mask", { content: V + "q /GS1 gs BT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET Q", resources: " /ExtGState << /GS1 << /SMask << /S /Alpha /G 10 0 R >> >> >>", extraObjs: { 10: "<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Group << /S /Transparency >> /Length 0 >>\nstream\n\nendstream" } }, "soft_mask"],
    ["white DeviceGray cs/sc", { content: V + "q /DeviceGray cs 1 sc BT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET Q" }, "near_white_fill"],
    ["white g", { content: V + "q 1 g BT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET Q" }, "near_white_fill"],
    ["white CMYK k", { content: V + "q 0 0 0 0 k BT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET Q" }, "near_white_fill"],
    ["white Separation scn", { content: V + "q /CS1 cs 0 scn BT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET Q", resources: " /ColorSpace << /CS1 [/Separation /Black /DeviceCMYK 11 0 R] >>", extraObjs: { 11: "<< /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [0 0 0 1] /N 1 >>" } }, "near_white_fill"],
    ["Tm horizontal squash 0.001", { content: V + "BT /F1 10 Tf 0.001 0 0 1 50 780 Tm (Total 286.00) Tj ET" }, "squashed_text"],
    ["cm horizontal squash 0.001", { content: V + "q 0.001 0 0 1 50 780 cm BT /F1 10 Tf 0 0 Td (Total 286.00) Tj ET Q" }, "squashed_text"],
    ["Tm tiny 0.05", { content: V + "BT /F1 10 Tf 0.05 0 0 0.05 50 780 Tm (Total 286.00) Tj ET" }, "tiny_text"],
    ["zero-area clip", { content: V + "q 0 0 0 0 re W n BT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET Q" }, "outside_clip"],
    ["white box drawn over the text", { content: V + "BT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET 1 1 1 rg 45 775 200 20 re f" }, "occluded"],
    ["fill alpha 0 inherited by a form XObject", { content: V + "q /GS1 gs /Fm1 Do Q", resources: " /ExtGState << /GS1 << /ca 0 >> >> /XObject << /Fm1 12 0 R >>", extraObjs: { 12: "<< /Type /XObject /Subtype /Form /BBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Length 52 >>\nstream\nBT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET          \nendstream" } }, "low_alpha"],
    ["negative horizontal scaling (mirrored)", { content: V + "BT /F1 10 Tf -100 Tz 300 780 Td (Total 286.00) Tj ET" }, "mirrored_text"],
    ["text rise off the page", { content: V + "BT /F1 10 Tf 50 780 Td 5000 Ts (Total 286.00) Tj ET" }, "outside_page"],
    ["negative character spacing collapsing the run", { content: V + "BT /F1 10 Tf -6 Tc 50 780 Td (Total 286.00) Tj ET" }, "collapsed_advance"],
  ])("%s -> HIDDEN_TEXT (%s)", async (_, o, reason) => {
    const reasons = new Set<HiddenReason | "extracted">();
    const r = await inspectPdf(buildReviewPdf(o), undefined, undefined, reasons);
    expect(r.hygiene.violations).toContainEqual(expect.objectContaining({ code: "HIDDEN_TEXT", layer: "structure" }));
    expect([...reasons]).toContain(reason);
  });

  it.each<[string, string]>([
    ["plain text", V + "BT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET"],
    ["a page-sized clip", V + "q 0 0 595 842 re W n BT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET Q"],
    ["a shaded box drawn BEFORE the text", V + "0.9 0.9 0.9 rg 45 775 200 20 re f 0 g BT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET"],
    ["a thin rule under the text", V + "BT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET 0 g 50 778 120 0.5 re f"],
    ["a 2x scaled CTM", "q 2 0 0 2 0 0 cm BT /F1 10 Tf 25 390 Td (Total 286.00) Tj ET Q"],
  ])("controls pass: %s", async (_, content) => {
    const reasons = new Set<HiddenReason | "extracted">();
    const r = await inspectPdf(buildReviewPdf({ content }), undefined, undefined, reasons);
    expect([...reasons]).toEqual([]);
    expect(r.hygiene.status).toBe("PASS");
  });
});

describe("review 2: ToUnicode digit re-mapping (cmap, cmap2)", () => {
  const w = (b: string) => `/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n${b}\nendcmap`;
  it.each([
    ["1 to 2", "1 beginbfchar\n<31> <0032>\nendbfchar"],
    ["multi-character destination", "1 beginbfchar\n<31> <00320038>\nendbfchar"],
    ["whitespace inside the destination hex", "1 beginbfchar\n<31> <00 32>\nendbfchar"],
    ["whitespace inside the source hex", "1 beginbfchar\n<3 1> <0032>\nendbfchar"],
    ["bfrange array with a multi-character destination", "1 beginbfrange\n<31> <31> [<00320038>]\nendbfrange"],
    ["bfrange with whitespace in the source", "1 beginbfrange\n<3 1> <31> <0032>\nendbfrange"],
    ["fullwidth digit", "1 beginbfchar\n<31> <FF12>\nendbfchar"],
    ["Arabic-Indic digit", "1 beginbfchar\n<31> <0662>\nendbfchar"],
    ["letter code to a digit inside a longer destination", "1 beginbfchar\n<41> <00410035>\nendbfchar"],
  ])("%s -> remap detected", (_, body) => {
    expect(toUnicodeRemapsDigits(w(body))).toBe(true);
  });
  it("identity and non-digit mappings pass", () => {
    expect(toUnicodeRemapsDigits(w("2 beginbfchar\n<31> <0031>\n<41> <0041>\nendbfchar"))).toBe(false);
    expect(toUnicodeRemapsDigits(w("1 beginbfchar\n<66> <00660069>\nendbfchar"))).toBe(false);
  });

  const withF2 = (bf: string) => {
    const cm = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def 1 begincodespacerange <00> <FF> endcodespacerange\n${bf}\nendcmap CMapName currentdict /CMap defineresource pop end end`;
    return buildReviewPdf({
      content: "BT /F1 10 Tf 50 800 Td (Synthetic quotation for customer) Tj ET\nBT /F2 10 Tf 50 780 Td (Total 16.00) Tj ET",
      resources: " /Font << /F1 3 0 R /F2 14 0 R >>",
      extraObjs: { 13: `<< /Length ${cm.length} >>\nstream\n${cm}\nendstream`, 14: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 13 0 R >>" },
    });
  };
  it.each([
    ["1 to 2", "1 beginbfchar\n<31> <0032>\nendbfchar"],
    ["multi-character", "1 beginbfchar\n<31> <00320038>\nendbfchar"],
    ["whitespace in hex", "1 beginbfchar\n<31> <00 32>\nendbfchar"],
  ])("in a real file (%s) -> GLYPH_REMAP", async (_, bf) => {
    expect(codes(await inspectPdf(withF2(bf)))).toContain("GLYPH_REMAP");
  });
});

// Real-PDF finding: an Aspose-generated Cin7 template draws white letterhead text on a dark band.
describe("near-white text is accepted only on an opaque dark band beneath it", () => {
  const V = "BT /F1 10 Tf 50 800 Td (Synthetic quotation for customer) Tj ET\n";
  const band = (rgb: string, extra = "") => `${rgb} rg 40 770 300 30 re f ${extra}1 1 1 rg BT /F1 10 Tf 50 780 Td (Fictitious Letterhead Ltd) Tj ET 0 g\n`;
  const run = async (content: string) => {
    const reasons = new Set<HiddenReason | "extracted">();
    const r = await inspectPdf(buildReviewPdf({ content: V + content }), undefined, undefined, reasons);
    return { status: r.hygiene.status, reasons: [...reasons] };
  };
  it("white text on a dark blue band (as in the real template) passes", async () => {
    expect(await run(band("0.196 0.302 0.467"))).toEqual({ status: "PASS", reasons: [] });
  });
  it.each<[string, string]>([
    ["on a light band", band("0.87 0.87 0.87")],
    ["partly outside the band", "0.196 0.302 0.467 rg 40 770 60 30 re f 1 1 1 rg BT /F1 10 Tf 50 780 Td (Fictitious Letterhead Ltd) Tj ET 0 g\n"],
    ["with a white box drawn between the band and the text", band("0.196 0.302 0.467", "1 1 1 rg 40 770 300 30 re f ")],
    ["with no band at all", "1 1 1 rg BT /F1 10 Tf 50 780 Td (Total 125.00) Tj ET 0 g\n"],
    ["on a semi-transparent band", "/GS1 gs " + band("0.196 0.302 0.467")],
  ])("white text %s -> HIDDEN_TEXT near_white_fill", async (_, content) => {
    const r = await inspectPdf(buildReviewPdf({ content: V + content, resources: " /ExtGState << /GS1 << /ca 0.5 >> >>" }), undefined, undefined, new Set());
    expect(r.hygiene.violations).toContainEqual(expect.objectContaining({ code: "HIDDEN_TEXT", detail: expect.stringContaining("near_white_fill") }));
  });
});

// Fourth review (scratchpad band.mts): the dark-band exception must only accept bands that render.
describe("review 4, B3-R: white text on a dark band", () => {
  const V = "BT /F1 10 Tf 50 800 Td (Synthetic quotation for customer) Tj ET\n";
  const DIGITS = "1 1 1 rg BT /F1 10 Tf 50 780 Td (Total 286.00) Tj ET\n";
  const WORDS = "1 1 1 rg BT /F1 10 Tf 50 780 Td (Fictitious Letterhead) Tj ET\n";
  const SMASK = { 10: "<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Group << /S /Transparency >> /Length 0 >>\nstream\n\nendstream" };
  const BANDS: Array<[string, string, string?, Record<number, string>?]> = [
    ["control band", "0 0 0 rg 40 770 300 30 re f\n"],
    ["no band", ""],
    ["band clipped away", "q 0 0 1 1 re W n 0 0 0 rg 40 770 300 30 re f Q\n"],
    ["band partly clipped (20 pt clip)", "q 40 770 20 30 re W n 0 0 0 rg 40 770 300 30 re f Q\n"],
    ["band under blend mode Screen", "q /GS1 gs 0 0 0 rg 40 770 300 30 re f Q\n", " /ExtGState << /GS1 << /BM /Screen >> >>"],
    ["band under blend mode Lighten", "q /GS1 gs 0 0 0 rg 40 770 300 30 re f Q\n", " /ExtGState << /GS1 << /BM /Lighten >> >>"],
    ["band under a soft mask", "q /GS1 gs 0 0 0 rg 40 770 300 30 re f Q\n", " /ExtGState << /GS1 << /SMask << /S /Alpha /G 10 0 R >> >> >>", SMASK],
    ["zero-area m l f path", "0 0 0 rg 40 770 m 340 800 l f\n"],
    ["stroke-only dark rectangle", "0 0 0 RG 40 770 300 30 re S\n"],
    ["even-odd hole under the text", "0 0 0 rg 40 770 300 30 re 45 775 200 20 re f*\n"],
    ["non-zero reversed-winding hole", "0 0 0 rg 40 770 300 30 re 45 795 m 245 795 l 245 775 l 45 775 l h f\n"],
    ["light grey band", "0.9 0.9 0.9 rg 40 770 300 30 re f\n"],
  ];
  const run = async (band: string, text: string, resources?: string, extraObjs?: Record<number, string>) =>
    (await inspectPdf(buildReviewPdf({ content: V + band + text, resources, extraObjs }))).hygiene.status;

  it.each(BANDS)("text WITH digits is never exempt: %s -> FAIL", async (_, band, resources, extra) => {
    expect(await run(band, DIGITS, resources, extra)).toBe("FAIL");
  });

  it("digit-free text on the control band passes", async () => {
    expect(await run(BANDS[0][1], WORDS)).toBe("PASS");
  });

  it("Aspose-like band: ONE rectangle subpath painted with f* (even-odd) passes for digit-free text", async () => {
    expect(await run("0.196 0.302 0.467 rg 40 770 m 340 770 l 340 800 l 40 800 l h f*\n", WORDS)).toBe("PASS");
  });

  it.each(BANDS.slice(1))("digit-free text on a band that does not certainly render: %s -> FAIL", async (_, band, resources, extra) => {
    expect(await run(band, WORDS, resources, extra)).toBe("FAIL");
  });

  it("a light box painted over the band after the text is still caught", async () => {
    const r = await inspectPdf(buildReviewPdf({ content: V + "0 0 0 rg 40 770 300 30 re f\n" + WORDS + "1 1 1 rg 45 775 120 20 re f\n" }));
    expect(r.hygiene.status).toBe("FAIL");
  });
});
