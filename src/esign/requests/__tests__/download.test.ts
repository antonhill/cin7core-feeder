import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { downloadEvidence, downloadHeaders, evidenceFilename, type DocumentRecord, type DownloadDeps } from "@/esign/requests/download";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER = "99999999-9999-4999-8999-999999999999";
const RID = "22222222-2222-4222-8222-222222222222";
const BYTES = new TextEncoder().encode("%PDF-1.7 signed evidence");
const SHA = createHash("sha256").update(BYTES).digest("hex");

function harness(over: { docs?: Record<string, DocumentRecord & { orgId: string; requestId: string; kind: string }>; object?: Uint8Array | null; allow?: boolean } = {}) {
  const calls: string[] = [];
  const docs = over.docs ?? {
    a: { orgId: ORG, requestId: RID, kind: "signed_pdf", storagePath: `${ORG}/${RID}/signed_pdf.pdf`, sha256: SHA, byteSize: BYTES.byteLength, orderNumber: "SO-00785", providerMode: "test" },
  };
  const deps: DownloadDeps = {
    async findDocument(orgId, requestId, kind) {
      calls.push(`find:${orgId}:${requestId}:${kind}`);
      const d = Object.values(docs).find((x) => x.orgId === orgId && x.requestId === requestId && x.kind === kind);
      return d ? { storagePath: d.storagePath, sha256: d.sha256, byteSize: d.byteSize, orderNumber: d.orderNumber, providerMode: d.providerMode } : null;
    },
    async fetchObject(path) {
      calls.push(`fetch:${path}`);
      return over.object === undefined ? BYTES : over.object;
    },
    sha256: (b) => createHash("sha256").update(b).digest("hex"),
    allow: async (u) => {
      calls.push(`allow:${u}`);
      return over.allow ?? true;
    },
    log: () => {},
  };
  return { deps, calls };
}

const input = { orgId: ORG, userId: "u1", requestId: RID, kind: "signed_pdf" };

describe("downloadEvidence", () => {
  it("serves the org's own evidence after the throttle, an org-scoped lookup and a hash check", async () => {
    const h = harness();
    const r = await downloadEvidence(h.deps, input);
    expect(r).toEqual({ status: 200, bytes: BYTES, filename: "esign-SO-00785-signed-pdf-TEST.pdf" });
    expect(h.calls).toEqual(["allow:u1", `find:${ORG}:${RID}:signed_pdf`, `fetch:${ORG}/${RID}/signed_pdf.pdf`]);
  });

  it("cross-org: org B asking for org A's request id finds nothing and never reads the bucket", async () => {
    const h = harness();
    expect(await downloadEvidence(h.deps, { ...input, orgId: OTHER })).toEqual({ status: 404 });
    expect(h.calls.some((c) => c.startsWith("fetch"))).toBe(false);
  });

  it("a stored path that is not {org}/{request}/{kind}.pdf is refused before the bucket read", async () => {
    const h = harness({ docs: { a: { orgId: ORG, requestId: RID, kind: "signed_pdf", storagePath: `${OTHER}/${RID}/signed_pdf.pdf`, sha256: SHA, byteSize: BYTES.byteLength, orderNumber: "SO-1", providerMode: "test" } } });
    expect(await downloadEvidence(h.deps, input)).toEqual({ status: 404 });
    expect(h.calls.some((c) => c.startsWith("fetch"))).toBe(false);
  });

  it.each([["../etc/passwd"], ["original"], ["signed_pdf.pdf"], [""], ["SIGNED_PDF"]])("an unknown kind %j is 404 without any lookup", async (kind) => {
    const h = harness();
    expect(await downloadEvidence(h.deps, { ...input, kind })).toEqual({ status: 404 });
    expect(h.calls).toEqual([]);
  });

  it.each([["not-a-uuid"], [`${RID}/../x`], [""]])("a malformed request id %j is 404 without any lookup", async (requestId) => {
    const h = harness();
    expect(await downloadEvidence(h.deps, { ...input, requestId })).toEqual({ status: 404 });
    expect(h.calls).toEqual([]);
  });

  it("throttled users get 429 before any lookup", async () => {
    const h = harness({ allow: false });
    expect(await downloadEvidence(h.deps, input)).toEqual({ status: 429 });
    expect(h.calls).toEqual(["allow:u1"]);
  });

  it("a substituted or truncated object is never served", async () => {
    expect(await downloadEvidence(harness({ object: new TextEncoder().encode("%PDF-1.7 signed evidencX") }).deps, input)).toEqual({ status: 500 });
    expect(await downloadEvidence(harness({ object: BYTES.slice(0, 5) }).deps, input)).toEqual({ status: 500 });
    expect(await downloadEvidence(harness({ object: null }).deps, input)).toEqual({ status: 404 });
  });

  it("filenames are sanitised and mark test mode", () => {
    expect(evidenceFilename('SO-1"; x=y\r\n', "audit_log", "live")).toBe("esign-SO-1___x_y__-audit-log.pdf");
    expect(evidenceFilename("", "original_pdf", "test")).toBe("esign-quote-original-pdf-TEST.pdf");
  });

  it("headers force a download, forbid caching, sniffing and rendering", () => {
    const h = downloadHeaders("esign-x.pdf", 10);
    expect(h).toMatchObject({
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="esign-x.pdf"',
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
  });
});
