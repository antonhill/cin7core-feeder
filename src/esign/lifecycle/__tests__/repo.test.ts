import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { MAX_EVIDENCE_BYTES, supabaseLifecycleLookups, supabaseLifecycleRepo } from "@/esign/lifecycle/repo";
import type { LifecycleRequest } from "@/esign/lifecycle/apply";

const ORG = "11111111-1111-4111-8111-111111111111";
const REQ = "44444444-4444-4444-8444-444444444444";
const req = { id: REQ, orgId: ORG } as LifecycleRequest;
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const PDF = new Uint8Array(Buffer.from("%PDF-evidence"));

type State = {
  docs: Record<string, string>; // kind -> sha256
  objects: Record<string, Uint8Array>; // path -> bytes
  insertError?: { code: string };
  insertRaceSha?: string; // simulate a concurrent insert: row appears with this sha on 23505
  updates: Array<{ table: string; patch: Record<string, unknown>; filters: string[] }>;
};

function fakeDb(st: State) {
  return {
    from(table: string) {
      const filters: string[] = [];
      let patch: Record<string, unknown> | null = null;
      let kind = "";
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => {
          filters.push(`${c}=${v}`);
          if (c === "kind") kind = String(v);
          return q;
        },
        neq: (c: string, v: unknown) => (filters.push(`${c}!=${v}`), q),
        limit: () => q,
        maybeSingle: async () => {
          const s = st.docs[kind];
          return { data: s ? { sha256: s } : null, error: null };
        },
        insert: async (row: Record<string, unknown>) => {
          if (st.insertError) {
            if (st.insertRaceSha) st.docs[String(row.kind)] = st.insertRaceSha;
            return { error: st.insertError };
          }
          st.docs[String(row.kind)] = String(row.sha256);
          st.updates.push({ table, patch: row, filters: ["insert"] });
          return { error: null };
        },
        update: (p: Record<string, unknown>) => ((patch = p), q),
        then: (resolve: (v: unknown) => void) => {
          st.updates.push({ table, patch: patch ?? {}, filters: [...filters] });
          resolve({ data: [{ id: REQ }], error: null });
        },
      };
      return q;
    },
    storage: {
      from: () => ({
        upload: async (path: string, bytes: Uint8Array, opts: { upsert: boolean }) => {
          expect(opts.upsert).toBe(false);
          if (st.objects[path]) return { error: { message: "The resource already exists" } };
          st.objects[path] = bytes;
          return { error: null };
        },
        download: async (path: string) => (st.objects[path] ? { data: new Blob([Buffer.from(st.objects[path])]), error: null } : { data: null, error: { message: "not found" } }),
      }),
    },
  } as never;
}

const fresh = (): State => ({ docs: {}, objects: {}, updates: [] });

