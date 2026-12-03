import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ProviderError } from "../../provider";
import { DocusealClient, appHostFor, isAllowedDownloadUrl, isAllowedRoute, isOpaqueToken, redact, safeErrorDetail, validateApiBase } from "../client";
import type { DocusealCreateBody } from "../types";

const KEY = "synthKEY0123456789abcdefSYNTHETICnotreal00";
const BASE = "https://api.docuseal.com";
const any = z.unknown();

function client(fetchImpl: typeof fetch) {
  return new DocusealClient({ apiBase: BASE, apiKey: KEY, fetchImpl });
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

async function caught(p: Promise<unknown>): Promise<ProviderError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ProviderError) return e;
    throw e;
  }
  throw new Error("expected a ProviderError");
}

describe("API base allow-list", () => {
  it.each(["https://api.docuseal.com", "https://api.docuseal.eu", "https://api.docuseal.com/"])("accepts %s", (b) => {
    expect(validateApiBase(b)).toMatch(/^https:\/\/api\.docuseal\.(com|eu)$/);
  });
  it.each([
    "http://api.docuseal.com",
    "https://docuseal.com",
    "https://api.docuseal.com.evil.example",
    "https://evil.example/api.docuseal.com",
    "https://api.docuseal.com:8443",
    "https://user:pw@api.docuseal.com",
    "https://api.docuseal.com/v1",
    "not a url",
  ])("refuses %s", (b) => {
    expect(() => validateApiBase(b)).toThrow(ProviderError);
  });
  it("never echoes the refused value", () => {
    try {
      validateApiBase("https://secret-host.example/key=abc");
    } catch (e) {
      expect(String(e)).not.toContain("secret-host");
    }
  });
  it("pairs the app host with the API host", () => {
    expect(appHostFor("https://api.docuseal.com")).toBe("docuseal.com");
    expect(appHostFor("https://api.docuseal.eu")).toBe("docuseal.eu");
  });
});

describe("route allow-list: no completion path exists", () => {
  it.each([
    ["GET", "/user"],
    ["GET", "/submissions/123"],
    ["GET", "/submissions/123/documents"],
    ["GET", "/submitters"],
    ["POST", "/submissions/pdf"],
    ["DELETE", "/submissions/123"],
  ])("allows %s %s", (m, p) => {
    expect(isAllowedRoute(m, p)).toBe(true);
  });
  it.each([
    ["PUT", "/submitters/123"], // DocuSeal API completion
    ["PUT", "/submissions/123"],
    ["GET", "/submitters/123"],
    ["POST", "/submissions"],
    ["POST", "/templates/pdf"],
    ["DELETE", "/templates/1"],
    ["GET", "/submissions/123/../../user"],
    ["GET", "https://evil.example/x"],
  ])("refuses %s %s locally, before any network call", async (m, p) => {
    expect(isAllowedRoute(m, p)).toBe(false);
    const f = vi.fn();
    const e = await caught(client(f as unknown as typeof fetch).request(m as "GET", p, any));
    expect(e.kind).toBe("refused_locally");
    expect(f).not.toHaveBeenCalled();
  });

  const body = (over: Record<string, unknown> = {}): DocusealCreateBody =>
    ({ name: "n", send_email: false, expire_at: "x", documents: [], submitters: [{ role: "Customer", name: "A", email: "a@example.com", external_id: "e", metadata: {}, send_email: false, require_email_2fa: true, ...over }] }) as DocusealCreateBody;
  it("refuses a create body that would complete the submitter", () => {
    expect(() => DocusealClient.assertSafeCreateBody(body({ completed: true }))).toThrow(/completed/);
  });
  it("refuses a create body with provider email on, or without email 2FA, or without external_id", () => {
    expect(() => DocusealClient.assertSafeCreateBody(body({ send_email: true }))).toThrow(ProviderError);
    expect(() => DocusealClient.assertSafeCreateBody(body({ require_email_2fa: false }))).toThrow(ProviderError);
    expect(() => DocusealClient.assertSafeCreateBody(body({ external_id: "" }))).toThrow(ProviderError);
    expect(() => DocusealClient.assertSafeCreateBody({ ...body(), send_email: true } as unknown as DocusealCreateBody)).toThrow(ProviderError);
  });
  it("accepts the safe body", () => {
    expect(() => DocusealClient.assertSafeCreateBody(body())).not.toThrow();
  });
});

