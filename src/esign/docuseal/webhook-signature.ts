import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { ProviderEvent, WebhookVerification } from "../provider";
import { docusealWebhookSchema } from "./types";

/**
 * DocuSeal webhook authentication (design §3.2, §5.3, T4).
 *
 * Header: `X-Docuseal-Signature: <unix seconds>.<hex HMAC-SHA256(key, "<ts>.<raw body>")>` where
 * the key is the FULL `whsec_...` string as UTF-8 (VERIFIED in Phase 0 against a genuine test-mode
 * delivery; the stripped and base64-decoded variants did not match). 300 s tolerance either way,
 * constant-time comparison. Pure: no I/O, no logging.
 */

export const SIGNATURE_HEADER = "x-docuseal-signature";
export const TOLERANCE_SECONDS = 300;

const HEADER_RE = /^(\d{9,12})\.([0-9a-f]{64})$/i;

export function computeSignature(rawBody: Buffer, secret: string, timestamp: number): string {
  return createHmac("sha256", Buffer.from(secret, "utf8")).update(Buffer.concat([Buffer.from(`${timestamp}.`, "utf8"), rawBody])).digest("hex");
}

export function verifyDocusealSignature(rawBody: Buffer, headers: Headers, secret: string, now: Date): WebhookVerification {
  if (!secret || !secret.startsWith("whsec_")) return { ok: false, reason: "not_configured" };
  const header = headers.get(SIGNATURE_HEADER);
  if (header === null || header.trim() === "") return { ok: false, reason: "missing_signature" };
  const m = HEADER_RE.exec(header.trim());
  if (!m) return { ok: false, reason: "malformed_signature" };
  const ts = Number(m[1]);
  const given = Buffer.from(m[2], "hex");
  const expected = Buffer.from(computeSignature(rawBody, secret, ts), "hex");
  // Signature first, so an attacker learns nothing about the window from an unsigned request.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: "signature_mismatch" };
  const nowS = Math.floor(now.getTime() / 1000);
  if (ts < nowS - TOLERANCE_SECONDS) return { ok: false, reason: "stale_timestamp" };
  if (ts > nowS + TOLERANCE_SECONDS) return { ok: false, reason: "future_timestamp" };
  return { ok: true, timestamp: ts };
}

/**
 * Parses a VERIFIED webhook body. DocuSeal payloads carry no event id, so the dedup key is
 * `event_type|data.id|payload timestamp` (VERIFIED to collapse DocuSeal's manual Resend).
 * Form events carry the submitter as `data.id` and the submission as `data.submission.id`;
 * submission events carry the submission as `data.id`.
 */
export function parseDocusealWebhook(rawBody: Buffer): ProviderEvent {
  let json: unknown;
  try {
    json = JSON.parse(rawBody.toString("utf8"));
  } catch {
    throw new Error("DocuSeal webhook body is not JSON");
  }
  const parsed = docusealWebhookSchema.safeParse(json);
  if (!parsed.success) throw new Error("DocuSeal webhook body has an unexpected shape");
  const p = parsed.data;
  const dataId = String(p.data.id);
  const isForm = p.event_type.startsWith("form.");
  const isSubmission = p.event_type.startsWith("submission.");
  const envelopeId = isSubmission ? dataId : p.data.submission?.id != null ? String(p.data.submission.id) : p.data.submission_id != null ? String(p.data.submission_id) : null;
  return {
    provider: "docuseal",
    providerType: p.event_type,
    dedupKey: `${p.event_type}|${dataId}|${p.timestamp}`,
    hint: {
      envelopeId,
      signerId: isForm ? dataId : null,
      externalId: isForm && typeof p.data.external_id === "string" ? p.data.external_id : null,
    },
  };
}
