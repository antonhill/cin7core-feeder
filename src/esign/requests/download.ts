import "server-only";
// Private evidence downloads (design record §7, §8 T3/T18; PR8). Pure and injected.
//
// The bucket has no anon or authenticated policy at all: bytes are read here with the service role
// only after (1) the e-sign read gate, (2) a per-user throttle, (3) an org-scoped lookup of the
// document row, and (4) a check that the stored path is exactly {org}/{request}/{kind}.pdf. The bytes
// must match the recorded size and SHA-256 before they are served, so a substituted object is never
// handed out. No provider URL is involved: evidence was copied to the bucket at ingest (PR6).
import type { EvidenceKind } from "@/esign/requests/status";
import { isEvidenceKind, UUID_RE } from "@/esign/requests/status";

export interface DocumentRecord {
  storagePath: string;
  sha256: string;
  byteSize: number;
  orderNumber: string;
  providerMode: "test" | "live";
}

export interface DownloadDeps {
  /** Org-scoped (session client under RLS AND an explicit org filter). */
  findDocument(orgId: string, requestId: string, kind: EvidenceKind): Promise<DocumentRecord | null>;
  /** Service-role read of the private bucket; null when the object is missing. */
  fetchObject(path: string): Promise<Uint8Array | null>;
  sha256(bytes: Uint8Array): string;
  allow(userId: string): Promise<boolean>;
  log(event: string, fields: Record<string, string>): void;
}

export type DownloadResult =
  | { status: 200; bytes: Uint8Array; filename: string }
  | { status: 404 }
  | { status: 429 }
  | { status: 500 };

export function evidenceFilename(orderNumber: string, kind: EvidenceKind, mode: "test" | "live"): string {
  const order = orderNumber.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64) || "quote";
  return `esign-${order}-${kind.replace("_", "-")}${mode === "test" ? "-TEST" : ""}.pdf`;
}

export async function downloadEvidence(
  deps: DownloadDeps,
  input: { orgId: string; userId: string; requestId: string; kind: string },
): Promise<DownloadResult> {
  if (!UUID_RE.test(input.requestId) || !isEvidenceKind(input.kind)) return { status: 404 };
  if (!(await deps.allow(input.userId))) return { status: 429 };
  const kind = input.kind;
  const requestId = input.requestId.toLowerCase();
  const doc = await deps.findDocument(input.orgId, requestId, kind);
  if (!doc) return { status: 404 };
  if (doc.storagePath !== `${input.orgId}/${requestId}/${kind}.pdf`) {
    deps.log("download_path_mismatch", { requestId, kind });
    return { status: 404 };
  }
  const bytes = await deps.fetchObject(doc.storagePath);
  if (!bytes) {
    deps.log("download_object_missing", { requestId, kind });
    return { status: 404 };
  }
  if (bytes.byteLength !== doc.byteSize || deps.sha256(bytes) !== doc.sha256) {
    deps.log("download_integrity_mismatch", { requestId, kind });
    return { status: 500 };
  }
  deps.log("download", { requestId, kind });
  return { status: 200, bytes, filename: evidenceFilename(doc.orderNumber, kind, doc.providerMode) };
}

/** Headers for a served evidence file: never cached, never rendered inline, never sniffed. */
export function downloadHeaders(filename: string, length: number): Record<string, string> {
  return {
    "Content-Type": "application/pdf",
    "Content-Length": String(length),
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "private, no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
  };
}
