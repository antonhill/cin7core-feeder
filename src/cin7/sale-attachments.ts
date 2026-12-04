import "server-only";
import type { Cin7Credentials } from "@/cin7/types";
import { cin7Request } from "@/cin7/http";
import type { Cin7SaleAttachment } from "@/cin7/sales";

/**
 * READ-ONLY access to a sale's attachments, for the e-sign pilot (design record §5.1 step 3).
 * Nothing in this file writes to Cin7.
 *
 * `fetchSaleAttachments` lists attachments through the Cin7 gateway (`cin7Request`, GET only).
 * `downloadSaleAttachment` fetches ONE attachment's bytes from its `DownloadUrl`. That URL is a
 * pre-signed link (it carries its own `timeStamp`; the order-fulfilment report already hands it
 * straight to the browser), so the download sends NO Cin7 credentials and never goes through
 * the gateway: Cin7 credentials stay inside src/cin7/http.ts. It enforces:
 *   - https only, no userinfo, no explicit port, host on an explicit allow-list;
 *   - redirects are followed manually, at most MAX_REDIRECTS hops, and only to the SAME host;
 *   - a byte limit (Content-Length checked first, then enforced while streaming);
 *   - one overall time limit covering every hop and the body;
 *   - the body must start with "%PDF-".
 * Errors carry a code and the host only, never the full URL (it contains the signature).
 */

/** `GET /sale/attachment?SaleID=` response shape as read in e-sign Phase 0 (`Lines[]`). */
interface Cin7SaleAttachmentListResponse {
  SaleID?: string;
  Lines?: Cin7SaleAttachment[];
}

export async function fetchSaleAttachments(creds: Cin7Credentials, saleId: string): Promise<Cin7SaleAttachment[]> {
  const res = await cin7Request<Cin7SaleAttachmentListResponse | undefined>(creds, "/sale/attachment", {
    method: "GET",
    query: { SaleID: saleId },
  });
  return res?.Lines ?? [];
}

/** True for an attachment that looks like a PDF by content type or file name. Selection only: the bytes are still checked. */
export function isPdfAttachment(a: Cin7SaleAttachment): boolean {
  return /pdf/i.test(a.ContentType ?? "") || /\.pdf$/i.test(a.FileName ?? "");
}

/**
 * Hosts a DownloadUrl may point at. UNVERIFIED: the repository does not record the host Cin7 uses
 * for attachment downloads. This starts with the Cin7 application host only, fails closed for
 * anything else, and is to be confirmed (and amended in the design record) from the live
 * read-only contract check, which reports the observed host names.
 */
export const ATTACHMENT_DOWNLOAD_HOSTS: readonly string[] = ["inventory.dearsystems.com"];

export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_TIMEOUT_MS = 20_000;
export const MAX_REDIRECTS = 3;

export type AttachmentDownloadErrorCode =
  | "BAD_URL"
  | "HOST_NOT_ALLOWED"
  | "CROSS_HOST_REDIRECT"
  | "TOO_MANY_REDIRECTS"
  | "HTTP_ERROR"
  | "TOO_LARGE"
  | "TIMEOUT"
  | "NETWORK"
  | "NOT_A_PDF";

export class AttachmentDownloadError extends Error {
  constructor(
    public readonly code: AttachmentDownloadErrorCode,
    message: string,
    public readonly host: string | null = null,
    public readonly status: number | null = null,
  ) {
    super(message);
    this.name = "AttachmentDownloadError";
  }
}

export interface DownloadOptions {
  allowedHosts?: readonly string[];
  maxBytes?: number;
  timeoutMs?: number;
  /** Injected for tests. Defaults to the global fetch. Never given credentials. */
  fetchImpl?: typeof fetch;
}

export interface DownloadedAttachment {
  bytes: Uint8Array;
  contentType: string | null;
  host: string;
}

/** Parses and checks one URL against the policy; returns it or throws. */
export function checkDownloadUrl(candidate: string, allowedHosts: readonly string[] = ATTACHMENT_DOWNLOAD_HOSTS): URL {
  let u: URL;
  try {
    u = new URL(candidate);
  } catch {
    throw new AttachmentDownloadError("BAD_URL", "Attachment URL is not a valid absolute URL.");
  }
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.port !== "") {
    throw new AttachmentDownloadError("BAD_URL", "Attachment URL must be plain https on the default port.", u.hostname || null);
  }
  const host = u.hostname.toLowerCase();
  if (!allowedHosts.map((h) => h.toLowerCase()).includes(host)) {
    throw new AttachmentDownloadError("HOST_NOT_ALLOWED", `Attachment host is not on the allow-list: ${host}`, host);
  }
  return u;
}

async function readCapped(res: Response, maxBytes: number, host: string): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new AttachmentDownloadError("TOO_LARGE", "Attachment exceeds the size limit.", host);
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new AttachmentDownloadError("TOO_LARGE", "Attachment exceeds the size limit.", host);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/** Downloads one attachment's bytes under the policy above. Read-only; sends no credentials. */
export async function downloadSaleAttachment(downloadUrl: string, opts: DownloadOptions = {}): Promise<DownloadedAttachment> {
  const allowed = opts.allowedHosts ?? ATTACHMENT_DOWNLOAD_HOSTS;
  const maxBytes = opts.maxBytes ?? ATTACHMENT_MAX_BYTES;
  const doFetch = opts.fetchImpl ?? fetch;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? ATTACHMENT_TIMEOUT_MS);

  let url = checkDownloadUrl(downloadUrl, allowed);
  const host = url.hostname.toLowerCase();
  try {
    for (let hop = 0; ; hop++) {
      const res = await doFetch(url.toString(), {
        method: "GET",
        redirect: "manual",
        headers: { Accept: "application/pdf, application/octet-stream" },
        signal,
      });
      if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
        const loc = res.headers.get("location");
        if (!loc || res.type === "opaqueredirect") throw new AttachmentDownloadError("CROSS_HOST_REDIRECT", "Attachment redirect without a readable location was refused.", host, res.status || null);
        if (hop >= MAX_REDIRECTS) throw new AttachmentDownloadError("TOO_MANY_REDIRECTS", "Attachment redirected too many times.", host, res.status);
        let next: URL;
        try {
          next = new URL(loc, url);
        } catch {
          throw new AttachmentDownloadError("BAD_URL", "Attachment redirect location is not a valid URL.", host, res.status);
        }
        if (next.hostname.toLowerCase() !== host) throw new AttachmentDownloadError("CROSS_HOST_REDIRECT", "Attachment redirect to another host was refused.", host, res.status);
        url = checkDownloadUrl(next.toString(), allowed);
        continue;
      }
      if (!res.ok) throw new AttachmentDownloadError("HTTP_ERROR", `Attachment download failed with HTTP ${res.status}.`, host, res.status);
      const bytes = await readCapped(res, maxBytes, host);
      if (bytes.byteLength < 5 || Buffer.from(bytes.subarray(0, 5)).toString("latin1") !== "%PDF-") {
        throw new AttachmentDownloadError("NOT_A_PDF", "Attachment is not a PDF.", host);
      }
      return { bytes, contentType: res.headers.get("content-type"), host };
    }
  } catch (e) {
    if (e instanceof AttachmentDownloadError) throw e;
    if (signal.aborted) throw new AttachmentDownloadError("TIMEOUT", "Attachment download timed out.", host);
    throw new AttachmentDownloadError("NETWORK", "Attachment download failed at the network level.", host);
  }
}
