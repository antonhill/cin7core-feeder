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
const DSS_STREAM_KEYS = new Set(["Length", "Filter", "FlateDecode"]);
const INFO_KEYS = new Set(["Producer", "Creator", "CreationDate", "ModDate", "DocumentID", "Title", "Author", "Subject", "Keywords"]);
const TRAILER_KEYS = new Set(["Size", "Root", "Info", "Prev", "ID"]);

const WS = /[\0\t\n\f\r ]/;
const DELIM = /[()<>[\]{}/%]/;

function skipWs(s: string, i: number): number {
  for (;;) {
    while (i < s.length && WS.test(s[i])) i++;
    if (s[i] !== "%") return i;
    while (i < s.length && s[i] !== "\n" && s[i] !== "\r") i++; // comment
  }
}

/** Whitespace only (no comments) at structural positions: nothing may hide between sections. */
function skipBlank(s: string, i: number): number {
  while (i < s.length && WS.test(s[i])) i++;
  return i;
}

/** Index just past one PDF value starting at `i` (dict, array, string, name, number, keyword). Throws on malformed input. */
function skipValue(s: string, i: number): number {
  i = skipWs(s, i);
  const c = s[i];
  if (c === undefined) throw new Error("pdf: unexpected end");
  if (c === "<" && s[i + 1] === "<") {
    i += 2;
    for (;;) {
      i = skipWs(s, i);
      if (s[i] === ">" && s[i + 1] === ">") return i + 2;
      i = skipValue(s, i);
    }
  }
  if (c === "[") {
    i++;
    for (;;) {
      i = skipWs(s, i);
      if (s[i] === "]") return i + 1;
      i = skipValue(s, i);
    }
  }
  if (c === "(") {
    let depth = 0;
    for (; i < s.length; i++) {
      if (s[i] === "\\") { i++; continue; }
      if (s[i] === "(") depth++;
      if (s[i] === ")" && --depth === 0) return i + 1;
    }
    throw new Error("pdf: unterminated string");
  }
  if (c === "<") {
    const end = s.indexOf(">", i);
    if (end < 0 || !/^[0-9A-Fa-f\s]*$/.test(s.slice(i + 1, end))) throw new Error("pdf: bad hex string");
    return end + 1;
  }
  if (c === "/") {
    i++;
    while (i < s.length && !WS.test(s[i]) && !DELIM.test(s[i])) i++;
    return i;
  }
  const ref = /^(\d+)\s+(\d+)\s+R(?![^\0\t\n\f\r ()<>[\]{}/%])/.exec(s.slice(i, i + 32));
  if (ref) return i + ref[0].length;
  const tok = /^[^\0\t\n\f\r ()<>[\]{}/%]+/.exec(s.slice(i, i + 64));
  if (!tok) throw new Error("pdf: bad token");
  return i + tok[0].length;
}

/** Top-level entries (key, raw value text) of the dictionary starting at `i` (`<<`), parsed, never regex-matched. */
function dictEntriesAt(s: string, i: number): { entries: [string, string][]; end: number } {
  i = skipWs(s, i);
  if (s.slice(i, i + 2) !== "<<") throw new Error("pdf: expected dictionary");
  i += 2;
  const entries: [string, string][] = [];
  for (;;) {
    i = skipWs(s, i);
    if (s[i] === ">" && s[i + 1] === ">") return { entries, end: i + 2 };
    if (s[i] !== "/") throw new Error("pdf: expected key");
    const kEnd = skipValue(s, i);
    const vStart = skipWs(s, kEnd);
    const vEnd = skipValue(s, vStart);
    entries.push([s.slice(i + 1, kEnd), s.slice(vStart, vEnd)]);
    i = vEnd;
  }
}

/** A top-level dictionary as a map; throws on duplicate keys (ambiguous meaning). */
function dictMap(s: string): Map<string, string> {
  const { entries, end } = dictEntriesAt(s, 0);
  if (skipWs(s, end) !== s.length) throw new Error("pdf: trailing data after dictionary");
  const m = new Map<string, string>();
  for (const [k, v] of entries) {
    if (m.has(k)) throw new Error("pdf: duplicate key");
    m.set(k, v);
  }
  return m;
}

const refNum = (v: string | undefined): number | null => {
  const m = v === undefined ? null : /^(\d+)\s+(\d+)\s+R$/.exec(v.trim());
  return m ? Number(m[1]) : null;
};
const intVal = (v: string | undefined): number | null => (v !== undefined && /^\d+$/.test(v.trim()) ? Number(v.trim()) : null);

