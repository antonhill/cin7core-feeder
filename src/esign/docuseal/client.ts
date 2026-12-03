import "server-only";
import type { ZodType } from "zod";
import { ProviderError } from "../provider";
import type { DocusealCreateBody } from "./types";

/**
 * DocuSeal HTTP client (design §4.2, §9.4, T11).
 *
 * - Base URL: `https://api.docuseal.com` or `https://api.docuseal.eu` only.
 * - No redirect is ever followed (`redirect: "manual"`; any 3xx is an error).
 * - Every call has a timeout and a response-size cap.
 * - Only an explicit route allow-list can be called. There is deliberately NO route that can
 *   complete a submitter (`PUT /submitters/{id}`) and the create body may not carry `completed`.
 * - Error messages never echo the API key, webhook secrets, signing slugs, embed or file URLs:
 *   only the HTTP status and a redacted, truncated `error` message from the body.
 */

export const ALLOWED_API_HOSTS = ["api.docuseal.com", "api.docuseal.eu"] as const;

const API_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 30_000;
const MAX_JSON_BYTES = 5 * 1024 * 1024;
export const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

type Method = "GET" | "POST" | "DELETE";

/** The complete set of DocuSeal routes Toolbox may call. Anything else is refused locally. */
const ROUTES: { method: Method; path: RegExp }[] = [
  { method: "GET", path: /^\/user$/ },
  { method: "GET", path: /^\/submissions\/\d+$/ },
  { method: "GET", path: /^\/submissions\/\d+\/documents$/ },
  { method: "GET", path: /^\/submitters$/ },
  { method: "POST", path: /^\/submissions\/pdf$/ },
  { method: "DELETE", path: /^\/submissions\/\d+$/ },
];

export function isAllowedRoute(method: string, path: string): boolean {
  return ROUTES.some((r) => r.method === method && r.path.test(path));
}

/** Validates the configured base. Returns the origin, or throws without echoing the value. */
export function validateApiBase(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new ProviderError("refused_locally", "DocuSeal API base is not a valid URL");
  }
  if (u.protocol !== "https:" || !(ALLOWED_API_HOSTS as readonly string[]).includes(u.hostname) || u.port !== "" || u.username || u.password) {
    throw new ProviderError("refused_locally", "DocuSeal API base must be https://api.docuseal.com or https://api.docuseal.eu");
  }
  if (u.pathname !== "/" && u.pathname !== "") throw new ProviderError("refused_locally", "DocuSeal API base must not carry a path");
  return u.origin;
}

/** The signing/file host that pairs with an API host (`api.docuseal.com` → `docuseal.com`). */
export function appHostFor(apiOrigin: string): string {
  return new URL(apiOrigin).hostname.replace(/^api\./, "");
}

/**
 * Masks anything sensitive in text that may reach a log or an error: URLs (signing, embed and
 * file links), `whsec_` secrets, e-mail addresses, explicit secrets, and opaque tokens.
 */
