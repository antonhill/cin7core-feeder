import { unstable_rethrow } from "next/navigation";
import { requireEsignAccess } from "@/esign/send/access";
import { downloadForOrg } from "@/esign/requests/server";
import { downloadHeaders } from "@/esign/requests/download";

// Private evidence download (design record §7, §8 T3/T18; PR8). Session-authenticated: this path
// stays behind the user-session middleware (only api/esign/internal/ is excluded). Every refusal
// that could reveal something (gate, wrong org, unknown request or kind, missing object) is the
// same bodiless 404.
export const dynamic = "force-dynamic";

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; kind: string }> }): Promise<Response> {
  let current;
  try {
    current = await requireEsignAccess("read");
  } catch (e) {
    unstable_rethrow(e);
    return notFound();
  }
  const { id, kind } = await ctx.params;
  try {
    const r = await downloadForOrg(current, id, kind);
    if (r.status === 200) return new Response(Buffer.from(r.bytes), { status: 200, headers: downloadHeaders(r.filename, r.bytes.byteLength) });
    if (r.status === 429) return new Response("Too many downloads. Try again in a few minutes.", { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "600" } });
    if (r.status === 500) return new Response("This file failed an integrity check and was not served.", { status: 500, headers: { "Cache-Control": "no-store" } });
    return notFound();
  } catch (e) {
    unstable_rethrow(e);
    console.error("[esign] download failed unexpectedly");
    return notFound();
  }
}
