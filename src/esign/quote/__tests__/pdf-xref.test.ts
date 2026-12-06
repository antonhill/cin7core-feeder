import { describe, expect, it } from "vitest";
import { inspectPdf, scanPdfBytes } from "../pdf-hygiene";
import { buildPdf, buildReviewPdf, buildXrefAttackPdf, page, type XrefAttackMode } from "./fixtures/pdf-builder";

// Third review (hyg5.mts): pdf.js follows xref offsets; the reader must too.
const ATTACKS: Array<[string, string, string]> = [
  ["/OpenAction Launch", " /OpenAction << /S /Launch /F (calc.exe) >>", ""],
  ["page /AA URI", "", " /AA << /O << /S /URI /URI (https://evil.invalid/) >> >>"],
  ["page /AA JavaScript", "", " /AA << /O << /S /JavaScript /JS (app.alert\\(1\\)) >> >>"],
];

describe("review 3, B2-R: objects reachable only through the xref", () => {
  for (const mode of ["plain", "nested", "comment", "nul"] as XrefAttackMode[]) {
    it.each(ATTACKS)(`${mode}: %s -> FAIL ACTIVE_CONTENT (objects layer)`, async (_, cat, pg) => {
      const r = await inspectPdf(buildXrefAttackPdf(mode, cat, pg));
      expect(r.hygiene.violations).toContainEqual(expect.objectContaining({ code: "ACTIVE_CONTENT", layer: "objects" }));
    });
    it(`${mode}: clean control passes`, async () => {
      expect((await inspectPdf(buildXrefAttackPdf(mode))).hygiene.status).toBe("PASS");
    });
  }
});

describe("xref validation (fail closed where pdf.js would silently rebuild)", () => {
  const codes = (b: Buffer) => scanPdfBytes(b).map((v) => v.code);
  it("valid classic-table and xref-stream files pass", () => {
    expect(codes(buildPdf([page([[[50, "x"]]])]))).toEqual([]);
    expect(codes(buildReviewPdf())).toEqual([]);
  });
  it("missing startxref -> XREF_INVALID", () => {
    const b = buildPdf([page([[[50, "x"]]])]);
    expect(codes(Buffer.from(b.toString("latin1").replace("startxref", "startxrex"), "latin1"))).toContain("XREF_INVALID");
  });
  it("an xref offset that does not land on that object's header -> XREF_INVALID", () => {
    const s = buildPdf([page([[[50, "x"]]])]).toString("latin1");
    // Shift the 2nd in-use entry's offset by one byte.
    const m = /xref\n0 \d+\n0000000000 65535 f \n(\d{10}) 00000 n \n(\d{10})/.exec(s)!;
    const bad = s.replace(`${m[2]} 00000 n`, `${String(Number(m[2]) + 1).padStart(10, "0")} 00000 n`);
    expect(codes(Buffer.from(bad, "latin1"))).toContain("XREF_INVALID");
  });
  it("startxref pointing at a non-xref object -> XREF_INVALID", () => {
    const s = buildReviewPdf().toString("latin1");
    const bad = s.replace(/startxref\n\d+/, `startxref\n${s.indexOf("4 0 obj")}`);
    expect(codes(Buffer.from(bad, "latin1"))).toContain("XREF_INVALID");
  });
  it("a compressed entry with a wrong index in its object stream -> XREF_INVALID", () => {
    const b = buildReviewPdf();
    const s = b.toString("latin1");
    const xrefAt = s.lastIndexOf("/Type /XRef");
    const dataStart = s.indexOf("stream\n", xrefAt) + 7;
    const bytes = Buffer.from(b);
    // Entry for object 1 is row 1 (7 bytes per row): type 2, stream 7, index 0 -> index 3.
    bytes[dataStart + 7 + 6] = 3;
    expect(codes(bytes)).toContain("XREF_INVALID");
  });
});
