import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  fetchSaleAttachments,
  downloadSaleAttachment,
  checkDownloadUrl,
  isPdfAttachment,
  AttachmentDownloadError,
  ATTACHMENT_DOWNLOAD_HOSTS,
  MAX_REDIRECTS,
} from "@/cin7/sale-attachments";
import { cin7Request } from "@/cin7/http";

vi.mock("@/cin7/http", () => ({ cin7Request: vi.fn() }));

const creds = { accountId: "acct-secret", applicationKey: "key-secret", baseUrl: "https://example.test" };
const HOST = "inventory.dearsystems.com";
const URL_OK = `https://${HOST}/attachment/abc.pdf?timeStamp=123&sig=xyz`;
const PDF = new TextEncoder().encode("%PDF-1.4\nsynthetic\n%%EOF");

type Call = { url: string; init: RequestInit };
function fakeFetch(responses: Array<() => Response | Promise<Response>>) {
  const calls: Call[] = [];
  let i = 0;
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses[Math.min(i++, responses.length - 1)];
    return next();
  }) as unknown as typeof fetch;
  return { impl, calls };
}
const redirect = (location: string, status = 302) => () => new Response(null, { status, headers: { location } });
const ok = (body: Uint8Array = PDF, headers: Record<string, string> = { "content-type": "application/pdf" }) => () => new Response(body as unknown as BodyInit, { status: 200, headers });

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "NO_ERROR";
  } catch (e) {
    expect(e).toBeInstanceOf(AttachmentDownloadError);
    expect(String((e as Error).message)).not.toContain("sig=xyz");
    return (e as AttachmentDownloadError).code;
  }
}

describe("fetchSaleAttachments (read-only list)", () => {
  beforeEach(() => vi.mocked(cin7Request).mockReset());

  it("calls the gateway with GET /sale/attachment and the sale ID, and returns Lines", async () => {
    vi.mocked(cin7Request).mockResolvedValue({ SaleID: "s1", Lines: [{ ID: "a1", FileName: "Quote.pdf", ContentType: "application/pdf", DownloadUrl: URL_OK }] });
    const out = await fetchSaleAttachments(creds, "s1");
    expect(cin7Request).toHaveBeenCalledTimes(1);
    expect(cin7Request).toHaveBeenCalledWith(creds, "/sale/attachment", { method: "GET", query: { SaleID: "s1" } });
    expect(out).toHaveLength(1);
  });

  it("an empty or missing body is an empty list", async () => {
    vi.mocked(cin7Request).mockResolvedValue(undefined);
    expect(await fetchSaleAttachments(creds, "s1")).toEqual([]);
  });

  it("isPdfAttachment selects by content type or file name", () => {
    expect(isPdfAttachment({ ContentType: "application/pdf" })).toBe(true);
    expect(isPdfAttachment({ FileName: "SO-1 Quote.PDF" })).toBe(true);
    expect(isPdfAttachment({ ContentType: "image/png", FileName: "x.png" })).toBe(false);
  });
});

describe("download URL policy", () => {
  it("starts with only the Cin7 application host", () => {
    expect(ATTACHMENT_DOWNLOAD_HOSTS).toEqual([HOST]);
  });
  it.each([
    ["http", `http://${HOST}/a.pdf`, "BAD_URL"],
    ["userinfo", `https://u:p@${HOST}/a.pdf`, "BAD_URL"],
    ["explicit port", `https://${HOST}:8443/a.pdf`, "BAD_URL"],
    ["other host", "https://evil.example/a.pdf", "HOST_NOT_ALLOWED"],
    ["look-alike host", `https://${HOST}.evil.example/a.pdf`, "HOST_NOT_ALLOWED"],
    ["relative", "/a.pdf", "BAD_URL"],
  ])("refuses %s", (_, url, code) => {
    let got = "NO_ERROR";
    try {
      checkDownloadUrl(url);
    } catch (e) {
      got = (e as AttachmentDownloadError).code;
    }
    expect(got).toBe(code);
  });
});

