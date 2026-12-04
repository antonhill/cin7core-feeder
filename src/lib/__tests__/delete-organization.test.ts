import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { deleteOrganizationById } from "@/lib/delete-organization";

type RpcResult = { data: unknown; error: { code?: string; message: string } | null };

/** A recording fake of the few Supabase calls deleteOrganizationById makes. */
function fakeDb(opts: {
  rpc?: RpcResult;
  logos?: string[];
  deleteError?: string;
  deleteHint?: string;
  esign?: Record<string, string[]>; // request folder -> file names
  esignListThrows?: boolean;
}) {
  const calls: string[] = [];
  const esign: Record<string, string[]> = Object.fromEntries(Object.entries(opts.esign ?? {}).map(([k, v]) => [k, [...v]]));
  const db = {
    rpc: async (fn: string, args: unknown) => {
      calls.push(`rpc:${fn}:${JSON.stringify(args)}`);
      return opts.rpc ?? { data: [], error: null };
    },
    storage: {
      from: (bucket: string) => ({
        list: async (prefix: string, o?: { limit?: number; offset?: number }) => {
          calls.push(`list:${bucket}:${prefix}`);
          if (bucket === "org-logos") return { data: (opts.logos ?? []).map((name) => ({ name })), error: null };
          if (opts.esignListThrows) throw new Error("bucket not found");
          const parts = prefix.split("/");
          const offset = o?.offset ?? 0;
          const limit = o?.limit ?? 100;
          // Like Supabase storage: a folder exists only while it still holds objects.
          if (parts.length === 1) {
            const live = Object.keys(esign).filter((k) => esign[k].length > 0);
            return { data: live.slice(offset, offset + limit).map((name) => ({ name })), error: null };
          }
          return { data: (esign[parts[1]] ?? []).slice(offset, offset + limit).map((name) => ({ name })), error: null };
        },
        remove: async (paths: string[]) => {
          calls.push(`remove:${bucket}:${paths.join(",")}`);
          for (const p of paths) {
            const [, folder, file] = p.split("/");
            if (esign[folder]) esign[folder] = esign[folder].filter((f) => f !== file);
          }
          return { data: null, error: null };
        },
      }),
    },
    from: (table: string) => ({
      delete: () => ({
        eq: async (col: string, val: string) => {
          calls.push(`delete:${table}:${col}=${val}`);
          return { error: opts.deleteError ? { message: opts.deleteError, hint: opts.deleteHint } : null };
        },
      }),
    }),
  };
  return { db: db as unknown as SupabaseClient, calls };
}

const ORG = "11111111-1111-1111-1111-111111111111";

describe("deleteOrganizationById — existing behaviour preserved", () => {
  it("deletes an org without e-sign rows exactly as before: logos first, then the org row", async () => {
    const { db, calls } = fakeDb({ logos: ["logo.png"] });
    await expect(deleteOrganizationById(db, ORG)).resolves.toEqual({ ok: true });
    const order = calls.filter((c) => !c.startsWith("rpc:") && !c.includes("esign-documents"));
    expect(order).toEqual([`list:org-logos:${ORG}`, `remove:org-logos:${ORG}/logo.png`, `delete:organizations:id=${ORG}`]);
  });

  it("proceeds when the e-sign migration is not applied (function not found)", async () => {
    const { db, calls } = fakeDb({ rpc: { data: null, error: { code: "PGRST202", message: "Could not find the function" } }, esignListThrows: true });
    await expect(deleteOrganizationById(db, ORG)).resolves.toEqual({ ok: true });
    expect(calls).toContain(`delete:organizations:id=${ORG}`);
  });

  it("still reports a database delete error as before", async () => {
    const { db } = fakeDb({ deleteError: "boom" });
    await expect(deleteOrganizationById(db, ORG)).resolves.toEqual({ ok: false, error: "boom" });
  });
});

describe("deleteOrganizationById — e-sign retention", () => {
  it("refuses a held org before ANY side effect (no logo removal, no row delete)", async () => {
    const { db, calls } = fakeDb({
      logos: ["logo.png"],
      rpc: { data: [{ request_id: "r1", evidence_retain_until: "2027-01-02T10:00:00+00:00", legal_hold: false }], error: null },
    });
    const res = await deleteOrganizationById(db, ORG);
    expect(res).toEqual({ ok: false, retained: true, error: "Signed e-sign evidence is retained until 2027-01-02, so nothing was deleted." });
    expect(calls).toEqual([`rpc:esign_org_retention_blockers:${JSON.stringify({ p_org_id: ORG })}`]);
  });

  it("names a legal hold and an indefinite hold", async () => {
    const legal = fakeDb({ rpc: { data: [{ request_id: "r1", evidence_retain_until: null, legal_hold: true }], error: null } });
    expect((await deleteOrganizationById(legal.db, ORG)).error).toBe("Signed e-sign evidence is under a legal hold, so nothing was deleted.");
    const live = fakeDb({ rpc: { data: [{ request_id: "r1", evidence_retain_until: "infinity", legal_hold: false }], error: null } });
    expect((await deleteOrganizationById(live.db, ORG)).error).toBe("Signed e-sign evidence is retained until further notice, so nothing was deleted.");
  });

  it("fails closed when the retention check itself errors", async () => {
    const { db, calls } = fakeDb({ logos: ["logo.png"], rpc: { data: null, error: { code: "57014", message: "statement timeout" } } });
    const res = await deleteOrganizationById(db, ORG);
    expect(res.ok).toBe(false);
    expect(res.retained).toBeUndefined();
    expect(calls.some((c) => c.startsWith("remove:") || c.startsWith("delete:"))).toBe(false);
  });

  it("removes the org's private e-sign objects after the row delete", async () => {
    const { db, calls } = fakeDb({ esign: { req1: ["original_pdf.pdf", "signed_pdf.pdf"] } });
    await expect(deleteOrganizationById(db, ORG)).resolves.toEqual({ ok: true });
    const del = calls.indexOf(`delete:organizations:id=${ORG}`);
    const rm = calls.indexOf(`remove:esign-documents:${ORG}/req1/original_pdf.pdf,${ORG}/req1/signed_pdf.pdf`);
    expect(del).toBeGreaterThan(-1);
    expect(rm).toBeGreaterThan(del);
  });

  it("still reports success when e-sign object removal fails (orphans are swept later)", async () => {
    const { db } = fakeDb({ esignListThrows: true });
    await expect(deleteOrganizationById(db, ORG)).resolves.toEqual({ ok: true });
  });

  it("reports the database backstop's retention refusal as retained (hold started after the pre-check)", async () => {
    const { db } = fakeDb({ deleteError: "esign_requests: signed e-sign evidence is retained until 2027-01-02", deleteHint: "esign_retention_hold" });
    await expect(deleteOrganizationById(db, ORG)).resolves.toEqual({ ok: false, retained: true, error: "Signed e-sign evidence is retained, so nothing was deleted." });
  });

  it("removes objects from every request folder when there are more than 100 (no skipped pages)", async () => {
    const many = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`req${String(i).padStart(3, "0")}`, ["signed_pdf.pdf"]]));
    const { db, calls } = fakeDb({ esign: many });
    await expect(deleteOrganizationById(db, ORG)).resolves.toEqual({ ok: true });
    expect(calls.filter((c) => c.startsWith("remove:esign-documents:")).length).toBe(250);
  });
});
