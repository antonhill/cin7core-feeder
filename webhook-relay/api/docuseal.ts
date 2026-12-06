import { readConfig, relay } from "../lib/relay.js";

// POST /api/docuseal: the URL configured as the DocuSeal sandbox webhook.
export async function POST(request: Request): Promise<Response> {
  const res = await relay(request, readConfig({ RELAY_TOOLBOX_ORIGIN: process.env.RELAY_TOOLBOX_ORIGIN, RELAY_TOOLBOX_BYPASS: process.env.RELAY_TOOLBOX_BYPASS }));
  console.log(`[relay] status=${res.status}`); // status only: never body, signature or bypass
  return res;
}

export async function GET(): Promise<Response> {
  return new Response(null, { status: 405, headers: { "cache-control": "no-store" } });
}