describe("request transport", () => {
  it("sends the key only as X-Auth-Token, never follows redirects, has a timeout signal", async () => {
    const f = vi.fn(async () => json(200, { ok: true }));
    await client(f as unknown as typeof fetch).request("GET", "/user", any);
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("https://api.docuseal.com/user");
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect((init.headers as Record<string, string>)["X-Auth-Token"]).toBe(KEY);
    expect(String(url)).not.toContain(KEY);
  });

  it("treats a 3xx as an error and does not follow it", async () => {
    const f = vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } }));
    const e = await caught(client(f as unknown as typeof fetch).request("GET", "/user", any));
    expect(e.kind).toBe("ambiguous");
    expect(e.message).toMatch(/redirect/);
    expect(e.message).not.toContain("evil.example");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("classifies timeouts and network errors as ambiguous", async () => {
    const timeout = vi.fn(async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); });
    expect((await caught(client(timeout as unknown as typeof fetch).request("GET", "/user", any))).message).toMatch(/timeout/);
    const net = vi.fn(async () => { throw new TypeError("fetch failed"); });
    expect((await caught(client(net as unknown as typeof fetch).request("POST", "/submissions/pdf", any, { body: {} }))).kind).toBe("ambiguous");
  });

  it.each([
    [400, "definite_refusal"],
    [401, "definite_refusal"],
    [403, "definite_refusal"],
    [422, "definite_refusal"],
    [404, "not_found"],
    [405, "ambiguous"],
    [408, "ambiguous"],
    [409, "ambiguous"],
    [413, "ambiguous"],
    [415, "ambiguous"],
    [423, "ambiguous"],
    [429, "ambiguous"],
    [500, "ambiguous"],
    [503, "ambiguous"],
  ])("classifies a JSON-bodied GET HTTP %i as %s (design §5.1 step 9)", async (status, kind) => {
    const f = vi.fn(async () => json(status, { error: "nope" }));
    expect((await caught(client(f as unknown as typeof fetch).request("GET", "/user", any))).kind).toBe(kind);
  });

  it("review B2: 409 on create is ambiguous (something may exist)", async () => {
    const f = vi.fn(async () => json(409, { error: "conflict" }));
    expect((await caught(client(f as unknown as typeof fetch).request("POST", "/submissions/pdf", any, { body: {} }))).kind).toBe("ambiguous");
  });

  it("review B2: 400 with an HTML body is ambiguous (not a provider validation answer)", async () => {
    const f = vi.fn(async () => new Response("<html>Bad Request</html>", { status: 400, headers: { "content-type": "text/html" } }));
    expect((await caught(client(f as unknown as typeof fetch).request("POST", "/submissions/pdf", any, { body: {} }))).kind).toBe("ambiguous");
  });

  it.each([["[]"], ['"text"'], ["42"], ["null"]])("re-review (c): 400 with a non-object JSON body %s is ambiguous", async (body) => {
    const f = vi.fn(async () => new Response(body, { status: 400, headers: { "content-type": "application/json" } }));
    expect((await caught(client(f as unknown as typeof fetch).request("POST", "/submissions/pdf", any, { body: {} }))).kind).toBe("ambiguous");
  });

  it("review B2: 404 on POST create is ambiguous, never not_found", async () => {
    const f = vi.fn(async () => json(404, { error: "Not found" }));
    expect((await caught(client(f as unknown as typeof fetch).request("POST", "/submissions/pdf", any, { body: {} }))).kind).toBe("ambiguous");
  });

  it("review B2: 422 with JSON on create is a definite refusal", async () => {
    const f = vi.fn(async () => json(422, { error: "invalid" }));
    expect((await caught(client(f as unknown as typeof fetch).request("POST", "/submissions/pdf", any, { body: {} }))).kind).toBe("definite_refusal");
  });

  it("review should-fix 1: a body read that fails mid-stream is ambiguous", async () => {
    const broken = () =>
      new Response(new ReadableStream({ pull(c) { c.error(Object.assign(new Error("t"), { name: "TimeoutError" })); } }), { status: 200 });
    const e1 = await caught(client(vi.fn(async () => broken()) as unknown as typeof fetch).request("POST", "/submissions/pdf", any, { body: {} }));
    expect(e1).toMatchObject({ kind: "ambiguous" });
    expect(e1.message).toMatch(/timeout/);
    const e2 = await caught(client(vi.fn(async () => broken()) as unknown as typeof fetch).downloadPdf("https://docuseal.com/file/abc"));
    expect(e2.kind).toBe("ambiguous");
  });

  it("treats non-JSON and unexpected shapes as ambiguous", async () => {
    const html = vi.fn(async () => new Response("<html>", { status: 200 }));
    expect((await caught(client(html as unknown as typeof fetch).request("GET", "/user", any))).kind).toBe("ambiguous");
    const shape = vi.fn(async () => json(200, { nope: 1 }));
    expect((await caught(client(shape as unknown as typeof fetch).request("GET", "/user", z.object({ id: z.number() })))).kind).toBe("ambiguous");
  });

  it("refuses oversized responses", async () => {
    const big = vi.fn(async () => new Response("{}", { status: 200, headers: { "content-length": String(50 * 1024 * 1024) } }));
    expect((await caught(client(big as unknown as typeof fetch).request("GET", "/user", any))).message).toMatch(/size/);
  });
});

