import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ResolvableRequest, ResolveRepo, TokenRow } from "@/esign/internal/resolve";

const fail = (what: string, code?: string): never => {
  throw new Error(`esign resolve ${what} failed: ${code ?? "unknown"}`);
};

/** ResolveRepo over the 0131 schema. Must be given a SERVICE-ROLE client. */
export function supabaseResolveRepo(db: SupabaseClient): ResolveRepo {
  return {
    async rateLimitHit(scope, subjectHash, windowSeconds, max) {
      const { data, error } = await db.rpc("esign_rate_limit_hit", { p_scope: scope, p_subject_hash: subjectHash, p_window_seconds: windowSeconds, p_max: max });
      if (error) fail("rate limit", error.code);
      return data === true;
    },

    async hasMarker(subjectHash) {
      // The subject already carries its window (resolve.ts), so existence is the whole test: no
      // comparison between this server's clock and the database's.
      const { data, error } = await db.from("esign_rate_limits").select("subject_hash").eq("scope", "token").eq("subject_hash", subjectHash).limit(1);
      if (error) fail("marker read", error.code);
      return (data ?? []).length > 0;
    },

    async findToken(tokenSha256): Promise<TokenRow | null> {
      const { data, error } = await db.from("esign_signing_tokens").select("org_id, request_id, expires_at, revoked_at").eq("token_sha256", tokenSha256).maybeSingle();
      if (error) fail("token read", error.code);
      if (!data) return null;
      const r = data as { org_id: string; request_id: string; expires_at: string; revoked_at: string | null };
      return { orgId: r.org_id, requestId: r.request_id, expiresAt: new Date(r.expires_at), revokedAt: r.revoked_at ? new Date(r.revoked_at) : null };
    },

    async loadRequest(orgId, requestId): Promise<ResolvableRequest | null> {
      const { data, error } = await db
        .from("esign_requests")
        .select("state, cin7_instance_id, sale_id, recipient_email, commercial_sha256, provider, provider_mode, recipient_source, provider_envelope_id, provider_signer_id, expires_at")
        .eq("id", requestId)
        .eq("org_id", orgId)
        .maybeSingle();
      if (error) fail("request read", error.code);
      if (!data) return null;
      const r = data as {
        state: string;
        cin7_instance_id: string;
        sale_id: string;
        recipient_email: string;
        commercial_sha256: string;
        provider: string;
        provider_mode: string;
        recipient_source: string;
        provider_envelope_id: string | null;
        provider_signer_id: string | null;
        expires_at: string;
      };
      return {
        state: r.state,
        instanceId: r.cin7_instance_id,
        saleId: r.sale_id,
        recipientEmail: r.recipient_email,
        commercialSha256: r.commercial_sha256,
        provider: r.provider,
        providerMode: r.provider_mode === "live" ? "live" : "test",
        recipientSource: r.recipient_source === "cin7_contact" ? "cin7_contact" : "manual",
        envelopeId: r.provider_envelope_id,
        signerId: r.provider_signer_id,
        expiresAt: new Date(r.expires_at),
      };
    },

    async orgDisplay(orgId) {
      const [settings, org] = await Promise.all([
        db.from("esign_org_settings").select("enabled, brand_primary, brand_primary_text").eq("org_id", orgId).maybeSingle(),
        db.from("organizations").select("name").eq("id", orgId).maybeSingle(),
      ]);
      if (settings.error) fail("settings read", settings.error.code);
      if (org.error) fail("org read", org.error.code);
      if (!settings.data || !org.data) return null;
      const s = settings.data as { enabled: boolean; brand_primary: string | null; brand_primary_text: string | null };
      return { enabled: s.enabled === true, orgName: String((org.data as { name: string }).name ?? ""), primary: s.brand_primary, primaryText: s.brand_primary_text };
    },

    async supersede(requestId, from) {
      const { data, error } = await db.from("esign_requests").update({ state: "superseded" }).eq("id", requestId).eq("state", from).select("id");
      if (error) fail("supersede", error.code);
      return (data ?? []).length === 1;
    },
  };
}
