import "server-only";
import { handleResolve } from "@/esign/internal/handler";
import { buildHandlerDeps } from "@/esign/internal/server";

// Internal API for the separately deployed signing app (design record §9.2a). Not a browser
// route: excluded from the user-session middleware and authenticated only by SA-2 request
// signing. See src/esign/internal/handler.ts for the refusal order.
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  try {
    return await handleResolve(req, buildHandlerDeps());
  } catch (e) {
    // e.g. the nonce store is unreachable: nothing is resolved, nothing is revealed.
    console.error("[esign] resolve unavailable", e instanceof Error ? e.message.slice(0, 120) : "unknown");
    return new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
