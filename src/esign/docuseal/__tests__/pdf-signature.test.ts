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

/** Appends an incremental update with the given objects and a trailer. */
function appendUpdate(pdf: Buffer, objs: [number, string][], rootNum = 1, extraTrailer = ""): Buffer {
  let s = "";
  for (const [n, body] of objs) s += `${n} 0 obj\n${body}\nendobj\n`;
  const xrefAt = pdf.length + s.length;
  s += `xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 20 /Root ${rootNum} 0 R${extraTrailer} /Prev 0 >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.concat([pdf, Buffer.from(s, "latin1")]);
}

const certStream = "<< /Length 4 >>\nstream\nABCD\nendstream";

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
    const updated = appendUpdate(FIXTURE, [
      [1, "<< /Type /Catalog /Pages 2 0 R /DSS 10 0 R >>"],
      [10, "<< /Certs 11 0 R /CRLs 12 0 R /OCSPs 13 0 R /VRI 14 0 R >>"],
      [11, "[15 0 R]"],
      [12, "[]"],
      [13, "[]"],
      [14, "<< /0123456789ABCDEF0123456789ABCDEF01234567 16 0 R >>"],
      [15, certStream],
      [16, "<< /CRL 12 0 R >>"],
    ]);
    expect(checkPdfSignature(updated)).toMatchObject({ valid: true, reason: "ok" });
  });

  it.each([
    ["new page content after signing", [[1, "<< /Type /Catalog /Pages 2 0 R /DSS 10 0 R >>"], [10, "<< /Certs 11 0 R >>"], [11, "[]"], [12, "<< /Type /Page /Contents 13 0 R >>"]]],
    ["catalog gaining something other than /DSS", [[1, "<< /Type /Catalog /Pages 2 0 R /OpenAction 10 0 R /DSS 11 0 R >>"], [10, "<< /S /JavaScript /JS (app.alert(1)) >>"], [11, "<< /Certs 12 0 R >>"], [12, "[]"]]],
    ["an existing object redefined (content stream replaced)", [[5, "<< /Length 4 >>\nstream\nBT E\nendstream"]]],
    ["an annotation object", [[10, "<< /Type /Annot /Subtype /FreeText /Contents (changed) >>"]]],
  ] as [string, [number, string][]][])("rejects a post-signature update with %s", (_n, objs) => {
    expect(checkPdfSignature(appendUpdate(FIXTURE, objs)).valid).toBe(false);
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
