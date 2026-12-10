import "server-only";
// What the portal's server entry points use to reach the database. Default ("service"): exactly the previous behaviour. With NEWQUIP_PORTAL_DB_MODE=rpc the link, quotation and response
// operations, AND the PDF read, go through the token-verified functions of migrations 0147 and 0148 with the PUBLIC anon key. The service-role client is never created in this mode,
// and any use of it throws.
import { createServiceRoleClient } from "@/supabase/server";
import { noteStoreFailure } from "./store";
import { createPortalRpcClient, portalDbMode, rpcSource, type PortalSource } from "./source";

type Db = ReturnType<typeof createServiceRoleClient>;
const denied = new Proxy({}, { get() { throw new Error("The service-role client is not available to this portal operation (NEWQUIP_PORTAL_DB_MODE=rpc)."); } }) as Db;

export function portalAccess(_opts: { needsStorage?: boolean } = {}, env: Readonly<Record<string, string | undefined>> = process.env): { db: Db; src: PortalSource | undefined } {
  if (portalDbMode(env) !== "rpc") return { db: createServiceRoleClient(), src: undefined };
  return { db: denied, src: rpcSource(createPortalRpcClient(env), noteStoreFailure) };
}
