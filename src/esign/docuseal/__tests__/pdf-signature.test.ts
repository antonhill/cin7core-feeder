import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { checkPdfSignature } from "../pdf-signature";

/**
 * Fixture `synthetic-signed.pdf`: a one-page PDF with fictitious text, signed as
 * `/adbe.pkcs7.detached` with a throwaway self-signed RSA-2048 certificate
 * (subject "C=ZA, O=Fictitious Example Signing Fixture, CN=esign-test-fixture"; its private key
 * was discarded after signing). Made with `openssl smime -sign -binary -md sha256 -outform DER`
 * over the ByteRange-covered bytes. Contains no real document, signer or DocuSeal material.
 * Its catalog is object 1: `<< /Type /Catalog /Pages 2 0 R >>`.
 */
const FIXTURE = readFileSync(path.join(__dirname, "fixtures", "synthetic-signed.pdf"));

function byteRange(pdf: Buffer) {
  const m = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(pdf.toString("latin1"))!;
  return m.slice(1, 5).map(Number);
}

const lastStartxref = (pdf: Buffer) => [...pdf.toString("latin1").matchAll(/startxref\s+(\d+)/g)].pop()![1];

type UpdateOpts = {
  /** Extra xref subsection lines appended verbatim, e.g. a free entry. */
  extraXref?: string;
  /** Extra trailer entries. */
  extraTrailer?: string;
  /** Override where an object's xref entry points (object number -> absolute offset). */
  offsetOverride?: Record<number, number>;
  /** Override the /Prev value (default: the input's own last startxref). */
  prev?: string;
  /** Replace the whole trailer dictionary body. */
  trailerBody?: string;
  /** Raw bytes inserted between objects. */
  between?: string;
  /** Objects present in the body but left out of the xref. */
  omitFromXref?: number[];
};

