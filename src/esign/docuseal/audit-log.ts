import "server-only";
import { extractPdfText } from "./pdf-text";

/**
 * Parses the text of a DocuSeal audit-log PDF (layout observed in TEST mode, Dec 2026):
 *
 *   Testing Document - NOT LEGALLY BINDING          (test mode only)
 *   Envelope ID: <submission id>
 *   <document name> Original SHA256: <base64url>
 *   Result SHA256: <base64url>
 *   <signer e-mail> / <signer name>
 *   IP: <ip>                                          (absent on API completion)
 *   Session ID: <opaque>                              (sometimes)
 *   User agent: <ua, may wrap over lines>
 *   Time zone: <tz>
 *   Event Log
 *   <date> Form viewed by ... / Submission started by ... / Submission completed by ...
 *   <date> Submission completed via API by ...
 *
 * Pure apart from the PDF text extraction. Fields that cannot be read are null / empty, which
 * downstream fails closed.
 */

export type AuditLogFacts = {
  envelopeId: string | null;
  /** Lower-case hex, one per document line. */
  originalSha256: string[];
  resultSha256: string[];
  /** Signer session blocks (IP and user agent), in document order. */
  sessions: { ip: string | null; userAgent: string | null }[];
  testModeStamp: boolean;
  completedViaApi: boolean;
  signerCompletedLine: boolean;
};

/**
 * DocuSeal prints SHA-256 values as base64url (43 chars, optional `=` padding) — VERIFIED. Hex
 * input is accepted unchanged. Returns lower-case hex, or null if it is not a 32-byte digest.
 */
export function normaliseSha256(value: string): string | null {
  const v = value.trim();
  if (/^[0-9a-fA-F]{64}$/.test(v)) return v.toLowerCase();
  if (!/^[A-Za-z0-9_-]{43}=?$/.test(v) && !/^[A-Za-z0-9+/]{43}=?$/.test(v)) return null;
  const b = Buffer.from(v.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return b.length === 32 ? b.toString("hex") : null;
}

// Hex first (a 64-char hex digest would otherwise be read as its first 43 chars of "base64"),
// and a trailing boundary so a longer token is never truncated into a digest.
const HASH_TOKEN = "([0-9a-fA-F]{64}|[A-Za-z0-9_+/-]{43}=?)(?![A-Za-z0-9_+/=-])";

export function parseAuditLogText(text: string): AuditLogFacts {
  const t = text.replace(/\r/g, "");
  const envelope = /Envelope ID:\s*(\d+)/.exec(t);
  const originals = [...t.matchAll(new RegExp(`Original SHA256:\\s*${HASH_TOKEN}`, "g"))].map((m) => normaliseSha256(m[1])).filter((h): h is string => h !== null);
  const results = [...t.matchAll(new RegExp(`Result SHA256:\\s*${HASH_TOKEN}`, "g"))].map((m) => normaliseSha256(m[1])).filter((h): h is string => h !== null);

  const sessions: AuditLogFacts["sessions"] = [];
  const ipRe = /(?:^|\n)IP:\s*([0-9A-Fa-f:.]{3,45})\s*(?=\n|$)/g;
  let m: RegExpExecArray | null;
  while ((m = ipRe.exec(t))) {
    const after = t.slice(m.index + m[0].length);
    const nextIp = after.search(/\nIP:/);
    const block = nextIp >= 0 ? after.slice(0, nextIp) : after;
    const ua = /User agent:\s*([\s\S]*?)\n(?:Time zone:|Event Log|[A-Z][A-Z ]{3,}\n)/.exec(block + "\n");
    const userAgent = ua ? ua[1].replace(/\s*\n\s*/g, " ").trim() || null : null;
    sessions.push({ ip: m[1], userAgent });
  }

  return {
    envelopeId: envelope ? envelope[1] : null,
    originalSha256: originals,
    resultSha256: results,
    sessions,
    testModeStamp: /NOT LEGALLY BINDING|Testing Log - Not for Production Use/.test(t),
    completedViaApi: /Submission completed via API/i.test(t),
    signerCompletedLine: /Submission completed by /.test(t),
  };
}

export function parseAuditLogPdf(pdf: Buffer): AuditLogFacts {
  return parseAuditLogText(extractPdfText(pdf));
}
