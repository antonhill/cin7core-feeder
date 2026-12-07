import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseEsignSendRepo } from "@/esign/send/repo";
import type { ClaimRow } from "@/esign/send/flow";

type Res = { data: unknown; error: { code?: string; message: string; details?: string } | null };

function fakeDb(results: Record<string, Res>) {
  const calls: string[] = [];
  const chain = (label: string): Record<string, unknown> => {
    const c: Record<string, unknown> = {};
    for (const m of ["select", "eq"]) c[m] = (...a: unknown[]) => { calls.push(`${label}.${m}(${a.map(String).join(",")})`); return c; };
    c.single = async () => results[label];
    c.then = (r: (v: Res) => unknown) => r(results[label]);
    return c;
  };
  const db = {
    from: (t: string) => ({
      insert: (row: unknown) => { calls.push(`${t}.insert(${JSON.stringify(row)})`); return chain(`${t}.insert`); },
      update: (patch: unknown) => { calls.push(`${t}.update(${JSON.stringify(patch)})`); return chain(`${t}.update`); },
    }),
    storage: { from: (b: string) => ({ upload: async (p: string, _b: unknown, o: unknown) => { calls.push(`upload:${b}:${p}:${JSON.stringify(o)}`); return results.upload ?? { data: {}, error: null }; } }) },
  };
  return { db: db as unknown as SupabaseClient, calls };
}

const row = { orgId: "o", instanceId: "i", saleId: "s", orderNumber: "SO-1", provider: "docuseal", providerMode: "test", recipientEmail: "a@b.co", recipientName: null, recipientSource: "manual", pdfSource: "upload", uploadReason: "why", snapshot: {}, commercialSha256: "a".repeat(64), originalPdfSha256: "b".repeat(64), matcherReport: {}, expiresAt: new Date("2026-12-10T00:00:00Z"), createdBy: "u" } as unknown as ClaimRow;

describe("supabaseEsignSendRepo", () => {
  it("claim maps the active-sale unique index to a conflict and other errors to a throw", async () => {
    const conflict = fakeDb({ "esign_requests.insert": { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "esign_requests_one_active_per_sale"' } } });
    await expect(supabaseEsignSendRepo(conflict.db).claim(row)).resolves.toEqual({ ok: false, reason: "active_request_exists" });
    const other = fakeDb({ "esign_requests.insert": { data: null, error: { code: "23514", message: "check violation" } } });
    await expect(supabaseEsignSendRepo(other.db).claim(row)).rejects.toThrow("esign claim failed: 23514");
    const ok = fakeDb({ "esign_requests.insert": { data: { id: "req-1" }, error: null } });
    await expect(supabaseEsignSendRepo(ok.db).claim(row)).resolves.toEqual({ ok: true, requestId: "req-1" });
    expect(ok.calls[0]).toContain('"provider_mode":"test"');
  });

  it("transition is a compare-and-set on the current state", async () => {
    const won = fakeDb({ "esign_requests.update": { data: [{ id: "r" }], error: null } });
    await expect(supabaseEsignSendRepo(won.db).transition("r", "claimed", "sent", { envelopeId: "e", signerId: "s" })).resolves.toBe(true);
    expect(won.calls).toEqual([
      'esign_requests.update({"state":"sent","provider_envelope_id":"e","provider_signer_id":"s"})',
      "esign_requests.update.eq(id,r)",
      "esign_requests.update.eq(state,claimed)",
      "esign_requests.update.select(id)",
    ]);
    const lost = fakeDb({ "esign_requests.update": { data: [], error: null } });
    await expect(supabaseEsignSendRepo(lost.db).transition("r", "claimed", "sent")).resolves.toBe(false);
  });

  it("stores the original PDF with upsert disabled at the canonical path", async () => {
    const f = fakeDb({ "esign_documents.insert": { data: null, error: null } });
    await supabaseEsignSendRepo(f.db).storeOriginalPdf("o", "r", new Uint8Array([1, 2, 3]), "c".repeat(64));
    expect(f.calls[0]).toBe('upload:esign-documents:o/r/original_pdf.pdf:{"contentType":"application/pdf","upsert":false}');
    expect(f.calls[1]).toContain('"kind":"original_pdf"');
    expect(f.calls[1]).toContain('"byte_size":3');
  });
});
