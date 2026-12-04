import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * E-sign import boundaries (design record §4.2), enforced over the real tree with the TypeScript
 * AST (not regexes over raw text), each paired with negative cases proving the scanner flags the
 * shape it guards against.
 *
 *   1. Nothing outside src/esign/docuseal/ imports from it, except src/esign/registry.ts (and the
 *      provider contract-check script, which exists to test the DocuSeal contract itself).
 *   2. src/esign/quote/** imports nothing from src/esign/docuseal/** or src/esign/provider.ts.
 *   3. src/esign/** never imports src/newquip/** or src/lib/newquip-quotes/**; from src/cin7/** only
 *      an allow-list of READ symbols (plus type-only imports); Cin7 write symbols and every
 *      *-write module are denied by name; cin7Request calls must pass method: "GET" literally.
 *   4. Every file under src/esign/** except src/esign/quote/** starts with import "server-only".
 *   5. No src/esign/** code converts a quote into an order or touches the quotes table/status.
 *   +  Inside src/esign/** only docuseal/client.ts may touch the network, and no code path can
 *      call a DocuSeal completion route.
 */

const ROOT = path.join(__dirname, "..", "..", "..");
const SRC = path.join(ROOT, "src");
const ESIGN = path.join(SRC, "esign");
const DOCUSEAL = path.join(ESIGN, "docuseal");
const QUOTE = path.join(ESIGN, "quote");
const REGISTRY = path.join(ESIGN, "registry.ts");
const CONTRACT_SCRIPT = path.join(ROOT, "scripts", "esign-contract-check.ts");

const walk = (d: string): string[] => {
  let names: string[];
  try {
    names = readdirSync(d);
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    if (n === "node_modules" || n === ".next" || n === ".git") return [];
    const p = path.join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
};
const isCode = (f: string) => /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(f);
const isTest = (f: string) => f.includes(`${path.sep}__tests__${path.sep}`);
const inside = (f: string, dir: string) => f === dir || f.startsWith(dir + path.sep);
const esignProd = () => walk(ESIGN).filter((f) => isCode(f) && !isTest(f));

type Imp = { spec: string; resolved: string | null; names: string[]; typeOnly: boolean; namespaceOrDefault: boolean; dynamic: boolean };

function resolveSpec(spec: string, fromFile: string): string | null {
  let base: string | null = null;
  if (spec.startsWith("@/")) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(fromFile), spec);
  if (!base) return null;
  return base.replace(/\.(ts|tsx|js|mjs)$/, "");
}