/** Every name token and every indirect reference in a value, outside strings. */
function scanValue(v: string): { names: string[]; refs: number[] } {
  const names: string[] = [];
  const refs: number[] = [];
  const walk = (j: number): number => {
    j = skipWs(v, j);
    const c = v[j];
    if (c === "<" && v[j + 1] === "<") {
      j += 2;
      for (;;) { j = skipWs(v, j); if (v[j] === ">" && v[j + 1] === ">") return j + 2; j = walk(j); }
    }
    if (c === "[") {
      j++;
      for (;;) { j = skipWs(v, j); if (v[j] === "]") return j + 1; j = walk(j); }
    }
    const end = skipValue(v, j);
    if (c === "/") names.push(v.slice(j + 1, end));
    const r = refNum(v.slice(j, end));
    if (r !== null) refs.push(r);
    return end;
  };
  const i = walk(0);
  if (skipWs(v, i) !== v.length) throw new Error("pdf: trailing data in value");
  return { names, refs };
}
const namesIn = (v: string) => scanValue(v).names;

function normaliseDict(s: string): string {
  return s.replace(/\s+/g, " ").replace(/\s*([<>[\]/])\s*/g, "$1").trim();
}

type TailObject = { num: number; gen: number; offset: number; value: string; isStream: boolean };

/**
 * Returns a failure reason, or null when everything after the signed revision is one or more
 * incremental updates that only add a Document Security Store. Parsed strictly:
 *
 * - objects are contiguous (only whitespace between them) and streams are delimited by a direct
 *   `/Length`, never by searching for `endobj`;
 * - every xref entry is parsed: in-use entries must be NEW object numbers (>= the signed
 *   revision's size) or the Root/Info object, and their offset must land exactly on a parsed
 *   `N G obj` header with that number and generation; the only allowed free entry is object 0;
 *   every parsed object must be referenced by its section's xref;
 * - trailer keys are limited to Size, Root, Info, Prev, ID; Root and Info keep the signed numbers;
 *   `startxref` must point at its own `xref` keyword; xref streams and object streams are refused;
 * - Root may only gain `/DSS`; Info may hold only document-information strings; every other object
 *   may hold only DSS names (or 40-hex VRI keys), and streams only `/Length` and `/Filter /FlateDecode`.
 */
