import "server-only";
// What the portal's server entry points use to reach the database. Default ("service"): exactly the previous behaviour. With NEWQUIP_PORTAL_DB_MODE=rpc the link, quotation and response
// operations go through the token-verified functions of migration 0147 with the PUBLIC anon key; the service-role client is then created ONLY where a stored file must be read
// (the PDF route), and any other use of it throws.
import { createServiceRoleClient } from "@/supabase/server";
import { noteStoreFailure } from "./store";
import { createPortalRpcClient, portalDbMode, rpcSource, type PortalSource } from "./source";

type Db = ReturnType<typeof createServiceRoleClient>;
const denied = new Proxy({}, { get() { throw new Error("The service-role client is not available to this portal operation (NEWQUIP_PORTAL_DB_MODE=rpc)."); } }) as Db;

export function portalAccess(opts: { needsStorage?: boolean } = {}, env: Readonly<Record<string, string | undefined>> = process.env): { db: Db; src: PortalSource | undefined } {
  if (portalDbMode(env) !== "rpc") return { db: createServiceRoleClient(), src: undefined };
  return { db: opts.needsStorage ? createServiceRoleClient() : denied, src: rpcSource(createPortalRpcClient(env), noteStoreFailure) };
}