describe("downloadSaleAttachment", () => {
  it("downloads a PDF with GET, manual redirects, no credentials and a timeout signal", async () => {
    const f = fakeFetch([ok()]);
    const out = await downloadSaleAttachment(URL_OK, { fetchImpl: f.impl });
    expect(Buffer.from(out.bytes).toString("latin1")).toContain("%PDF-");
    expect(out.host).toBe(HOST);
    expect(f.calls).toHaveLength(1);
    const init = f.calls[0].init;
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const headerText = JSON.stringify(init.headers).toLowerCase();
    expect(headerText).not.toContain("api-auth");
    expect(headerText).not.toContain("acct-secret");
    expect(headerText).not.toContain("key-secret");
    expect(init.body).toBeUndefined();
  });

  it("refuses a disallowed host without making any request", async () => {
    const f = fakeFetch([ok()]);
    expect(await codeOf(downloadSaleAttachment("https://evil.example/a.pdf", { fetchImpl: f.impl }))).toBe("HOST_NOT_ALLOWED");
    expect(f.calls).toHaveLength(0);
  });

  it("follows a same-host redirect", async () => {
    const f = fakeFetch([redirect("/attachment/real.pdf?sig=xyz"), ok()]);
    await downloadSaleAttachment(URL_OK, { fetchImpl: f.impl });
    expect(f.calls.map((c) => new URL(c.url).pathname)).toEqual(["/attachment/abc.pdf", "/attachment/real.pdf"]);
  });

  it("refuses a cross-host redirect and does not request the other host", async () => {
    const f = fakeFetch([redirect("https://cdn.elsewhere.example/a.pdf"), ok()]);
    expect(await codeOf(downloadSaleAttachment(URL_OK, { fetchImpl: f.impl }))).toBe("CROSS_HOST_REDIRECT");
    expect(f.calls).toHaveLength(1);
  });

  it("refuses a cross-host redirect even when that host is also allow-listed", async () => {
    const f = fakeFetch([redirect("https://second.example/a.pdf"), ok()]);
    expect(await codeOf(downloadSaleAttachment(URL_OK, { fetchImpl: f.impl, allowedHosts: [HOST, "second.example"] }))).toBe("CROSS_HOST_REDIRECT");
  });

  it("refuses a same-host redirect that downgrades to http", async () => {
    const f = fakeFetch([redirect(`http://${HOST}/a.pdf`), ok()]);
    expect(await codeOf(downloadSaleAttachment(URL_OK, { fetchImpl: f.impl }))).toBe("BAD_URL");
  });

  it(`stops after ${MAX_REDIRECTS} redirects`, async () => {
    const f = fakeFetch([redirect("/loop")]);
    expect(await codeOf(downloadSaleAttachment(URL_OK, { fetchImpl: f.impl }))).toBe("TOO_MANY_REDIRECTS");
    expect(f.calls).toHaveLength(MAX_REDIRECTS + 1);
  });

  it("refuses an opaque redirect", async () => {
    const opaque = { type: "opaqueredirect", status: 0, ok: false, headers: new Headers() } as unknown as Response;
    const f = fakeFetch([() => opaque]);
    expect(await codeOf(downloadSaleAttachment(URL_OK, { fetchImpl: f.impl }))).toBe("CROSS_HOST_REDIRECT");
  });

  it("refuses by Content-Length before reading the body", async () => {
    const f = fakeFetch([ok(PDF, { "content-length": "999999999" })]);
    expect(await codeOf(downloadSaleAttachment(URL_OK, { fetchImpl: f.impl, maxBytes: 1000 }))).toBe("TOO_LARGE");
  });

  it("enforces the byte limit while streaming when Content-Length is absent or wrong", async () => {
    const big = new Uint8Array(5000);
    big.set(PDF);
    const f = fakeFetch([ok(big, {})]);
    expect(await codeOf(downloadSaleAttachment(URL_OK, { fetchImpl: f.impl, maxBytes: 1000 }))).toBe("TOO_LARGE");
  });

  it("refuses a non-PDF body", async () => {
    const f = fakeFetch([ok(new TextEncoder().encode("<html>login</html>"))]);
    expect(await codeOf(downloadSaleAttachment(URL_OK, { fetchImpl: f.impl }))).toBe("NOT_A_PDF");
  });

  it("refuses an HTTP error", async () => {
    const f = fakeFetch([() => new Response("nope", { status: 403 })]);
    expect(await codeOf(downloadSaleAttachment(URL_OK, { fetchImpl: f.impl }))).toBe("HTTP_ERROR");
  });

  it("times out", async () => {
    const hang = (async (_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch;
    expect(await codeOf(downloadSaleAttachment(URL_OK, { fetchImpl: hang, timeoutMs: 20 }))).toBe("TIMEOUT");
  });

  it("maps a network failure to NETWORK", async () => {
    const boom = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await codeOf(downloadSaleAttachment(URL_OK, { fetchImpl: boom }))).toBe("NETWORK");
  });

  it("has no parameter that could carry Cin7 credentials", () => {
    expect(downloadSaleAttachment.length).toBe(1);
  });
});
