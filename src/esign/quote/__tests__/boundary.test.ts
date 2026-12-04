import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { cin7RequestCallsAreGet, scanEsignSource, ESIGN, QUOTE, SRC } from "./esign-boundary-scan";

/**
 * E-sign import boundaries, design record §4.2 rules 2 and 3 (PR2 slice). Scans every production
 * file under src/esign/** that exists on this branch, so files PR1 adds (src/esign/docuseal/**,
 * src/esign/provider.ts, ...) are covered by rule 3 once both branches meet. Style follows
 * src/test/__tests__/cin7-gateway-boundary.test.ts; the AST approach follows
 * src/rwtsa-live/__tests__/boundary-scan.ts.
 */
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => {
    if (n === "node_modules" || n === "__tests__") return [];
    const p = path.join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
const isCode = (f: string) => /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(f);
const esignFiles = () => walk(ESIGN).filter(isCode);
const VQ = path.join(QUOTE, "virtual.ts");
const VE = path.join(ESIGN, "virtual.ts");

describe("e-sign boundaries over the real tree", () => {
  it("scans the quote module", () => {
    const rel = esignFiles().map((f) => path.relative(SRC, f));
    for (const f of ["contract.ts", "normalize.ts", "validate.ts", "canonical-hash.ts", "pdf-match.ts", "pdf-hygiene.ts", "pdf-text.ts"]) {
      expect(rel).toContain(path.join("esign", "quote", f));
    }
  });

  it("rule 2 and rule 3 hold for every production file under src/esign/**", () => {
    const all = esignFiles().flatMap((f) => scanEsignSource(readFileSync(f, "utf8"), f));
    expect(all).toEqual([]);
  });

  it("src/esign/** holds no Cin7 auth header names (credentials stay in cin7/http.ts)", () => {
    expect(esignFiles().filter((f) => /api-auth-/i.test(readFileSync(f, "utf8")))).toEqual([]);
  });

  it("src/cin7/sale-attachments.ts: every cin7Request call passes method \"GET\" literally, and it never touches auth headers", () => {
    const file = path.join(SRC, "cin7", "sale-attachments.ts");
    const text = readFileSync(file, "utf8");
    const r = cin7RequestCallsAreGet(text, file);
    expect(r.calls).toBeGreaterThan(0);
    expect(r.violations).toEqual([]);
    expect(/api-auth-/i.test(text)).toBe(false);
    expect(text).not.toMatch(/method:\s*["'](POST|PUT|PATCH|DELETE)["']/);
  });
});

describe("rule 2: quote/ never imports the provider layer", () => {
  it.each([
    ["alias into docuseal", `import { x } from "@/esign/docuseal/client";`],
    ["alias to provider", `import type { SigningProvider } from "@/esign/provider";`],
    ["relative to provider", `import { y } from "../provider";`],
    ["relative into docuseal", `import { y } from "../docuseal/adapter";`],
    ["dynamic import of docuseal", `await import("@/esign/docuseal");`],
    ["re-export from provider", `export * from "../provider";`],
  ])("%s is flagged", (_, src) => {
    expect(scanEsignSource(src, VQ).map((f) => f.rule)).toContain("rule2");
  });

  it("the same imports from outside quote/ are not a rule-2 finding (rule 1 is PR1's)", () => {
    expect(scanEsignSource(`import { y } from "./provider";`, VE)).toEqual([]);
  });
});

describe("rule 3: Cin7 read allow-list by symbol", () => {
  it.each([
    ["fetchSaleDetail", `import { fetchSaleDetail } from "@/cin7/sales";`],
    ["types from sales", `import type { Cin7SaleDetail, Cin7SaleQuote } from "@/cin7/sales";`],
    ["inline type specifier", `import { fetchSaleDetail, type Cin7SaleAttachment } from "@/cin7/sales";`],
    ["attachment readers", `import { fetchSaleAttachments, downloadSaleAttachment } from "@/cin7/sale-attachments";`],
    ["credentials type", `import type { Cin7Credentials } from "@/cin7/types";`],
    ["GET via cin7Request", `import { cin7Request } from "@/cin7/http"; await cin7Request(c, "/sale", { method: "GET", query: {} });`],
    ["aliased cin7Request with GET", `import { cin7Request as r } from "@/cin7/http"; await r(c, "/sale", { query: {}, method: "GET" });`],
    ["relative path into cin7", `import { fetchSaleDetail } from "../../cin7/sales";`],
  ])("allowed: %s", (_, src) => {
    expect(scanEsignSource(src, VQ)).toEqual([]);
  });

  it.each([
    ["updateSaleShipBy", `import { updateSaleShipBy } from "@/cin7/sales";`],
    ["markSaleShipped", `import { markSaleShipped } from "@/cin7/sales";`],
    ["aliased write symbol", `import { markSaleShipped as ship } from "@/cin7/sales";`],
    ["write symbol as a type-only import", `import type { updateSaleShipBy } from "@/cin7/sales";`],
    ["anything from sale-quote-write", `import { createSaleQuote } from "@/cin7/sale-quote-write";`],
    ["types from sale-quote-write", `import type { SaleQuoteHeaderInput } from "@/cin7/sale-quote-write";`],
    ["other write modules", `import { x } from "@/cin7/purchase-write";`],
    ["unlisted reader from sales", `import { fetchAllSalesList } from "@/cin7/sales";`],
    ["cin7RawRequest", `import { cin7RawRequest } from "@/cin7/http";`],
    ["namespace import", `import * as sales from "@/cin7/sales";`],
    ["default import", `import sales from "@/cin7/sales";`],
    ["side-effect import", `import "@/cin7/sales";`],
    ["re-export", `export { fetchSaleDetail } from "@/cin7/sales";`],
    ["export star", `export * from "@/cin7/sales";`],
    ["dynamic import", `const m = await import("@/cin7/sales");`],
    ["require", `const m = require("@/cin7/sales");`],
    ["import = require", `import m = require("@/cin7/sales");`],
    ["import type of a write symbol", `type T = typeof import("@/cin7/sales").markSaleShipped;`],
    ["relative path to a write module", `import { createSaleQuote } from "../../cin7/sale-quote-write";`],
  ])("denied: %s", (_, src) => {
    expect(scanEsignSource(src, VQ).length).toBeGreaterThan(0);
  });

  it.each([
    ["no options", `import { cin7Request } from "@/cin7/http"; await cin7Request(c, "/sale");`],
    ["no method", `import { cin7Request } from "@/cin7/http"; await cin7Request(c, "/sale", { query: {} });`],
    ["PUT", `import { cin7Request } from "@/cin7/http"; await cin7Request(c, "/sale", { method: "PUT", body: {} });`],
    ["method from a variable", `import { cin7Request } from "@/cin7/http"; await cin7Request(c, "/sale", { method: m });`],
    ["shorthand method", `import { cin7Request } from "@/cin7/http"; const method = "GET"; await cin7Request(c, "/sale", { method });`],
    ["options object from a variable", `import { cin7Request } from "@/cin7/http"; await cin7Request(c, "/sale", opts);`],
    ["spread after GET", `import { cin7Request } from "@/cin7/http"; await cin7Request(c, "/sale", { method: "GET", ...o });`],
    ["passed as a value", `import { cin7Request } from "@/cin7/http"; const f = cin7Request; await f(c, "/sale", { method: "POST" });`],
    ["aliased and POST", `import { cin7Request as r } from "@/cin7/http"; await r(c, "/sale", { method: "POST" });`],
  ])("direct cin7Request without a literal GET is flagged: %s", (_, src) => {
    expect(scanEsignSource(src, VE).map((f) => f.rule)).toContain("rule3-cin7-get");
  });

  it.each([
    ["newquip", `import { x } from "@/newquip/grower/draft";`],
    ["newquip-quotes", `import { x } from "@/lib/newquip-quotes/accept";`],
    ["relative newquip", `import { x } from "../newquip/x";`],
  ])("NewQuip is denied: %s", (_, src) => {
    expect(scanEsignSource(src, VE).map((f) => f.rule)).toContain("rule3-newquip");
  });

  it("dynamic loading with a non-literal specifier is flagged", () => {
    expect(scanEsignSource(`await import(name);`, VE).map((f) => f.rule)).toContain("dynamic");
    expect(scanEsignSource(`require(name);`, VE).map((f) => f.rule)).toContain("dynamic");
  });

  it("comments and strings cannot hide or fake an import", () => {
    expect(scanEsignSource(`// import { markSaleShipped } from "@/cin7/sales";\nconst s = 'import "@/cin7/sale-quote-write"';`, VE)).toEqual([]);
    expect(scanEsignSource(`const s = "//"; import { markSaleShipped } from "@/cin7/sales";`, VE).length).toBe(1);
  });
});
