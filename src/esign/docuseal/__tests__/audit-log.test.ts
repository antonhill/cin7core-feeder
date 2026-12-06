import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { normaliseSha256, parseAuditLogPdf, parseAuditLogText } from "../audit-log";
import { extractPdfText, parseCMap } from "../pdf-text";
import { auditLikePdf, b64url } from "./synthetic-pdf";

// Fictitious values only: example.com, RFC 5737 documentation IPs, synthetic digests.
const ORIGINAL_HEX = createHash("sha256").update("synthetic original").digest("hex");
const RESULT_HEX = createHash("sha256").update("synthetic result").digest("hex");
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const signerLog = (over: { ip?: string | null; api?: boolean; testing?: boolean } = {}) => [
  ...(over.testing === false ? [] : ["Testing Document - NOT LEGALLY BINDING", "DocuSeal", "Testing Log - Not for Production Use"]),
  "Envelope ID: 900001",
  `quotation.pdfOriginal SHA256:`,
  `${b64url(ORIGINAL_HEX)}`,
  "Result SHA256:",
  `${b64url(RESULT_HEX)}`,
  "Generated at: December 3, 2026 at 1:38 PM SAST",
  "signer@example.com",
  "Example Signer",
  ...(over.ip === null || over.api ? [] : [`IP: ${over.ip ?? "192.0.2.10"}`, "Session ID: SyntheticSessionValue123", `User agent: ${UA.slice(0, UA.indexOf(" Chrome"))}`, UA.slice(UA.indexOf(" Chrome") + 1), "Time zone: Africa/Johannesburg"]),
  "CUSTOMER SIGNATURE",
  "Event Log",
  ...(over.api
    ? ["December 3, 2026 at 1:22 PM SASTSubmission completed via API by Example Signer"]
    : [
        "December 3, 2026 at 1:34 PM SASTForm viewed by Example Signer",
        "December 3, 2026 at 1:38 PM SASTSubmission started by Example Signer",
        "December 3, 2026 at 1:38 PM SASTSubmission completed by Example Signer",
      ]),
];

describe("normaliseSha256 (DocuSeal prints base64url, VERIFIED)", () => {
  it("converts base64url (with and without padding) to lower-case hex", () => {
    const b = b64url(ORIGINAL_HEX);
    expect(b).toMatch(/^[A-Za-z0-9_-]{43}=$/);
    expect(normaliseSha256(b)).toBe(ORIGINAL_HEX);
    expect(normaliseSha256(b.replace(/=$/, ""))).toBe(ORIGINAL_HEX);
  });
  it("converts a digest whose base64 uses - and _ characters", () => {
    // 0xfb 0xff ... produce '+' and '/' in standard base64, i.e. '-' and '_' in base64url.
    const hex = "fbff" + "00".repeat(30);
    const url = b64url(hex);
    expect(url).toMatch(/[-_]/);
    expect(normaliseSha256(url)).toBe(hex);
  });
  it("accepts hex unchanged (lower-cased)", () => {
    expect(normaliseSha256(ORIGINAL_HEX.toUpperCase())).toBe(ORIGINAL_HEX);
  });
  it.each(["", "abc", "z".repeat(64), Buffer.alloc(16).toString("base64"), `${b64url(ORIGINAL_HEX)}==`])("rejects %j", (v) => {
    expect(normaliseSha256(v)).toBeNull();
  });
});