describe("error redaction (T11)", () => {
  const leaky = {
    error: `Invalid key ${KEY}; webhook whsec_c3ludGhldGljMTIzNDU2 failed for signer@example.com, see https://docuseal.com/s/AbCdEfGhIjKlMn and https://docuseal.com/file/xyz; slug AbCdEfGhIjKlMn1`,
  };
  it("never echoes keys, whsec_ secrets, signing/embed/file URLs, slugs or e-mails", async () => {
    const f = vi.fn(async () => json(422, leaky));
    const e = await caught(client(f as unknown as typeof fetch).request("GET", "/user", any));
    for (const s of [KEY, "whsec_", "c3ludGhldGljMTIzNDU2", "signer@example.com", "docuseal.com/s/", "AbCdEfGhIjKlMn", "/file/"]) expect(e.message).not.toContain(s);
    expect(e.message).toContain("HTTP 422");
  });
  it("drops non-JSON error bodies entirely", () => {
    expect(safeErrorDetail(`<html>${KEY}</html>`, [KEY])).toBe("");
  });
  it("redact masks every slug shape the adapter accepts (consistent threshold)", () => {
    for (const slug of ["AbCdEfGhIjKl", "abcdefghijk1", "ABCDEFGHIJK_2", "a1b2c3d4e5f6g7h8"]) {
      expect(isOpaqueToken(slug)).toBe(true);
      expect(redact(`x ${slug} y`)).toBe("x [opaque] y");
    }
    expect(isOpaqueToken("abcdefghijkl")).toBe(false);
    expect(isOpaqueToken("Abc1")).toBe(false);
  });
  it("redact masks explicit secrets, URLs, emails and opaque tokens but keeps ordinary words", () => {
    const out = redact(`verification failed for a@example.com at https://x.example/y token ab12cd34ef56gh`, ["topsecretvalue"]);
    expect(out).toBe("verification failed for [email] at [url] token [opaque]");
  });
  it("redacts the request path ids in error labels", async () => {
    const f = vi.fn(async () => json(500, {}));
    const e = await caught(client(f as unknown as typeof fetch).request("GET", "/submissions/987654", any));
    expect(e.message).not.toContain("987654");
  });
});

describe("evidence download host allow-list", () => {
  it.each([
    ["https://docuseal.com/file/abc", true],
    ["http://docuseal.com/file/abc", false],
    ["https://docuseal.eu/file/abc", false],
    ["https://evil.example/file/abc", false],
    ["https://docuseal.com.evil.example/file", false],
    ["https://bucket.s3.amazonaws.com/file", false],
    ["https://docuseal.com:444/file", false],
    ["https://u:p@docuseal.com/file", false],
  ])("%s -> %s (for the .com API host)", (u, ok) => {
    expect(isAllowedDownloadUrl(new URL(u), "docuseal.com")).toBe(ok);
  });

  it("refuses a disallowed host before any network call", async () => {
    const f = vi.fn();
    const e = await caught(client(f as unknown as typeof fetch).downloadPdf("https://evil.example/file.pdf"));
    expect(e.kind).toBe("refused_locally");
    expect(f).not.toHaveBeenCalled();
  });

  it("does not follow a redirect from an allowed host", async () => {
    const f = vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://evil.example/x.pdf" } }));
    const e = await caught(client(f as unknown as typeof fetch).downloadPdf("https://docuseal.com/file/abc"));
    expect(e.message).toMatch(/redirect/);
    expect(f).toHaveBeenCalledTimes(1);
    expect((f.mock.calls[0] as unknown as [URL, RequestInit])[1].redirect).toBe("manual");
  });

  it("requires PDF bytes and sends no API key to the file host", async () => {
    const f = vi.fn(async () => new Response("%PDF-1.7 synthetic", { status: 200 }));
    const buf = await client(f as unknown as typeof fetch).downloadPdf("https://docuseal.com/file/abc");
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(JSON.stringify((f.mock.calls[0] as unknown as [URL, RequestInit])[1])).not.toContain(KEY);
    const notPdf = vi.fn(async () => new Response("<html>", { status: 200 }));
    expect((await caught(client(notPdf as unknown as typeof fetch).downloadPdf("https://docuseal.com/file/abc"))).message).toMatch(/not a PDF/);
  });
});
