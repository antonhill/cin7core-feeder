import "server-only";
import { createHash, verify as cryptoVerify, X509Certificate } from "node:crypto";

/**
 * Integrity check of a DocuSeal-signed PDF (`/SubFilter /adbe.pkcs7.detached`), design §3.2:
 *
 * 1. The LAST signature's `/ByteRange [0 a b c d]` must start at byte 0 and leave out exactly the
 *    `/Contents <hex>` placeholder. Bytes after the signed revision are accepted ONLY if they are
 *    a PAdES long-term-validation update: a Document Security Store (certificates, CRLs, OCSPs,
 *    VRI), the catalog re-written with nothing added but `/DSS`, and the Info dictionary.
 *    DocuSeal appends exactly such an update after signing (VERIFIED, Dec 2026). Anything else
 *    after the signed revision (page content, annotations, forms, actions) fails the check.
 * 2. The CMS `messageDigest` signed attribute must equal the digest of the covered bytes.
 * 3. The CMS signature over the DER signed attributes must verify with the public key of the
 *    signer certificate carried in the CMS (matched by issuer serial number).
 *
 * NOT checked here: certificate chain trust, revocation, or timestamp tokens. A pass proves the
 * bytes are exactly what the embedded certificate's key signed; it does not prove who holds it.
 */

export type PdfSignatureCheck = {
  valid: boolean;
  reason: string;
  signatureCount: number;
  signerSubject: string | null;
};

type Der = { tag: number; start: number; hdr: number; len: number; end: number };

function readDer(b: Buffer, pos: number): Der {
  if (pos + 2 > b.length) throw new Error("der: truncated");
  const tag = b[pos];
  let len = b[pos + 1];
  let hdr = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || pos + 2 + n > b.length) throw new Error("der: bad length");
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + b[pos + 2 + i];
    hdr = 2 + n;
  }
  const end = pos + hdr + len;
  if (end > b.length) throw new Error("der: overrun");
  return { tag, start: pos, hdr, len, end };
}

function children(b: Buffer, node: Der): Der[] {
  const out: Der[] = [];
  let p = node.start + node.hdr;
  while (p < node.end) {
    const c = readDer(b, p);
    out.push(c);
    p = c.end;
  }
  return out;
}

const body = (b: Buffer, n: Der) => b.subarray(n.start + n.hdr, n.end);

function oid(b: Buffer, n: Der): string {
  const v = body(b, n);
  const parts = [Math.floor(v[0] / 40), v[0] % 40];
  let acc = 0;
  for (let i = 1; i < v.length; i++) {
    acc = acc * 128 + (v[i] & 0x7f);
    if (!(v[i] & 0x80)) { parts.push(acc); acc = 0; }
  }
  return parts.join(".");
}

const HASH_BY_OID: Record<string, string> = {
  "2.16.840.1.101.3.4.2.1": "sha256",
  "2.16.840.1.101.3.4.2.2": "sha384",
  "2.16.840.1.101.3.4.2.3": "sha512",
  "1.3.14.3.2.26": "sha1",
};
const OID_SIGNED_DATA = "1.2.840.113549.1.7.2";
const OID_MESSAGE_DIGEST = "1.2.840.113549.1.9.4";

function stripLeadingZeros(hex: string): string {
  return hex.replace(/^(00)+(?=.)/, "").toUpperCase();
}

export function checkPdfSignature(pdf: Buffer): PdfSignatureCheck {
  const fail = (reason: string, signatureCount = 0): PdfSignatureCheck => ({ valid: false, reason, signatureCount, signerSubject: null });
  try {
    const text = pdf.toString("latin1");
    const ranges = [...text.matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)];
    if (ranges.length === 0) return fail("no_signature");
    const r = ranges[ranges.length - 1];
    const [a, b, c, d] = r.slice(1, 5).map(Number);
    if (a !== 0 || b <= 0 || c <= b || c + d > pdf.length) return fail("byte_range_invalid", ranges.length);
    const gap = text.slice(b, c);
    if (!/^<[0-9a-fA-F\s]*>$/.test(gap)) return fail("byte_range_gap_is_not_contents", ranges.length);
    const cms = Buffer.from(gap.slice(1, -1).replace(/\s+/g, ""), "hex");
    const signedBytes = Buffer.concat([pdf.subarray(a, a + b), pdf.subarray(c, c + d)]);

    // ContentInfo ::= SEQUENCE { contentType OID, [0] EXPLICIT SignedData }
    const ci = readDer(cms, 0);
    const [ctype, explicit] = children(cms, ci);
    if (!ctype || oid(cms, ctype) !== OID_SIGNED_DATA || !explicit) return fail("not_cms_signed_data", ranges.length);
    if (c + d < pdf.length) {
      const tailReason = checkPostSignatureUpdate(text.slice(0, c + d), text.slice(c + d));
      if (tailReason) return fail(tailReason, ranges.length);
    }
    const sd = children(cms, explicit)[0];
    const sdKids = children(cms, sd);
    const certsNode = sdKids.find((k) => k.tag === 0xa0);
    const signerInfos = sdKids[sdKids.length - 1];
    if (!certsNode || !signerInfos || signerInfos.tag !== 0x31) return fail("cms_missing_parts", ranges.length);
    const infos = children(cms, signerInfos);
    if (infos.length !== 1) return fail("cms_expected_one_signer", ranges.length);
    const si = children(cms, infos[0]);
    // SignerInfo ::= SEQUENCE { version, sid, digestAlgorithm, [0] signedAttrs, signatureAlgorithm, signature, ... }
    const sid = si[1];
    const digestAlgOid = oid(cms, children(cms, si[2])[0]);
    const hash = HASH_BY_OID[digestAlgOid];
    const attrs = si[3];
    if (!hash || !attrs || attrs.tag !== 0xa0) return fail("cms_unsupported_digest_or_no_signed_attrs", ranges.length);
    const sigNode = si[5];
    if (!sigNode || sigNode.tag !== 0x04) return fail("cms_missing_signature", ranges.length);

    let messageDigest: Buffer | null = null;
    for (const attr of children(cms, attrs)) {
      const [aOid, aVals] = children(cms, attr);
      if (oid(cms, aOid) === OID_MESSAGE_DIGEST) messageDigest = body(cms, children(cms, aVals)[0]);
    }
    if (!messageDigest) return fail("cms_missing_message_digest", ranges.length);
    if (!createHash(hash).update(signedBytes).digest().equals(messageDigest)) return fail("digest_mismatch", ranges.length);

    // The signature is over the DER of signedAttrs re-tagged as SET OF (0x31).
    const attrsDer = Buffer.from(cms.subarray(attrs.start, attrs.end));
    attrsDer[0] = 0x31;
    const sidKids = children(cms, sid);
    const serialHex = sid.tag === 0x30 && sidKids[1] ? stripLeadingZeros(body(cms, sidKids[1]).toString("hex")) : null;

    for (const certNode of children(cms, certsNode)) {
      if (certNode.tag !== 0x30) continue;
      const cert = new X509Certificate(cms.subarray(certNode.start, certNode.end));
      if (serialHex && stripLeadingZeros(cert.serialNumber) !== serialHex) continue;
      const ok = cryptoVerify(hash, attrsDer, cert.publicKey, body(cms, sigNode));
      if (ok) return { valid: true, reason: "ok", signatureCount: ranges.length, signerSubject: cert.subject.replace(/\n/g, ", ") };
      return fail("signature_does_not_verify", ranges.length);
    }
    return fail("signer_certificate_not_found", ranges.length);
  } catch {
    return fail("unparseable_signature");
  }
}