export function redact(text: string, secrets: readonly string[] = []): string {
  let s = String(text);
  for (const secret of secrets) if (secret && secret.length >= 6) s = s.split(secret).join("[secret]");
  return s
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[url]")
    .replace(/whsec_[A-Za-z0-9+/=_-]*/g, "[secret]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{12,}\b/g, "[opaque]")
    .replace(/\b(?=[A-Za-z_-]*[a-z])(?=[A-Za-z_-]*[A-Z])[A-Za-z_-]{12,}\b/g, "[opaque]");
}

/** Extracts only a human-readable error message from a DocuSeal error body, redacted. */
export function safeErrorDetail(body: string, secrets: readonly string[] = []): string {
  let msg = "";
  try {
    const j = JSON.parse(body) as unknown;
    if (j && typeof j === "object") {
      const o = j as Record<string, unknown>;
      const v = o.error ?? o.message;
      if (typeof v === "string") msg = v;
    }
  } catch {
    // Non-JSON bodies (HTML error pages) carry nothing we want to echo.
  }
  return redact(msg, secrets).slice(0, 160);
}

function classifyStatus(status: number): "definite_refusal" | "ambiguous" | "not_found" {
  if (status === 404) return "not_found";
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return "definite_refusal";
  return "ambiguous";
}

async function readCapped(res: Response, cap: number): Promise<Buffer> {
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > cap) throw new ProviderError("ambiguous", "DocuSeal response exceeds size limit");
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      throw new ProviderError("ambiguous", "DocuSeal response exceeds size limit");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export type DocusealClientConfig = {
  apiBase: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
};

export class DocusealClient {
  private readonly origin: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  readonly appHost: string;

  constructor(cfg: DocusealClientConfig) {
    this.origin = validateApiBase(cfg.apiBase);
    if (!cfg.apiKey || !cfg.apiKey.trim()) throw new ProviderError("refused_locally", "DocuSeal API key is not configured");
    this.apiKey = cfg.apiKey.trim();
    this.fetchImpl = cfg.fetchImpl ?? fetch;
    this.appHost = appHostFor(this.origin);
  }

  get apiOrigin(): string {
    return this.origin;
  }

  private secrets(): string[] {
    return [this.apiKey];
  }

  /** The only network path for API calls. Route-allow-listed, no redirects, time- and size-bounded. */
  async request<T>(method: Method, path: string, schema: ZodType<T>, opts: { query?: Record<string, string>; body?: unknown } = {}): Promise<T> {
    if (!isAllowedRoute(method, path)) throw new ProviderError("refused_locally", `DocuSeal route not allowed: ${method} ${path.replace(/\d+/g, ":id")}`);
    const url = new URL(path, this.origin);
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
    const label = `${method} ${path.replace(/\d+/g, ":id")}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
        headers: {
          "X-Auth-Token": this.apiKey,
          Accept: "application/json",
          ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
    } catch (e) {
      const name = e instanceof Error ? e.name : "Error";
      throw new ProviderError("ambiguous", `DocuSeal ${label} failed: ${name === "TimeoutError" || name === "AbortError" ? "timeout" : "network error"}`);
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      throw new ProviderError("ambiguous", `DocuSeal ${label} answered with a redirect (HTTP ${res.status}); redirects are not followed`, res.status);
    }
    const buf = await readCapped(res, MAX_JSON_BYTES);
    const text = buf.toString("utf8");
    if (!res.ok) {
      const detail = safeErrorDetail(text, this.secrets());
      throw new ProviderError(classifyStatus(res.status), `DocuSeal ${label} -> HTTP ${res.status}${detail ? `: ${detail}` : ""}`, res.status);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new ProviderError("ambiguous", `DocuSeal ${label} returned a non-JSON body`, res.status);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new ProviderError("ambiguous", `DocuSeal ${label} returned an unexpected shape`, res.status);
    return parsed.data;
  }

  /** Refuses any create body that could complete a submitter or let DocuSeal send email. */
  static assertSafeCreateBody(body: DocusealCreateBody): void {
    const b = body as unknown as Record<string, unknown>;
    if (b.send_email !== false) throw new ProviderError("refused_locally", "create body must set send_email: false");
    for (const s of body.submitters as unknown as Record<string, unknown>[]) {
      if ("completed" in s) throw new ProviderError("refused_locally", "create body must not carry submitters[].completed");
      if (s.send_email !== false) throw new ProviderError("refused_locally", "create body must set submitters[].send_email: false");
      if (s.require_email_2fa !== true) throw new ProviderError("refused_locally", "create body must set require_email_2fa: true");
      if (typeof s.external_id !== "string" || !s.external_id) throw new ProviderError("refused_locally", "create body must carry external_id");
    }
  }

  /**
   * Downloads a provider file (signed PDF, audit log). The URL must be https on the DocuSeal app
   * host paired with the API base; redirects are refused; size- and time-bounded; must be a PDF.
   */
  async downloadPdf(rawUrl: string): Promise<Buffer> {
    let u: URL;
    try {
      u = new URL(rawUrl);
    } catch {
      throw new ProviderError("refused_locally", "evidence URL is not a valid URL");
    }
    if (!isAllowedDownloadUrl(u, this.appHost)) throw new ProviderError("refused_locally", `refusing evidence download from host ${u.hostname}`);
    let res: Response;
    try {
      res = await this.fetchImpl(u, { method: "GET", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    } catch (e) {
      const name = e instanceof Error ? e.name : "Error";
      throw new ProviderError("ambiguous", `evidence download failed: ${name === "TimeoutError" || name === "AbortError" ? "timeout" : "network error"}`);
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      throw new ProviderError("ambiguous", `evidence download answered with a redirect (HTTP ${res.status}); redirects are not followed`, res.status);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new ProviderError(classifyStatus(res.status), `evidence download -> HTTP ${res.status}`, res.status);
    }
    const buf = await readCapped(res, MAX_DOWNLOAD_BYTES);
    if (buf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new ProviderError("ambiguous", "evidence download is not a PDF");
    return buf;
  }
}

/** Evidence may come only from the DocuSeal app host paired with the API base, over https. */
export function isAllowedDownloadUrl(u: URL, appHost: string): boolean {
  return u.protocol === "https:" && u.hostname === appHost && u.port === "" && !u.username && !u.password;
}
