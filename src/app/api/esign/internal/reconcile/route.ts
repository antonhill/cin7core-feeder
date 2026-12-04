import "server-only";
import { handleReconcile } from "@/esign/poller/handler";
import { buildReconcileHandlerDeps } from "@/esign/poller/server";

// Signed, parameterless reconciliation run (design record §5.4). See src/esign/poller/handler.ts.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request): Promise<Response> {
  try {
    return await handleReconcile(req, buildReconcileHandlerDeps());
  } catch (e) {
    console.error("[esign] reconcile unavailable", e instanceof Error && /failed: [A-Za-z0-9_]+$/.test(e.message) ? e.message : "unexpected");
    return new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
