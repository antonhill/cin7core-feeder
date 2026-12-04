import "server-only";
// Production wiring for the internal resolve endpoint (design record §5.2, SA-4).
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceRoleClient } from "@/supabase/server";
import { loadCin7Credentials } from "@/cin7/load-credentials";
import { fetchSaleDetail } from "@/cin7/sales";
import { createSigningProvider } from "@/esign/registry";
import { validateQuote } from "@/esign/quote/validate";
import { commercialHash } from "@/esign/quote/canonical-hash";
import { readEsignConfig } from "@/esign/send/config";
import { supabaseResolveRepo } from "@/esign/internal/repo";
import { resolveSigningToken, type ResolveDeps } from "@/esign/internal/resolve";
import type { HandlerDeps } from "@/esign/internal/handler";

export function buildResolveDeps(db: SupabaseClient, env: Record<string, string | undefined>): ResolveDeps {
  return {
    config: readEsignConfig(env),
    repo: supabaseResolveRepo(db),
    provider: createSigningProvider("docuseal", env),
    async cin7GetSale(orgId, instanceId, saleId) {
      return fetchSaleDetail(await loadCin7Credentials(db, orgId, instanceId), saleId);
    },
    validate: validateQuote,
    commercialHash,
    now: () => new Date(),
  };
}

export function buildHandlerDeps(env: Record<string, string | undefined> = process.env): HandlerDeps {
  // Created only when first needed, i.e. after the kill switch and the signature checks.
  let client: SupabaseClient | null = null;
  const db = () => (client ??= createServiceRoleClient());
  return {
    env,
    nowSeconds: () => Math.floor(Date.now() / 1000),
    async insertNonce(keyId, nonce) {
      const { error } = await db().from("esign_internal_nonces").insert({ key_id: keyId, nonce });
      if (!error) return true;
      if (error.code === "23505") return false;
      throw new Error(`esign nonce insert failed: ${error.code ?? "unknown"}`);
    },
    async resolve(input, keyId) {
      // Built per call so an unconfigured provider is a refusal, not a module-load failure.
      return resolveSigningToken(buildResolveDeps(db(), env), input, keyId);
    },
    log(fields) {
      console.info("[esign] resolve", fields);
    },
  };
}
