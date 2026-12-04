import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

// PR9: the off-site evidence backup copies only verified evidence and flags tampering.
type Run = (env: Record<string, string | undefined>, f: typeof fetch, log: (s: string) => void) => Promise<{ code: number; error?: string; counts?: { rows: number; copied: number; mismatched: number; watermark: string } }>;
const load = async () => (await import("../../../scripts/esign-evidence-backup.mjs")) as unknown as { runBackup: Run };

const ORG = "11111111-1111-4111-8111-111111111111";
const R1 = "44444444-4444-4444-8444-444444444441";
const R2 = "44444444-4444-4444-8444-444444444442";
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const KEY = "service-role-key-synthetic-0123456789";

function source(objects: Record<string, Buffer>, rows: { storage_path: string; sha256: string; byte_size: number; created_at: string }[]) {
  const calls: { url: string; auth: string | null }[] = [];
  const f = (async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, auth: init?.headers?.authorization ?? null });
    if (url.includes("/rest/v1/esign_documents")) {
      const off = Number(new URL(url).searchParams.get("offset") ?? 0);
      return new Response(JSON.stringify(rows.slice(off, off + 500)), { status: 200 });
    }
    const m = url.match(/\/storage\/v1\/object\/esign-documents\/(.+)$/);
    if (m && objects[m[1]]) return new Response(new Uint8Array(objects[m[1]]), { status: 200 });
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("esign evidence backup (off-site copy, step 1)", () => {
  const a = Buffer.from("%PDF-signed-1");
  const b = Buffer.from("%PDF-audit-1");
  const pa = `${ORG}/${R1}/signed_pdf.pdf`;
  const pb = `${ORG}/${R1}/audit_log.pdf`;
  const rows = [
    { storage_path: pa, sha256: sha(a), byte_size: a.length, created_at: "2026-12-04T18:52:19Z" },
    { storage_path: pb, sha256: sha(b), byte_size: b.length, created_at: "2026-12-04T18:52:20Z" },
  ];

  it("copies every verified object, writes a sha256sum manifest that verifies, and advances the watermark", async () => {
    const { runBackup } = await load();
    const dir = mkdtempSync(join(tmpdir(), "esign-bk-"));
    const { f, calls } = source({ [pa]: a, [pb]: b }, rows);
    const logs: string[] = [];
    const r = await runBackup({ SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: KEY, BACKUP_DIR: dir }, f, (s) => logs.push(s));
    expect(r.code).toBe(0);
    expect(r.counts).toMatchObject({ rows: 2, copied: 2, mismatched: 0, watermark: "2026-12-04T18:52:20Z" });
    expect(readFileSync(join(dir, pa))).toEqual(a);
    // the manifest is directly checkable with the standard tool (restore drill)
    expect(execFileSync("shasum", ["-a", "256", "-c", "MANIFEST.sha256"], { cwd: dir }).toString()).toMatch(/OK/);
    expect(calls.every((c) => c.auth === `Bearer ${KEY}`)).toBe(true);
    expect(logs.join("\n")).not.toContain(KEY);
  });

  it("a tampered or truncated object is NOT copied and the run fails with the integrity alert code", async () => {
    const { runBackup } = await load();
    const dir = mkdtempSync(join(tmpdir(), "esign-bk-"));
    const { f } = source({ [pa]: Buffer.from("%PDF-tampered"), [pb]: b.subarray(0, 3) }, rows);
    const logs: string[] = [];
    const r = await runBackup({ SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: KEY, BACKUP_DIR: dir }, f, (s) => logs.push(s));
    expect(r.code).toBe(4);
    expect(r.counts).toMatchObject({ copied: 0, mismatched: 2 });
    expect(existsSync(join(dir, pa))).toBe(false);
    expect(logs.filter((l) => l.startsWith("MISMATCH"))).toHaveLength(2);
  });

  it("an unexpected storage path (e.g. traversal) is never written", async () => {
    const { runBackup } = await load();
    const dir = mkdtempSync(join(tmpdir(), "esign-bk-"));
    const evil = { storage_path: `../../etc/${R2}/signed_pdf.pdf`, sha256: sha(a), byte_size: a.length, created_at: "2026-12-04T19:00:00Z" };
    const { f } = source({ [evil.storage_path]: a }, [evil]);
    const r = await runBackup({ SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: KEY, BACKUP_DIR: dir }, f, () => undefined);
    expect(r.code).toBe(4);
    expect(r.counts?.copied).toBe(0);
  });

  it("fails closed on missing settings (2) and an unreachable source (3)", async () => {
    const { runBackup } = await load();
    const dir = mkdtempSync(join(tmpdir(), "esign-bk-"));
    expect((await runBackup({ SUPABASE_URL: "http://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: KEY, BACKUP_DIR: dir }, fetch, () => undefined)).code).toBe(2);
    expect((await runBackup({ SUPABASE_URL: "https://x.supabase.co", BACKUP_DIR: dir }, fetch, () => undefined)).code).toBe(2);
    const down = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;
    expect((await runBackup({ SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: KEY, BACKUP_DIR: dir }, down, () => undefined)).code).toBe(3);
  });

  it("pages through more than one page of rows", async () => {
    const { runBackup } = await load();
    const dir = mkdtempSync(join(tmpdir(), "esign-bk-"));
    const many = Array.from({ length: 501 }, (_, i) => {
      const id = `44444444-4444-4444-8444-${String(i).padStart(12, "0")}`;
      return { storage_path: `${ORG}/${id}/original_pdf.pdf`, sha256: sha(a), byte_size: a.length, created_at: `2026-12-04T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z` };
    });
    const objs = Object.fromEntries(many.map((m) => [m.storage_path, a]));
    const { f } = source(objs, many);
    const r = await runBackup({ SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: KEY, BACKUP_DIR: dir }, f, () => undefined);
    expect(r.counts?.copied).toBe(501);
  });
});