describe("storeEvidence", () => {
  it("stores the object (no upsert) at the path the 0131 check requires, then the row", async () => {
    const st = fresh();
    expect(await supabaseLifecycleRepo(fakeDb(st)).storeEvidence(req, "signed_pdf", PDF, sha(PDF), true)).toBe("stored");
    expect(Object.keys(st.objects)).toEqual([`${ORG}/${REQ}/signed_pdf.pdf`]);
    expect(st.updates[0].patch).toMatchObject({ kind: "signed_pdf", storage_path: `${ORG}/${REQ}/signed_pdf.pdf`, sha256: sha(PDF), byte_size: PDF.byteLength, signature_valid: true });
  });

  it("audit logs carry no signature_valid (the 0131 check)", async () => {
    const st = fresh();
    await supabaseLifecycleRepo(fakeDb(st)).storeEvidence(req, "audit_log", PDF, sha(PDF), null);
    expect(st.updates[0].patch.signature_valid).toBeNull();
  });

  it("re-processing: an existing row with the same hash is fine; a different hash is reported, nothing replaced", async () => {
    const same = fresh();
    same.docs.signed_pdf = sha(PDF);
    expect(await supabaseLifecycleRepo(fakeDb(same)).storeEvidence(req, "signed_pdf", PDF, sha(PDF), true)).toBe("exists_same");
    const diff = fresh();
    diff.docs.signed_pdf = "e".repeat(64);
    expect(await supabaseLifecycleRepo(fakeDb(diff)).storeEvidence(req, "signed_pdf", PDF, sha(PDF), true)).toBe("exists_different");
    expect(Object.keys(diff.objects)).toEqual([]);
  });

  it("an object left without a row (a previous attempt died) is adopted only if its bytes hash the same", async () => {
    const same = fresh();
    same.objects[`${ORG}/${REQ}/signed_pdf.pdf`] = PDF;
    expect(await supabaseLifecycleRepo(fakeDb(same)).storeEvidence(req, "signed_pdf", PDF, sha(PDF), true)).toBe("stored");
    const diff = fresh();
    diff.objects[`${ORG}/${REQ}/signed_pdf.pdf`] = new Uint8Array(Buffer.from("%PDF-other"));
    expect(await supabaseLifecycleRepo(fakeDb(diff)).storeEvidence(req, "signed_pdf", PDF, sha(PDF), true)).toBe("exists_different");
    expect(diff.docs.signed_pdf).toBeUndefined();
  });

  it("an upload error with no object behind it is transient (throws, the caller retries)", async () => {
    const st = fresh();
    const db = fakeDb(st) as unknown as { storage: { from: () => { upload: unknown; download: unknown } } };
    const bucket = db.storage.from();
    (db.storage as { from: () => unknown }).from = () => ({ ...bucket, upload: async () => ({ error: { message: "503" } }) });
    await expect(supabaseLifecycleRepo(db as never).storeEvidence(req, "signed_pdf", PDF, sha(PDF), true)).rejects.toThrow(/evidence upload failed/);
  });

  it("a concurrent insert (23505) is compared with what the other process stored", async () => {
    const same = fresh();
    same.insertError = { code: "23505" };
    same.insertRaceSha = sha(PDF);
    expect(await supabaseLifecycleRepo(fakeDb(same)).storeEvidence(req, "signed_pdf", PDF, sha(PDF), true)).toBe("exists_same");
    const diff = fresh();
    diff.insertError = { code: "23505" };
    diff.insertRaceSha = "e".repeat(64);
    expect(await supabaseLifecycleRepo(fakeDb(diff)).storeEvidence(req, "signed_pdf", PDF, sha(PDF), true)).toBe("exists_different");
  });

  it("empty or over-limit evidence is definite (unstorable), never uploaded", async () => {
    const st = fresh();
    expect(await supabaseLifecycleRepo(fakeDb(st)).storeEvidence(req, "signed_pdf", new Uint8Array(0), sha(""), true)).toBe("unstorable");
    expect(await supabaseLifecycleRepo(fakeDb(st)).storeEvidence(req, "signed_pdf", new Uint8Array(MAX_EVIDENCE_BYTES + 1), "f".repeat(64), true)).toBe("unstorable");
    expect(Object.keys(st.objects)).toEqual([]);
  });
});

describe("state writes", () => {
  it("transition is a compare-and-set on the current state", async () => {
    const st = fresh();
    await supabaseLifecycleRepo(fakeDb(st)).transition(REQ, "sent", "viewed");
    expect(st.updates.at(-1)).toMatchObject({ table: "esign_requests", patch: { state: "viewed" }, filters: [`id=${REQ}`, "state=sent"] });
  });

  it("the late flag never touches an accepted or already-flagged request", async () => {
    const st = fresh();
    await supabaseLifecycleRepo(fakeDb(st)).flagLate(REQ);
    expect(st.updates.at(-1)).toMatchObject({ patch: { late_completion_flag: true }, filters: [`id=${REQ}`, "state!=accepted", "late_completion_flag=false"] });
  });

  it("an envelope id that matches more than one request maps to none", async () => {
    const db = {
      from: () => {
        const q: Record<string, unknown> = { select: () => q, eq: () => q, limit: async () => ({ data: [{}, {}], error: null }) };
        return q;
      },
    } as never;
    expect(await supabaseLifecycleLookups(db).byEnvelopeId("docuseal", "123")).toBeNull();
  });
});
