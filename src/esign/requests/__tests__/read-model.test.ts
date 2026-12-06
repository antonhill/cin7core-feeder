import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("@/supabase/server-session", () => ({ createSessionClient: async () => { throw new Error("tests pass a client"); } }));
vi.mock("@/supabase/server", () => ({ createServiceRoleClient: () => { throw new Error("tests pass a client"); } }));

import { getOrgRequest, listOrgRequests } from "@/esign/requests/server";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER = "99999999-9999-4999-8999-999999999999";
const RID = "22222222-2222-4222-8222-222222222222";
const current = { userId: "u1", orgId: ORG, email: null };

/** A query-builder fake that records every filter and returns rows matching the eq filters. */
function fakeDb(tables: Record<string, Record<string, unknown>[]>) {
  const filters: Array<{ table: string; col: string; val: unknown }> = [];
  const from = (table: string) => {
    const eqs: [string, unknown][] = [];
    const rows = () => (tables[table] ?? []).filter((r) => eqs.every(([c, v]) => r[c] === v));
    const b = {
      select: () => b,
      eq: (c: string, v: unknown) => (filters.push({ table, col: c, val: v }), eqs.push([c, v]), b),
      order: () => b,
      limit: async () => ({ data: rows(), error: null }),
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (res: (v: unknown) => unknown) => res({ data: rows(), error: null }),
    };
    return b;
  };
  return { client: { from } as unknown as SupabaseClient, filters };
}

const row = (org: string) => ({
  id: RID, org_id: org, order_number: "SO-1", sale_id: "s", state: "sent", recipient_email: "testing@sparkconsulting.co.za", recipient_name: null,
  recipient_source: "manual", pdf_source: "upload", provider_mode: "test", created_at: "2026-12-04T10:00:00Z", sent_at: null, completed_at: null,
  terminal_at: null, expires_at: "2026-12-11T10:00:00Z", late_completion_flag: false, upload_reason: "r", commercial_sha256: "c", original_pdf_sha256: "o",
  evidence_retain_until: null, legal_hold: false,
});

describe("request read model (cross-org isolation)", () => {
  it("the list always filters by the caller's org, even on a client that could see more", async () => {
    const d = fakeDb({ esign_requests: [row(ORG), { ...row(OTHER), id: "33333333-3333-4333-8333-333333333333" }] });
    const list = await listOrgRequests(current, d.client);
    expect(list.map((r) => r.id)).toEqual([RID]);
    expect(d.filters).toContainEqual({ table: "esign_requests", col: "org_id", val: ORG });
  });

  it("another org's request id is null, and its documents are never listed", async () => {
    const d = fakeDb({ esign_requests: [row(OTHER)], esign_documents: [{ org_id: OTHER, request_id: RID, kind: "signed_pdf" }] });
    expect(await getOrgRequest(current, RID, d.client)).toBeNull();
    expect(d.filters.some((f) => f.table === "esign_documents")).toBe(false);
  });

  it("the detail lists only the org's own documents, in a fixed order", async () => {
    const d = fakeDb({
      esign_requests: [row(ORG)],
      esign_documents: [
        { org_id: ORG, request_id: RID, kind: "audit_log", sha256: "a", byte_size: 10, signature_valid: null, created_at: "t" },
        { org_id: ORG, request_id: RID, kind: "original_pdf", sha256: "o", byte_size: 10, signature_valid: null, created_at: "t" },
        { org_id: OTHER, request_id: RID, kind: "signed_pdf", sha256: "x", byte_size: 10, signature_valid: true, created_at: "t" },
      ],
    });
    const r = await getOrgRequest(current, RID, d.client);
    expect(r?.documents.map((x) => x.kind)).toEqual(["original_pdf", "audit_log"]);
    expect(d.filters).toContainEqual({ table: "esign_documents", col: "org_id", val: ORG });
  });
});