export function importsOf(source: string, file: string): Imp[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Imp[] = [];
  const visit = (n: ts.Node) => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      const spec = n.moduleSpecifier.text;
      const names: string[] = [];
      let typeOnly = false;
      let namespaceOrDefault = false;
      if (ts.isImportDeclaration(n)) {
        const c = n.importClause;
        typeOnly = Boolean(c?.isTypeOnly);
        if (c?.name) namespaceOrDefault = true;
        const nb = c?.namedBindings;
        if (nb && ts.isNamespaceImport(nb)) namespaceOrDefault = true;
        if (nb && ts.isNamedImports(nb)) {
          const valueEls = nb.elements.filter((e) => !e.isTypeOnly);
          names.push(...valueEls.map((e) => (e.propertyName ?? e.name).text));
          if (!typeOnly && nb.elements.length > 0 && valueEls.length === 0) typeOnly = true;
        }
      } else {
        typeOnly = n.isTypeOnly;
        if (!n.exportClause) namespaceOrDefault = true;
        else if (ts.isNamedExports(n.exportClause)) names.push(...n.exportClause.elements.filter((e) => !e.isTypeOnly).map((e) => (e.propertyName ?? e.name).text));
        else namespaceOrDefault = true;
      }
      out.push({ spec, resolved: resolveSpec(spec, file), names, typeOnly, namespaceOrDefault, dynamic: false });
    }
    if (ts.isCallExpression(n) && n.arguments.length > 0 && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) {
      const a = n.arguments[0];
      const spec = ts.isStringLiteralLike(a) ? a.text : "<non-literal>";
      out.push({ spec, resolved: ts.isStringLiteralLike(a) ? resolveSpec(spec, file) : null, names: [], typeOnly: false, namespaceOrDefault: true, dynamic: true });
    }
    if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument) && ts.isStringLiteral(n.argument.literal)) {
      const spec = n.argument.literal.text;
      out.push({ spec, resolved: resolveSpec(spec, file), names: [], typeOnly: true, namespaceOrDefault: false, dynamic: false });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

// ---------------------------------------------------------------- rule checks (pure)

const APP_ESIGN = path.join(SRC, "app", "esign");
const WEBHOOKS = path.join(SRC, "app", "api", "webhooks");

export function rule1(file: string, source: string): string[] {
  const imps = importsOf(source, file);
  const v: string[] = [];
  // A non-literal specifier cannot be checked, so it is refused wherever e-sign code lives.
  if (inside(file, ESIGN) || inside(file, APP_ESIGN) || inside(file, WEBHOOKS)) for (const i of imps) if (i.dynamic && i.spec === "<non-literal>") v.push(`${file}: non-literal dynamic import/require`);
  if (inside(file, DOCUSEAL) || file === REGISTRY || file === CONTRACT_SCRIPT) return v;
  return [...v, ...imps.filter((i) => i.resolved && inside(i.resolved, DOCUSEAL)).map((i) => `${file}: imports ${i.spec}`)];
}

/** The registry may export only its factory, and re-export nothing (so it cannot leak an adapter). */
export function registryExports(source: string): { names: string[]; reExports: number } {
  const sf = ts.createSourceFile(REGISTRY, source, ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  let reExports = 0;
  for (const st of sf.statements) {
    if (ts.isExportDeclaration(st) || ts.isExportAssignment(st)) { reExports++; continue; }
    const exported = ts.canHaveModifiers(st) && ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) continue;
    if (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) names.push(st.name?.text ?? "<default>");
    else if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) names.push(d.name.getText(sf));
    else if (ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st)) names.push(`type:${st.name.text}`);
    else names.push("<other>");
  }
  return { names, reExports };
}

export function rule2(file: string, source: string): string[] {
  if (!inside(file, QUOTE)) return [];
  return importsOf(source, file)
    .filter((i) => i.resolved && (inside(i.resolved, DOCUSEAL) || i.resolved === path.join(ESIGN, "provider") || i.resolved === path.join(ESIGN, "registry")))
    .map((i) => `${file}: imports ${i.spec}`);
}

/** Read symbols e-sign code may import from src/cin7/** (grows by review: PR2 adds the attachment list). */
export const CIN7_READ_ALLOW: Record<string, string[]> = {
  sales: ["fetchSaleDetail"],
  http: ["cin7Request"],
  // PR2: GET /sale/attachment and the checked DownloadUrl fetch.
  "sale-attachments": ["fetchSaleAttachments", "downloadSaleAttachment", "isPdfAttachment"],
  // PR4: the org-scoped credential loader (by orgId AND instanceId; src/esign/send/server.ts).
  "load-credentials": ["loadCin7Credentials"],
};
const CIN7_WRITE_DENY = ["updateSaleShipBy", "markSaleShipped"];

