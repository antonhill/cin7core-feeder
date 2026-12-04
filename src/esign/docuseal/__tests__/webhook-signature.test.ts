import { describe, expect, it } from "vitest";
import { computeSignature, parseDocusealWebhook, verifyDocusealSignature, TOLERANCE_SECONDS } from "../webhook-signature";

// Synthetic secret and payloads only (fictitious ids, example.com).
const SECRET = "whsec_c3ludGhldGljLXRlc3Qtc2VjcmV0LW5vdC1yZWFs";
const NOW = new Date("2026-12-03T12:00:00Z");
const NOW_S = Math.floor(NOW.getTime() / 1000);

const payload = (over: Record<string, unknown> = {}) =>
  Buffer.from(JSON.stringify({ event_type: "form.completed", timestamp: "2026-12-03T11:59:58.123Z", data: { id: 101, external_id: "00000000-0000-4000-8000-000000000001", submission: { id: 202 }, email: "signer@example.com" }, ...over }));

const headers = (value: string | undefined) => {
  const h = new Headers();
  if (value !== undefined) h.set("X-Docuseal-Signature", value);
  return h;
};
const signed = (body: Buffer, ts = NOW_S, secret = SECRET) => headers(`${ts}.${computeSignature(body, secret, ts)}`);

describe("verifyDocusealSignature", () => {
  it("accepts a valid signature (full whsec_ string as the HMAC key)", () => {
    const body = payload();
    expect(verifyDocusealSignature(body, signed(body), SECRET, NOW)).toEqual({ ok: true, timestamp: NOW_S });
  });

  it("accepts the documented header name case-insensitively", () => {
    const body = payload();
    const h = new Headers({ "x-docuseal-signature": `${NOW_S}.${computeSignature(body, SECRET, NOW_S)}` });
    expect(verifyDocusealSignature(body, h, SECRET, NOW).ok).toBe(true);
  });

  it("rejects a signature made with the wrong secret", () => {
    const body = payload();
    expect(verifyDocusealSignature(body, signed(body, NOW_S, "whsec_other"), SECRET, NOW)).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects the stripped-prefix key variant (only the full string is DocuSeal's key)", () => {
    const body = payload();
    expect(verifyDocusealSignature(body, signed(body, NOW_S, SECRET.slice("whsec_".length)), SECRET, NOW).ok).toBe(false);
  });

  it("rejects a body tampered after signing", () => {
    const body = payload();
    const tampered = Buffer.from(body.toString().replace('"id":101', '"id":102'));
    expect(verifyDocusealSignature(tampered, signed(body), SECRET, NOW)).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects a stale timestamp (> 300 s) even with a valid signature", () => {
    const body = payload();
    const ts = NOW_S - TOLERANCE_SECONDS - 1;
    expect(verifyDocusealSignature(body, signed(body, ts), SECRET, NOW)).toEqual({ ok: false, reason: "stale_timestamp" });
  });

  it("accepts exactly at the 300 s boundary", () => {
    const body = payload();
    expect(verifyDocusealSignature(body, signed(body, NOW_S - TOLERANCE_SECONDS), SECRET, NOW).ok).toBe(true);
  });

  it("rejects a future-skewed timestamp (> 300 s ahead)", () => {
    const body = payload();
    const ts = NOW_S + TOLERANCE_SECONDS + 1;
    expect(verifyDocusealSignature(body, signed(body, ts), SECRET, NOW)).toEqual({ ok: false, reason: "future_timestamp" });
  });

  it("rejects a replayed signature whose timestamp was altered", () => {
    const body = payload();
    const sig = computeSignature(body, SECRET, NOW_S - 1000);
    expect(verifyDocusealSignature(body, headers(`${NOW_S}.${sig}`), SECRET, NOW)).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects a missing header", () => {
    expect(verifyDocusealSignature(payload(), headers(undefined), SECRET, NOW)).toEqual({ ok: false, reason: "missing_signature" });
    expect(verifyDocusealSignature(payload(), headers(""), SECRET, NOW)).toEqual({ ok: false, reason: "missing_signature" });
  });

  it.each([
    ["no dot", "abcdef"],
    ["non-numeric timestamp", `abc.${"0".repeat(64)}`],
    ["short hex", `${NOW_S}.abcd`],
    ["non-hex signature", `${NOW_S}.${"z".repeat(64)}`],
    ["two signatures", `${NOW_S}.${"0".repeat(64)},${NOW_S}.${"0".repeat(64)}`],
    ["v1= scheme from other vendors", `t=${NOW_S},v1=${"0".repeat(64)}`],
  ])("rejects a malformed header (%s)", (_n, value) => {
    expect(verifyDocusealSignature(payload(), headers(value), SECRET, NOW)).toEqual({ ok: false, reason: "malformed_signature" });
  });

  it("fails closed when the secret is not configured", () => {
    const body = payload();
    expect(verifyDocusealSignature(body, signed(body, NOW_S, ""), "", NOW)).toEqual({ ok: false, reason: "not_configured" });
  });
});

describe("parseDocusealWebhook", () => {
  it("builds the dedup key event_type|data.id|payload timestamp (payloads carry no event id)", () => {
    const e = parseDocusealWebhook(payload());
    expect(e.dedupKey).toBe("form.completed|101|2026-12-03T11:59:58.123Z");
    expect(e.hint).toEqual({ envelopeId: "202", signerId: "101", externalId: "00000000-0000-4000-8000-000000000001" });
    expect(e.provider).toBe("docuseal");
  });

  it("gives the same key for a re-delivery of the same event, and a different key for a new event", () => {
    const a = parseDocusealWebhook(payload());
    const resend = parseDocusealWebhook(payload());
    const later = parseDocusealWebhook(payload({ timestamp: "2026-12-03T12:01:00.000Z" }));
    expect(resend.dedupKey).toBe(a.dedupKey);
    expect(later.dedupKey).not.toBe(a.dedupKey);
  });

  it("maps submission.* events with data.id as the envelope", () => {
    const e = parseDocusealWebhook(Buffer.from(JSON.stringify({ event_type: "submission.archived", timestamp: "2026-12-03T12:00:00Z", data: { id: 303 } })));
    expect(e.hint).toEqual({ envelopeId: "303", signerId: null, externalId: null });
  });

  it.each([
    ["not JSON", "not json"],
    ["missing data", JSON.stringify({ event_type: "form.viewed", timestamp: "t" })],
    ["missing data.id", JSON.stringify({ event_type: "form.viewed", timestamp: "t", data: {} })],
    ["missing timestamp", JSON.stringify({ event_type: "form.viewed", data: { id: 1 } })],
  ])("throws on a malformed payload (%s)", (_n, raw) => {
    expect(() => parseDocusealWebhook(Buffer.from(raw))).toThrow();
  });
});