export function checkPostSignatureUpdate(signedPart: string, tail: string): string | null {
  const base = signedPart.length;
  // The signed part is covered by the signature, so it is the provider's own bytes.
  const signedDefs = new Map<number, string>();
  let maxSignedNum = -1;
  for (const m of signedPart.matchAll(/(\d+)\s+(\d+)\s+obj\b([\s\S]*?)endobj/g)) {
    signedDefs.set(Number(m[1]), m[3]);
    maxSignedNum = Math.max(maxSignedNum, Number(m[1]));
  }
  const trailerAt = signedPart.lastIndexOf("trailer");
  const signedStartxref = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(signedPart);
  if (trailerAt < 0 || !signedStartxref) return "post_signature_update_unrecognised";
  const signedTrailer = new Map(dictEntriesAt(signedPart, trailerAt + 7).entries);
  const signedSize = Math.max(intVal(signedTrailer.get("Size")) ?? 0, maxSignedNum + 1);
  const rootNum = refNum(signedTrailer.get("Root"));
  const infoNum = refNum(signedTrailer.get("Info"));
  if (rootNum === null) return "post_signature_update_unrecognised";
  // /Prev of the first appended section must be the signed revision's startxref.
  let expectedPrev = Number(signedStartxref[1]);

  let i = 0;
  let sections = 0;
  while (skipBlank(tail, i) < tail.length) {
    // ---- objects
    const objs: TailObject[] = [];
    for (;;) {
      const at = skipBlank(tail, i);
      const h = /^(\d+)\s+(\d+)\s+obj\b/.exec(tail.slice(at, at + 32));
      if (!h) { i = at; break; }
      const num = Number(h[1]);
      const gen = Number(h[2]);
      const vStart = at + h[0].length;
      const vEnd = skipValue(tail, vStart);
      const value = tail.slice(vStart, vEnd);
      let j = skipWs(tail, vEnd);
      let isStream = false;
      if (tail.startsWith("stream", j)) {
        isStream = true;
        j += 6;
        if (tail.startsWith("\r\n", j)) j += 2;
        else if (tail[j] === "\n") j += 1;
        else return "post_signature_update_unrecognised";
        const len = intVal(dictMap(value).get("Length"));
        if (len === null) return "post_signature_stream_without_direct_length";
        j += len;
        j = skipWs(tail, j);
        if (!tail.startsWith("endstream", j)) return "post_signature_stream_length_mismatch";
        j = skipWs(tail, j + 9);
      }
      if (!tail.startsWith("endobj", j)) return "post_signature_update_unrecognised";
      objs.push({ num, gen, offset: base + at, value, isStream });
      i = j + 6;
    }

    // ---- xref table (xref streams are refused)
    const xrefAt = i;
    if (!tail.startsWith("xref", xrefAt)) return "post_signature_update_unrecognised";
    i = xrefAt + 4;
    const entries: { num: number; offset: number; gen: number; type: "n" | "f" }[] = [];
    for (;;) {
      const at = skipBlank(tail, i);
      const sub = /^(\d+)\s+(\d+)[ \t]*\r?\n/.exec(tail.slice(at, at + 40));
      if (!sub) { i = at; break; }
      let k = at + sub[0].length;
      for (let n = 0; n < Number(sub[2]); n++) {
        const e = /^(\d{10}) (\d{5}) ([nf])(?: \r| \n|\r\n| ?\n)/.exec(tail.slice(k, k + 21));
        if (!e) return "post_signature_xref_malformed";
        entries.push({ num: Number(sub[1]) + n, offset: Number(e[1]), gen: Number(e[2]), type: e[3] as "n" | "f" });
        k += e[0].length;
      }
      i = k;
    }

    // ---- trailer
    if (!tail.startsWith("trailer", i)) return "post_signature_update_unrecognised";
    const tStart = skipWs(tail, i + 7);
    const { entries: tEntries, end: tEnd } = dictEntriesAt(tail, tStart);
    const keys = tEntries.map(([k]) => k);
    if (keys.some((k) => !TRAILER_KEYS.has(k)) || new Set(keys).size !== keys.length) return "post_signature_trailer_key_not_allowed";
    const trailer = new Map(tEntries);
    if (refNum(trailer.get("Root")) !== rootNum) return "post_signature_root_changed";
    if (refNum(trailer.get("Info")) !== infoNum || (infoNum === null && trailer.has("Info"))) return "post_signature_info_changed";
    if (intVal(trailer.get("Prev")) !== expectedPrev) return "post_signature_prev_mismatch";
    expectedPrev = base + xrefAt;
    const sx = /^\s*startxref\s+(\d+)\s+%%EOF[ \t]*(\r\n|\r|\n|$)/.exec(tail.slice(tEnd, tEnd + 64));
    if (!sx || Number(sx[1]) !== base + xrefAt) return "post_signature_startxref_mismatch";
    i = tEnd + sx[0].length;
    sections++;

    // ---- xref entries vs parsed objects
    const byOffset = new Map(objs.map((o) => [o.offset, o]));
    const referenced = new Set<TailObject>();
    for (const e of entries) {
      if (e.type === "f") {
        if (e.num !== 0) return "post_signature_object_freed";
        continue;
      }
      if (e.num !== rootNum && e.num !== infoNum && e.num < signedSize) return "post_signature_object_redefined";
      const o = byOffset.get(e.offset);
      if (!o || o.num !== e.num || o.gen !== e.gen) return "post_signature_xref_offset_mismatch";
      referenced.add(o);
    }
    for (const o of objs) if (!referenced.has(o)) return "post_signature_unreferenced_object";

    // ---- object contents
    for (const o of objs) {
      if (o.num === rootNum) {
        // Catalog: same top-level entries as the signed catalog, plus only /DSS pointing at a NEW object.
        const before = signedDefs.get(rootNum);
        if (!before || o.isStream) return "post_signature_catalog_changed";
        const now = dictMap(o.value);
        const was = dictMap(before.trim());
        const dss = refNum(now.get("DSS"));
        if (was.has("DSS") || (now.has("DSS") && (dss === null || dss < signedSize))) return "post_signature_catalog_changed";
        now.delete("DSS");
        if (now.size !== was.size || [...now].some(([k, v]) => !was.has(k) || normaliseDict(was.get(k)!) !== normaliseDict(v))) return "post_signature_catalog_changed";
      } else if (o.num === infoNum) {
        const sc = scanValue(o.value);
        if (o.isStream || sc.refs.length > 0 || sc.names.some((k) => !INFO_KEYS.has(k))) return "post_signature_info_changed";
      } else if (o.num < signedSize) {
        return "post_signature_object_redefined";
      } else {
        const sc = scanValue(o.value);
        if (o.isStream ? sc.names.some((k) => !DSS_STREAM_KEYS.has(k)) : sc.names.some((k) => !DSS_NAMES.has(k) && !/^[0-9A-F]{40}$/.test(k))) return "post_signature_non_dss_object";
        if (o.isStream) {
          // A DSS stream dictionary is exactly /Length <int> and optionally /Filter /FlateDecode.
          const d = dictMap(o.value);
          const filter = d.get("Filter");
          if ([...d.keys()].some((k) => k !== "Length" && k !== "Filter")) return "post_signature_non_dss_object";
          if (filter !== undefined && !/^(\/FlateDecode|\[\s*\/FlateDecode\s*\])$/.test(filter.trim())) return "post_signature_non_dss_object";
        }
        // DSS / Certs / OCSPs / CRLs / VRI may only reference objects added by the update.
        if (sc.refs.some((r) => r < signedSize)) return "post_signature_dss_references_signed_object";
      }
    }
  }
  return sections > 0 ? null : "post_signature_update_unrecognised";
}