const DSS_NAMES = new Set(["Type", "DSS", "VRI", "CRLs", "Certs", "OCSPs", "CRL", "OCSP", "Cert", "TU", "TS", "Filter", "FlateDecode", "Length"]);
const INFO_KEYS = new Set(["Producer", "Creator", "CreationDate", "ModDate", "DocumentID", "Title", "Author", "Subject", "Keywords"]);

/** Every name token in a dictionary (keys and name values alike), e.g. `Filter`, `FlateDecode`. */
function dictNames(dict: string): string[] {
  let d = dict;
  // Drop literal strings first (they may contain "/" text such as URLs); escapes kept balanced.
  for (let i = 0; i < 8 && /\((?:\\.|[^\\()])*\)/.test(d); i++) d = d.replace(/\((?:\\.|[^\\()])*\)/g, "");
  d = d.replace(/<[0-9A-Fa-f\s]*>/g, "");
  return [...d.matchAll(/\/([A-Za-z0-9#._-]+)/g)].map((m) => m[1]);
}

function normaliseDict(s: string): string {
  return s.replace(/\s+/g, " ").replace(/\s*([<>[\]/])\s*/g, "$1").trim();
}

/** Returns a failure reason, or null when the post-signature bytes are a DSS-only LTV update. */
export function checkPostSignatureUpdate(signedPart: string, tail: string): string | null {
  const objRe = /(\d+)\s+(\d+)\s+obj\b([\s\S]*?)endobj/g;
  const signedObjs = new Map<number, string>();
  for (const m of signedPart.matchAll(objRe)) signedObjs.set(Number(m[1]), m[3]);
  const trailers = [...tail.matchAll(/trailer\s*<<([\s\S]*?)>>\s*startxref/g)];
  if (trailers.length === 0 || /\/Type\s*\/XRef/.test(tail) || /\/ObjStm/.test(tail)) return "post_signature_update_unrecognised";
  const root = /\/Root\s+(\d+)\s+\d+\s+R/.exec(trailers[trailers.length - 1][1]);
  const info = /\/Info\s+(\d+)\s+\d+\s+R/.exec(trailers[trailers.length - 1][1]);
  const rootNum = root ? Number(root[1]) : -1;
  const infoNum = info ? Number(info[1]) : -1;
  // Remove the parsed objects, xref tables and trailers; nothing else may remain.
  let rest = tail;
  for (const m of tail.matchAll(objRe)) {
    const num = Number(m[1]);
    const content = m[3];
    const streamAt = content.search(/\bstream\r?\n/);
    const dict = streamAt >= 0 ? content.slice(0, streamAt) : content;
    if (num === rootNum) {
      const before = signedObjs.get(num);
      if (!before || streamAt >= 0) return "post_signature_catalog_changed";
      if (normaliseDict(dict.replace(/\/DSS\s+\d+\s+\d+\s+R/, "")) !== normaliseDict(before)) return "post_signature_catalog_changed";
    } else if (num === infoNum) {
      if (streamAt >= 0 || dictNames(dict).some((k) => !INFO_KEYS.has(k))) return "post_signature_info_changed";
    } else {
      if (signedObjs.has(num)) return "post_signature_object_redefined";
      if (/^\s*\[[\s\d R]*\]\s*$/.test(dict)) { /* array of references */ }
      else if (dictNames(dict).some((k) => !DSS_NAMES.has(k) && !/^[0-9A-F]{40}$/.test(k))) return "post_signature_non_dss_object";
    }
    rest = rest.replace(m[0], "");
  }
  rest = rest
    .replace(/trailer\s*<<[\s\S]*?>>\s*startxref\s*\d+\s*%%EOF/g, "")
    .replace(/\bxref\s*(\d+\s+\d+\s*(\d{10}\s+\d{5}\s+[nf]\s*)*)*/g, "")
    .trim();
  return rest === "" ? null : "post_signature_update_unrecognised";
}