describe("parseAuditLogText", () => {
  it("reads a signer completion: envelope, hex hashes, one session with IP and wrapped user agent", () => {
    const f = parseAuditLogText(signerLog().join("\n"));
    expect(f.envelopeId).toBe("900001");
    expect(f.originalSha256).toEqual([ORIGINAL_HEX]);
    expect(f.resultSha256).toEqual([RESULT_HEX]);
    expect(f.sessions).toEqual([{ ip: "192.0.2.10", userAgent: UA }]);
    expect(f.testModeStamp).toBe(true);
    expect(f.completedViaApi).toBe(false);
    expect(f.signerCompletedLine).toBe(true);
  });

  it("reads an API completion: no session, completed-via-API marker, no signer line", () => {
    const f = parseAuditLogText(signerLog({ api: true }).join("\n"));
    expect(f.sessions).toEqual([]);
    expect(f.completedViaApi).toBe(true);
    expect(f.signerCompletedLine).toBe(false);
  });

  it("review nit: reads hex digests in the text as hex (not as truncated base64url)", () => {
    const f = parseAuditLogText(`Original SHA256: ${ORIGINAL_HEX}\nResult SHA256: ${RESULT_HEX.toUpperCase()}`);
    expect(f.originalSha256).toEqual([ORIGINAL_HEX]);
    expect(f.resultSha256).toEqual([RESULT_HEX]);
  });

  it("review nit: a longer token is not truncated into a digest", () => {
    expect(parseAuditLogText(`Original SHA256: ${b64url(ORIGINAL_HEX).replace(/=$/, "")}XYZ`).originalSha256).toEqual([]);
    expect(parseAuditLogText(`Original SHA256: ${ORIGINAL_HEX}ab`).originalSha256).toEqual([]);
  });

  it("accepts an IPv6 address and reports a missing user agent as null", () => {
    const f = parseAuditLogText(["IP: 2001:db8::1", "Time zone: UTC", "Event Log"].join("\n"));
    expect(f.sessions).toEqual([{ ip: "2001:db8::1", userAgent: null }]);
  });

  it("does not report the test stamp on a live-looking log", () => {
    expect(parseAuditLogText(signerLog({ testing: false }).join("\n")).testModeStamp).toBe(false);
  });

  it("returns empty facts for unrelated text", () => {
    expect(parseAuditLogText("hello")).toEqual({ envelopeId: null, originalSha256: [], resultSha256: [], sessions: [], testModeStamp: false, completedViaApi: false, signerCompletedLine: false });
  });
});

describe("extractPdfText on a synthetic Identity-H/ToUnicode PDF", () => {
  it("decodes glyph codes through the ToUnicode CMap, line by line", () => {
    const pdf = auditLikePdf(["Envelope ID: 900001", "Event Log"]);
    expect(extractPdfText(pdf)).toBe("Envelope ID: 900001\nEvent Log");
  });

  it("joins runs that share a baseline and turns TJ word gaps into spaces", () => {
    const pdf = auditLikePdf([["IP:", "192.0.2.10"], ["User agent:", "Example Agent 1.0"]]);
    expect(extractPdfText(pdf)).toBe("IP:192.0.2.10\nUser agent:Example Agent 1.0");
  });

  it("feeds the audit-log parser end to end", () => {
    const f = parseAuditLogPdf(auditLikePdf(signerLog()));
    expect(f.envelopeId).toBe("900001");
    expect(f.originalSha256).toEqual([ORIGINAL_HEX]);
    expect(f.sessions[0].ip).toBe("192.0.2.10");
    expect(f.sessions[0].userAgent).toBe(UA);
  });

  it("review nit: CMap expansion is capped (ranges past the budget are ignored)", () => {
    const cs = "1 begincodespacerange <0000> <FFFF> endcodespacerange";
    const full = "1 beginbfrange\n<0000> <FFFF> <0041>\nendbfrange";
    const later = "1 beginbfrange\n<0000> <0000> <005A>\nendbfrange";
    const m = parseCMap(`${cs}\n${full}\n${later}`);
    expect(m.map.size).toBe(65_536);
    expect(m.map.get(0)).toBe("A"); // the later range would have set "Z" without the cap
    expect(parseCMap(`${cs}\n${later}`).map.get(0)).toBe("Z");
  });

  it("returns nothing (never throws) for non-PDF or corrupt input", () => {
    expect(extractPdfText(Buffer.from("not a pdf"))).toBe("");
    const pdf = auditLikePdf(["Envelope ID: 1"]);
    const corrupt = Buffer.from(pdf.toString("latin1").replace("/FlateDecode", "/FlateDecode "), "latin1");
    corrupt.fill(0x41, Math.floor(corrupt.length / 2), Math.floor(corrupt.length / 2) + 40);
    expect(() => extractPdfText(corrupt)).not.toThrow();
  });
});