export function rule3(file: string, source: string): string[] {
  const v: string[] = [];
  const CIN7 = path.join(SRC, "cin7");
  for (const i of importsOf(source, file)) {
    if (i.dynamic && !i.resolved) { v.push(`${file}: non-literal dynamic import`); continue; }
    if (!i.resolved) continue;
    if (inside(i.resolved, path.join(SRC, "newquip")) || inside(i.resolved, path.join(SRC, "lib", "newquip-quotes"))) v.push(`${file}: imports NewQuip ${i.spec}`);
    if (!inside(i.resolved, CIN7)) continue;
    const mod = path.relative(CIN7, i.resolved);
    if (/-write$/.test(mod) || mod === "sale-quote-write") { v.push(`${file}: imports Cin7 write module ${i.spec}`); continue; }
    if (i.typeOnly) continue;
    if (i.namespaceOrDefault || i.dynamic) { v.push(`${file}: namespace/default/dynamic import of ${i.spec}`); continue; }
    for (const n of i.names) {
      if (CIN7_WRITE_DENY.includes(n)) v.push(`${file}: imports Cin7 write symbol ${n}`);
      else if (!(CIN7_READ_ALLOW[mod] ?? []).includes(n)) v.push(`${file}: imports non-allow-listed Cin7 symbol ${mod}.${n}`);
    }
  }
  // cin7Request may not be aliased or referenced except as the callee of a direct call, and
  // every call must pass method: "GET" literally.
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const visit = (n: ts.Node) => {
    if (ts.isImportSpecifier(n) && (n.propertyName ?? n.name).text === "cin7Request" && n.propertyName) v.push(`${file}: aliased import of cin7Request`);
    if (ts.isIdentifier(n) && n.text === "cin7Request" && !ts.isImportSpecifier(n.parent)) {
      const isCallee = ts.isCallExpression(n.parent) && n.parent.expression === n;
      if (!isCallee) v.push(`${file}: cin7Request referenced other than as a direct call`);
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "cin7Request") {
      const ok = n.arguments.some((a) => ts.isObjectLiteralExpression(a) && a.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText(sf) === "method" && ts.isStringLiteral(p.initializer) && p.initializer.text === "GET"));
      if (!ok) v.push(`${file}: cin7Request without literal method "GET"`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return v;
}

export function rule4(file: string, source: string): string[] {
  if (inside(file, QUOTE)) return [];
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const first = sf.statements[0];
  const ok = first && ts.isImportDeclaration(first) && !first.importClause && ts.isStringLiteral(first.moduleSpecifier) && first.moduleSpecifier.text === "server-only";
  return ok ? [] : [`${file}: first statement is not import "server-only"`];
}

const RULE5_PATTERNS: [RegExp, string][] = [
  [/\.from\(\s*["'`]quotes["'`]\s*\)/, "touches the quotes table"],
  [/\bquotes\.status\b/, "references quotes.status"],
  [/\bupdate\s+(public\.)?quotes\b/i, "SQL update of quotes"],
  [/convert\w*quote\w*order|quote\w*to\w*order/i, "quote-to-order conversion"],
  [/["'`]\/sale\/order["'`]|["'`]\/sale\/quote["'`]/i, "Cin7 sale order/quote endpoint"],
];

export function rule5(file: string, source: string): string[] {
  return RULE5_PATTERNS.filter(([re]) => re.test(source)).map(([, what]) => `${file}: ${what}`);
}

export function networkRule(file: string, source: string): string[] {
  if (file === path.join(DOCUSEAL, "client.ts")) return [];
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const v: string[] = [];
  const visit = (n: ts.Node) => {
    // `typeof fetch` in a type position (dependency injection signature) is not a network use.
    if (ts.isIdentifier(n) && !ts.isTypeQueryNode(n.parent) && ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"].includes(n.text)) v.push(`${file}: network identifier ${n.text}`);
    if (ts.isStringLiteralLike(n) && /^(node:)?(http|https|http2|net|tls|dgram)$|^undici$|^axios$/.test(n.text)) v.push(`${file}: network module ${n.text}`);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return v;
}

export function completionRule(file: string, source: string): string[] {
  const v: string[] = [];
  if (/["'`]PUT["'`]/.test(source)) v.push(`${file}: PUT method literal`);
  if (/\/submitters\/(\$\{|\d|:id|["'`]\s*\+)/.test(source)) v.push(`${file}: submitter-by-id route (DocuSeal completion lives there)`);
  if (/\bcompleted\s*:\s*true\b/.test(source)) v.push(`${file}: completed: true`);
  return v;
}

// ---------------------------------------------------------------- the real tree

describe("e-sign boundaries over the real tree", () => {
  const files = esignProd();
  const read = (f: string) => readFileSync(f, "utf8");

  it("scans the e-sign module", () => {
    expect(files).toContain(REGISTRY);
    expect(files).toContain(path.join(DOCUSEAL, "client.ts"));
  });

  it("rule 1: only registry.ts (and the contract-check script) import src/esign/docuseal/", () => {
    const all = [...walk(SRC), ...walk(path.join(ROOT, "scripts"))].filter((f) => isCode(f) && !isTest(f));
    expect(all.flatMap((f) => rule1(f, read(f)))).toEqual([]);
  });

  it("rule 1: no non-literal dynamic import under src/app/api/webhooks/** (existing routes included)", () => {
    const hooks = walk(WEBHOOKS).filter((f) => isCode(f) && !isTest(f));
    expect(hooks.length).toBeGreaterThan(0);
    expect(hooks.flatMap((f) => rule1(f, read(f)))).toEqual([]);
  });

  it("rule 1: registry.ts exports only its factory and re-exports nothing", () => {
    expect(registryExports(read(REGISTRY))).toEqual({ names: ["createSigningProvider"], reExports: 0 });
  });

  it("provider.ts names no vendor outside the ProviderId literal", () => {
    const src = read(path.join(ESIGN, "provider.ts")).replace(/export type ProviderId = "docuseal";/, "");
    expect(src.match(/docuseal/gi) ?? []).toEqual([]);
  });

  it("rule 2: src/esign/quote/** imports no provider code (vacuous until PR2 adds the directory)", () => {
    expect(files.flatMap((f) => rule2(f, read(f)))).toEqual([]);
  });

  it("rule 3: no NewQuip imports; Cin7 only via allow-listed read symbols; cin7Request GET only", () => {
    expect(files.flatMap((f) => rule3(f, read(f)))).toEqual([]);
  });

  it("rule 4: every non-quote e-sign file starts with import \"server-only\"", () => {
    expect(files.flatMap((f) => rule4(f, read(f)))).toEqual([]);
  });

  it("rule 5: no quote-to-order conversion and no quotes table/status access", () => {
    expect(files.flatMap((f) => rule5(f, read(f)))).toEqual([]);
  });

  it("only docuseal/client.ts touches the network", () => {
    expect(files.flatMap((f) => networkRule(f, read(f)))).toEqual([]);
  });

  it("no code path can complete a DocuSeal submitter (no PUT, no /submitters/{id}, no completed: true)", () => {
    expect(files.flatMap((f) => completionRule(f, read(f)))).toEqual([]);
  });
});

// ---------------------------------------------------------------- negative cases

describe("negative cases: the scanners flag each forbidden shape", () => {
  const app = path.join(SRC, "app", "esign", "page.tsx");
  const send = path.join(ESIGN, "send.ts");
  const quoteFile = path.join(QUOTE, "hash.ts");

  it.each([
    ["alias import", `import { DocusealAdapter } from "@/esign/docuseal/adapter";`],
    ["relative import", `import { DocusealClient } from "../../esign/docuseal/client";`],
    ["type-only import still couples to the vendor", `import type { DocusealSubmission } from "@/esign/docuseal/types";`],
    ["dynamic import", `const m = await import("@/esign/docuseal/client");`],
    ["re-export", `export * from "@/esign/docuseal/adapter";`],
  ])("rule 1 flags %s outside the registry", (_n, src) => {
    expect(rule1(app, src).length).toBeGreaterThan(0);
  });

  it.each([
    ["template with substitution", "const m = await import(`@/esign/${dir}/client`);"],
    ["variable specifier", `const m = await import(spec);`],
    ["require of a variable", `const m = require(spec);`],
  ])("rule 1 flags a non-literal dynamic import in e-sign code: %s", (_n, src) => {
    expect(rule1(app, src).length).toBeGreaterThan(0);
    expect(rule1(send, src).length).toBeGreaterThan(0);
    expect(rule1(path.join(SRC, "app", "api", "webhooks", "docuseal", "route.ts"), src).length).toBeGreaterThan(0);
  });

  it("registry export check flags extra exports and re-exports", () => {
    expect(registryExports(`export function createSigningProvider() {}\nexport { DocusealAdapter } from "./docuseal/adapter";`).reExports).toBe(1);
    expect(registryExports(`export * from "./docuseal/client";`).reExports).toBe(1);
    expect(registryExports(`export function createSigningProvider() {}\nexport const adapter = 1;`).names).toEqual(["createSigningProvider", "adapter"]);
  });

  it("rule 1 allows the registry and the docuseal directory itself", () => {
    expect(rule1(REGISTRY, `import { DocusealAdapter } from "./docuseal/adapter";`)).toEqual([]);
    expect(rule1(path.join(DOCUSEAL, "adapter.ts"), `import { DocusealClient } from "./client";`)).toEqual([]);
  });

  it.each([
    ["provider interface", `import type { SigningProvider } from "../provider";`],
    ["docuseal", `import { x } from "@/esign/docuseal/types";`],
    ["registry", `import { createSigningProvider } from "../registry";`],
  ])("rule 2 flags quote/ importing %s", (_n, src) => {
    expect(rule2(quoteFile, src).length).toBeGreaterThan(0);
  });

  it.each([
    ["NewQuip", `import { x } from "@/newquip/access";`],
    ["NewQuip quotes lib", `import { x } from "../lib/newquip-quotes/store";`],
    ["write symbol updateSaleShipBy", `import { updateSaleShipBy } from "@/cin7/sales";`],
    ["write symbol markSaleShipped (aliased)", `import { markSaleShipped as m } from "@/cin7/sales";`],
    ["sale-quote-write module", `import { anything } from "@/cin7/sale-quote-write";`],
    ["type import from a write module", `import type { X } from "@/cin7/sale-order-write";`],
    ["any *-write module", `import { x } from "@/cin7/purchase-write";`],
    ["namespace import of sales (hides symbols)", `import * as sales from "@/cin7/sales";`],
    ["non-allow-listed read", `import { fetchAllSalesList } from "@/cin7/sales";`],
    ["dynamic import of Cin7", `const m = await import("@/cin7/sales");`],
    ["non-literal dynamic import", "const m = await import(`@/cin7/${x}`);"],
    ["cin7Request with a non-literal method", `import { cin7Request } from "@/cin7/http"; cin7Request(c, "/sale", { method: m });`],
    ["cin7Request with POST", `import { cin7Request } from "@/cin7/http"; cin7Request(c, "/sale", { method: "POST" });`],
    ["aliased cin7Request import", `import { cin7Request as r } from "@/cin7/http"; r(c, "/sale", { method: "POST" });`],
    ["cin7Request assigned to a variable", `import { cin7Request } from "@/cin7/http"; const r = cin7Request; r(c, "/sale", { method: "POST" });`],
    ["cin7Request passed as a value", `import { cin7Request } from "@/cin7/http"; run(cin7Request);`],
    ["cin7Request via .call", `import { cin7Request } from "@/cin7/http"; cin7Request.call(null, c, "/sale", { method: "POST" });`],
  ])("rule 3 flags %s", (_n, src) => {
    expect(rule3(send, src).length).toBeGreaterThan(0);
  });

  it("rule 3 allows the read allow-list, type-only imports and GET cin7Request", () => {
    expect(rule3(send, `import { fetchSaleDetail, type Cin7SaleDetail } from "@/cin7/sales";`)).toEqual([]);
    expect(rule3(send, `import type { Cin7Credentials } from "@/cin7/types";`)).toEqual([]);
    expect(rule3(send, `import { cin7Request } from "@/cin7/http"; cin7Request(c, "/sale", { method: "GET" });`)).toEqual([]);
  });

  it.each([
    ["missing", `import { x } from "./y";`],
    ["not first", `import { x } from "./y";\nimport "server-only";`],
    ["client-only instead", `import "client-only";`],
  ])("rule 4 flags server-only %s", (_n, src) => {
    expect(rule4(send, src).length).toBeGreaterThan(0);
  });

  it("rule 4 accepts a leading comment and exempts quote/", () => {
    expect(rule4(send, `// note\nimport "server-only";\nexport const a = 1;`)).toEqual([]);
    expect(rule4(quoteFile, `export const pure = 1;`)).toEqual([]);
  });

  it.each([
    ["quotes table", `await db.from("quotes").update({ status: "won" });`],
    ["quotes.status", `const s = row.quotes.status;`],
    ["SQL update", "await sql`update quotes set status = 'ordered'`;"],
    ["conversion helper", `await convertQuoteToOrder(id);`],
    ["Cin7 sale order endpoint", `const p = "/sale/order";`],
  ])("rule 5 flags %s", (_n, src) => {
    expect(rule5(send, src).length).toBeGreaterThan(0);
  });

  it.each([
    ["fetch", `await fetch(u);`],
    ["globalThis.fetch", `await globalThis.fetch(u);`],
    ["aliased fetch", `const f = fetch; f(u);`],
    ["node:https", `import https from "node:https";`],
    ["undici", `import { request } from "undici";`],
  ])("network rule flags %s outside client.ts", (_n, src) => {
    expect(networkRule(send, src).length).toBeGreaterThan(0);
  });

  it.each([
    ["PUT", `client.request("PUT", "/submitters/1", s);`],
    ["submitter route by id", "const p = `/submitters/${id}`;"],
    ["completed: true", `const body = { submitters: [{ completed: true }] };`],
  ])("completion rule flags %s", (_n, src) => {
    expect(completionRule(send, src).length).toBeGreaterThan(0);
  });
});