/** Appends a well-formed incremental update (correct offsets, xref, startxref) unless told otherwise. */
function appendUpdate(pdf: Buffer, objs: [number, string][], opts: UpdateOpts = {}): Buffer {
  let s = "\n";
  const offsets = new Map<number, number>();
  objs.forEach(([n, body], idx) => {
    if (idx > 0 && opts.between) s += opts.between;
    offsets.set(n, pdf.length + s.length);
    s += `${n} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = pdf.length + s.length;
  s += "xref\n0 1\n0000000000 65535 f \n";
  for (const [n] of objs) {
    if (opts.omitFromXref?.includes(n)) continue;
    const off = opts.offsetOverride?.[n] ?? offsets.get(n)!;
    s += `${n} 1\n${String(off).padStart(10, "0")} 00000 n \n`;
  }
  s += opts.extraXref ?? "";
  const prev = opts.prev ?? lastStartxref(pdf);
  s += `trailer\n<< ${opts.trailerBody ?? `/Size 40 /Root 1 0 R /Prev ${prev} /ID [<00><00>]${opts.extraTrailer ?? ""}`} >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.concat([pdf, Buffer.from(s, "latin1")]);
}

const certStream = "<< /Length 4 >>\nstream\nABCD\nendstream";
const DSS: [number, string][] = [
  [1, "<< /Type /Catalog /Pages 2 0 R /DSS 10 0 R >>"],
  [10, "<< /Certs 11 0 R /CRLs 12 0 R /OCSPs 13 0 R /VRI 14 0 R >>"],
  [11, "[15 0 R]"],
  [12, "[]"],
  [13, "[]"],
  [14, "<< /0123456789ABCDEF0123456789ABCDEF01234567 16 0 R >>"],
  [15, certStream],
  [16, "<< /CRL 12 0 R >>"],
];

describe("checkPdfSignature", () => {
  it("verifies the synthetic fixture: byte range, message digest and the signature over signed attributes", () => {
    const r = checkPdfSignature(FIXTURE);
    expect(r).toMatchObject({ valid: true, reason: "ok", signatureCount: 1 });
    expect(r.signerSubject).toContain("Fictitious Example Signing Fixture");
  });

  it("fails after a 1-byte change in the signed bytes (before and after the signature)", () => {
    const [, b, c] = byteRange(FIXTURE);
    for (const pos of [20, b - 5, c + 5, FIXTURE.length - 10]) {
      const t = Buffer.from(FIXTURE);
      t[pos] ^= 0x01;
      expect(checkPdfSignature(t).valid).toBe(false);
    }
  });

  it("fails when the signature value itself is altered", () => {
    const [, b] = byteRange(FIXTURE);
    const t = Buffer.from(FIXTURE);
    // first hex digit of the CMS blob lives right after '<'; alter a digit deep inside the signature
    const pos = b + 1 + 2 * 600;
    t[pos] = t[pos] === 0x41 ? 0x42 : 0x41;
    expect(checkPdfSignature(t).valid).toBe(false);
  });

  it("accepts a DSS-only long-term-validation update appended after signing (DocuSeal does this)", () => {
    expect(checkPdfSignature(appendUpdate(FIXTURE, DSS))).toMatchObject({ valid: true, reason: "ok" });
  });

  it("accepts two successive DSS updates", () => {
    const once = appendUpdate(FIXTURE, DSS);
    expect(checkPdfSignature(appendUpdate(once, [[20, "[]"]])).valid).toBe(true);
  });

  it.each([
    ["new page content after signing", [[1, "<< /Type /Catalog /Pages 2 0 R /DSS 10 0 R >>"], [10, "<< /Certs 11 0 R >>"], [11, "[]"], [12, "<< /Type /Page /Contents 13 0 R >>"]]],
    ["catalog gaining something other than /DSS", [[1, "<< /Type /Catalog /Pages 2 0 R /OpenAction 10 0 R /DSS 11 0 R >>"], [10, "<< /S /JavaScript /JS (app.alert(1)) >>"], [11, "<< /Certs 12 0 R >>"], [12, "[]"]]],
    ["an existing object redefined (content stream replaced)", [[5, "<< /Length 4 >>\nstream\nBT E\nendstream"]]],
    ["an existing page redefined", [[3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>"]]],
    ["an annotation object", [[10, "<< /Type /Annot /Subtype /FreeText /Contents (changed) >>"]]],
    ["a stream with a filter other than FlateDecode", [[10, "<< /Length 4 /Filter /JavaScript >>\nstream\nABCD\nendstream"]]],
  ] as [string, [number, string][]][])("rejects a post-signature update with %s", (_n, objs) => {
    expect(checkPdfSignature(appendUpdate(FIXTURE, objs)).valid).toBe(false);
  });

  // Independent review B1 (a): an xref section that frees a signed object (blanks the page).
  it("B1a: rejects an update whose xref frees a signed object", () => {
    const tail = `\nxref\n0 1\n0000000000 65535 f \n5 1\n0000000000 00001 f \ntrailer\n<< /Size 7 /Root 1 0 R /Prev ${lastStartxref(FIXTURE)} >>\nstartxref\n${FIXTURE.length + 1}\n%%EOF\n`;
    expect(checkPdfSignature(Buffer.concat([FIXTURE, Buffer.from(tail, "latin1")]))).toMatchObject({ valid: false, reason: "post_signature_object_freed" });
    expect(checkPdfSignature(appendUpdate(FIXTURE, DSS, { extraXref: "5 1\n0000000000 00001 f \n" })).valid).toBe(false);
  });

  // B1 (b): a signed page smuggled inside a "DSS" stream, with xref pointing object 3 into it.
  it("B1b: rejects a page redefined inside a stream and an xref offset into a stream", () => {
    const inner = "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 21 0 R >> endobj";
    const objs: [number, string][] = [
      [20, `<< /Length ${inner.length} >>\nstream\n${inner}\nendstream`],
      [21, "<< /Length 4 >>\nstream\nABCD\nendstream"],
    ];
    const base = appendUpdate(FIXTURE, objs);
    const innerAt = base.toString("latin1").lastIndexOf("3 0 obj << /Type /Page");
    expect(checkPdfSignature(appendUpdate(FIXTURE, objs, { extraXref: `3 1\n${String(innerAt).padStart(10, "0")} 00000 n \n` }))).toMatchObject({ valid: false, reason: "post_signature_object_redefined" });
    // Same smuggle using a NEW object number: the offset does not land on a parsed header.
    expect(checkPdfSignature(appendUpdate(FIXTURE, objs, { extraXref: `30 1\n${String(innerAt).padStart(10, "0")} 00000 n \n` })).valid).toBe(false);
  });

  it("B1b: a stream is delimited by its /Length, not by the first endobj", () => {
    const fake = "x\nendstream\nendobj\n3 0 obj\n<< /Type /Page >>\nendobj\n";
    expect(checkPdfSignature(appendUpdate(FIXTURE, [[20, `<< /Length 2 >>\nstream\n${fake}\nendstream`]])).valid).toBe(false);
  });

  // B1 (c): extra trailer keys such as /XRefStm.
  it.each([" /XRefStm 9000", " /Encrypt 30 0 R", " /Root 3 0 R"])("B1c: rejects trailer extra %j", (extra) => {
    expect(checkPdfSignature(appendUpdate(FIXTURE, DSS, { extraTrailer: extra })).valid).toBe(false);
  });

  // Re-review item 1: /Prev must chain back to the signed revision.
  it.each([
    ["/Prev 0", "0"],
    ["/Prev pointing inside a signed object", "300"],
  ])("rejects %s", (_n, prev) => {
    expect(checkPdfSignature(appendUpdate(FIXTURE, DSS, { prev })).reason).toBe("post_signature_prev_mismatch");
  });

  it("rejects a second appended section whose /Prev is not the first section's xref", () => {
    const once = appendUpdate(FIXTURE, DSS);
    expect(checkPdfSignature(appendUpdate(once, [[20, "[]"]], { prev: lastStartxref(FIXTURE) })).reason).toBe("post_signature_prev_mismatch");
    expect(checkPdfSignature(appendUpdate(once, [[20, "[]"]])).valid).toBe(true);
  });

  it("rejects a missing /Prev", () => {
    expect(checkPdfSignature(appendUpdate(FIXTURE, DSS, { trailerBody: "/Size 40 /Root 1 0 R" })).valid).toBe(false);
  });

  // Re-review item 2: trailer and stream keys are read from the parsed top level, not by regex.
  it("rejects a trailer that hides /Root 1 0 R in a string and sets /Root 3 0 R", () => {
    const body = `/Size 40 /ID [(/Root 1 0 R)(x)] /Root 3 0 R /Prev ${lastStartxref(FIXTURE)}`;
    expect(checkPdfSignature(appendUpdate(FIXTURE, DSS, { trailerBody: body })).reason).toBe("post_signature_root_changed");
  });

  it("reads a stream's top-level /Length, not a nested one", () => {
    const sneaky = "<< /Filter << /Length 3 >> /Length 10 >>\nstream\nABCDEFGHIJ\nendstream";
    expect(checkPdfSignature(appendUpdate(FIXTURE, [[20, sneaky]])).valid).toBe(false);
    // the same bytes with a plain top-level /Length are fine structurally (and pass)
    expect(checkPdfSignature(appendUpdate(FIXTURE, [[20, "<< /Length 10 >>\nstream\nABCDEFGHIJ\nendstream"]])).valid).toBe(true);
  });

  it("re-review (b): DSS structures may only reference objects added by the update", () => {
    expect(checkPdfSignature(appendUpdate(FIXTURE, [[1, "<< /Type /Catalog /Pages 2 0 R /DSS 10 0 R >>"], [10, "<< /Certs 5 0 R >>"]])).reason).toBe("post_signature_dss_references_signed_object");
    expect(checkPdfSignature(appendUpdate(FIXTURE, [[1, "<< /Type /Catalog /Pages 2 0 R /DSS 3 0 R >>"]])).reason).toBe("post_signature_catalog_changed");
  });

  it("rejects xref offsets that do not land on the named object, unreferenced objects and junk between objects", () => {
    expect(checkPdfSignature(appendUpdate(FIXTURE, DSS, { offsetOverride: { 10: 100 } })).reason).toBe("post_signature_xref_offset_mismatch");
    expect(checkPdfSignature(appendUpdate(FIXTURE, DSS, { omitFromXref: [12] })).reason).toBe("post_signature_unreferenced_object");
    expect(checkPdfSignature(appendUpdate(FIXTURE, DSS, { between: "BT (hidden) Tj ET\n" })).valid).toBe(false);
  });

  it("rejects xref streams and object streams in the update", () => {
    expect(checkPdfSignature(appendUpdate(FIXTURE, [[20, "<< /Type /XRef /Length 4 >>\nstream\nABCD\nendstream"]])).valid).toBe(false);
    expect(checkPdfSignature(appendUpdate(FIXTURE, [[20, "<< /Type /ObjStm /N 1 /First 4 /Length 4 >>\nstream\nABCD\nendstream"]])).valid).toBe(false);
  });

  it("rejects a stream whose /Length is indirect or wrong", () => {
    expect(checkPdfSignature(appendUpdate(FIXTURE, [[20, "<< /Length 21 0 R >>\nstream\nABCD\nendstream"]])).valid).toBe(false);
    expect(checkPdfSignature(appendUpdate(FIXTURE, [[20, "<< /Length 2 >>\nstream\nABCD\nendstream"]])).valid).toBe(false);
  });

  it("rejects stray bytes appended after the signed revision", () => {
    expect(checkPdfSignature(Buffer.concat([FIXTURE, Buffer.from("\n%junk\n")])).reason).toBe("post_signature_update_unrecognised");
  });

  it("rejects an unsigned PDF, a truncated file and garbage", () => {
    expect(checkPdfSignature(Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n")).reason).toBe("no_signature");
    expect(checkPdfSignature(FIXTURE.subarray(0, FIXTURE.length - 100)).valid).toBe(false);
    expect(checkPdfSignature(Buffer.from("garbage")).valid).toBe(false);
  });

  it("rejects a byte range that does not start at 0 or whose gap is not the /Contents string", () => {
    const s = FIXTURE.toString("latin1");
    const [, b, c, d] = byteRange(FIXTURE);
    const shifted = s.replace(/\/ByteRange\s*\[[^\]]*\]/, (m) => m.replace(/\[0 /, "[1 "));
    expect(checkPdfSignature(Buffer.from(shifted, "latin1")).valid).toBe(false);
    const wrongGap = s.replace(`${String(c).padStart(10, "0")} ${String(d).padStart(10, "0")}`, `${String(c - 2).padStart(10, "0")} ${String(d + 2).padStart(10, "0")}`);
    expect(b).toBeGreaterThan(0);
    expect(checkPdfSignature(Buffer.from(wrongGap, "latin1")).valid).toBe(false);
  });
});
