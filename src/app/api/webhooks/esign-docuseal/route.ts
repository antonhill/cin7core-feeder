import "server-only";
import { handleWebhook } from "@/esign/webhook/handler";
import { buildWebhookDeps } from "@/esign/webhook/server";

// DocuSeal webhook for the e-sign pilot (design record §5.3). Under api/webhooks/, which the
// user-session middleware already excludes; authenticated only by the provider's HMAC signature.
export const dynamic = "force-dynamic";
// Synchronous processing (provider re-read, two PDF downloads, signature check, uploads, Cin7 GET).
export const maxDuration = 60;

export async function POST(req: Request): Promise<Response> {
  try {
    return await handleWebhook(req, buildWebhookDeps());
  } catch (e) {
    console.error("[esign] webhook unavailable", e instanceof Error && /failed: [A-Za-z0-9_]+$/.test(e.message) ? e.message : "unexpected");
    return new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
