import path from "node:path";
import ts from "typescript";

/**
 * AST scanner for the e-sign import boundaries (design record §4.2):
 *   rule 2: src/esign/quote/** imports nothing from src/esign/docuseal/** or src/esign/provider;
 *   rule 3: src/esign/** imports nothing from src/newquip/** or src/lib/newquip-quotes/**, and from
 *           src/cin7/** ONLY an explicit allow-list of read symbols (plus types); Cin7 write
 *           symbols and write modules are denied by name; every direct cin7Request call passes
 *           `method: "GET"` literally.
 * It reasons about syntax nodes, not text, so comments and strings cannot hide an import. It
 * checks IMPORTED SYMBOLS, not files, because src/cin7/sales.ts holds readers and writers.
 * A review-time tripwire, not a sandbox.
 */
export const SRC = path.resolve(__dirname, "..", "..", "..");
export const ESIGN = path.join(SRC, "esign");
export const QUOTE = path.join(ESIGN, "quote");
const CIN7 = path.join(SRC, "cin7");
const DOCUSEAL = path.join(ESIGN, "docuseal");
const PROVIDER = path.join(ESIGN, "provider");
const NEWQUIP = [path.join(SRC, "newquip"), path.join(SRC, "lib", "newquip-quotes")];

/** Value (non-type) symbols src/esign/** may import from each src/cin7 module. Nothing else. */
export const CIN7_VALUE_ALLOW: Readonly<Record<string, ReadonlySet<string>>> = {
  sales: new Set(["fetchSaleDetail"]),
  // PR4: the org-scoped credential loader (by orgId AND instanceId; src/esign/send/server.ts).
  "load-credentials": new Set(["loadCin7Credentials"]),
  "sale-attachments": new Set([
    "fetchSaleAttachments",
    "downloadSaleAttachment",
    "isPdfAttachment",
    "checkDownloadUrl",
    "AttachmentDownloadError",
    "ATTACHMENT_DOWNLOAD_HOSTS",
    "ATTACHMENT_MAX_BYTES",
    "ATTACHMENT_TIMEOUT_MS",
    "MAX_REDIRECTS",
  ]),
  http: new Set(["cin7Request", "Cin7ApiError"]),
};

/** Denied by name, even as a type. */
export const CIN7_DENIED_SYMBOLS: ReadonlySet<string> = new Set(["updateSaleShipBy", "markSaleShipped", "cin7RawRequest"]);
/** Denied wholesale, even type-only: every Cin7 write module. */
export const isDeniedCin7Module = (mod: string) => /(^|\/)[\w-]*-write$/.test(mod) || mod === "debug";

const inside = (target: string, root: string) => target === root || target.startsWith(root + path.sep);
const stripExt = (p: string) => p.replace(/\.(ts|tsx|mts|cts|js|mjs|cjs)$/, "").replace(/\/index$/, "");

/** Resolves an import specifier to an absolute, extension-less path, or null for a package. */
export function resolveSpecifier(spec: string, fromFile: string): string | null {
  if (spec.startsWith("@/")) return stripExt(path.resolve(SRC, spec.slice(2)));
  if (spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..") return stripExt(path.resolve(path.dirname(fromFile), spec));
  return null;
}

export interface Finding {
  file: string;
  line: number;
  rule: "rule2" | "rule3-newquip" | "rule3-cin7" | "rule3-cin7-get" | "dynamic";
  detail: string;
}

export function scanEsignSource(text: string, fileName: string): Finding[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const findings: Finding[] = [];
  const at = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const add = (n: ts.Node, rule: Finding["rule"], detail: string) => findings.push({ file: fileName, line: at(n), rule, detail });
  const inQuote = inside(path.resolve(fileName), QUOTE);
  const cin7RequestLocals = new Set<string>();

  /** Checks a resolved module target against rules 2 and 3 (module level). Returns the cin7 module name if any. */
  function checkTarget(node: ts.Node, spec: string): string | null {
    const target = resolveSpecifier(spec, fileName);
    if (!target) return null;
    if (inQuote && (inside(target, DOCUSEAL) || target === PROVIDER)) add(node, "rule2", `quote/ imports ${spec}`);
    if (NEWQUIP.some((r) => inside(target, r))) add(node, "rule3-newquip", `imports ${spec}`);
    if (inside(target, CIN7)) {
      const mod = path.relative(CIN7, target).split(path.sep).join("/");
      if (isDeniedCin7Module(mod)) add(node, "rule3-cin7", `imports Cin7 write module ${spec}`);
      return mod;
    }
    return null;
  }

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      const mod = checkTarget(node, spec);
      if (mod !== null && !isDeniedCin7Module(mod)) {
        const clause = node.importClause;
        if (!clause) add(node, "rule3-cin7", `side-effect import of ${spec}`);
        else {
          const clauseTypeOnly = clause.isTypeOnly;
          if (clause.name) add(node, "rule3-cin7", `default import from ${spec}`);
          const nb = clause.namedBindings;
          if (nb && ts.isNamespaceImport(nb)) add(node, "rule3-cin7", `namespace import from ${spec}`);
          if (nb && ts.isNamedImports(nb)) {
            for (const el of nb.elements) {
              const imported = (el.propertyName ?? el.name).text;
              const typeOnly = clauseTypeOnly || el.isTypeOnly;
              if (CIN7_DENIED_SYMBOLS.has(imported)) add(el, "rule3-cin7", `denied symbol ${imported} from ${spec}`);
              else if (!typeOnly && !CIN7_VALUE_ALLOW[mod]?.has(imported)) add(el, "rule3-cin7", `symbol ${imported} from ${spec} is not on the read allow-list`);
              else if (!typeOnly && mod === "http" && imported === "cin7Request") cin7RequestLocals.add(el.name.text);
            }
          }
        }
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      const mod = checkTarget(node, spec);
      if (mod !== null) add(node, "rule3-cin7", `re-export from ${spec}`);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const e = node.moduleReference.expression;
      if (ts.isStringLiteral(e)) {
        const mod = checkTarget(node, e.text);
        if (mod !== null) add(node, "rule3-cin7", `import = require of ${e.text}`);
      } else add(node, "dynamic", "import = require with a non-literal specifier");
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      const spec = node.argument.literal.text;
      const mod = checkTarget(node, spec);
      const q = node.qualifier && ts.isIdentifier(node.qualifier) ? node.qualifier.text : null;
      if (mod !== null && q && CIN7_DENIED_SYMBOLS.has(q)) add(node, "rule3-cin7", `denied symbol ${q} via import type`);
    } else if (ts.isCallExpression(node)) {
      const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (isDynImport || isRequire) {
        const a = node.arguments[0];
        if (a && ts.isStringLiteralLike(a)) {
          const mod = checkTarget(node, a.text);
          if (mod !== null) add(node, "rule3-cin7", `${isDynImport ? "dynamic import" : "require"} of ${a.text}`);
        } else add(node, "dynamic", `${isDynImport ? "dynamic import" : "require"} with a non-literal specifier`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);

  // Every use of an imported cin7Request must be a direct call passing { method: "GET", ... }.
  if (cin7RequestLocals.size > 0) {
    const checkUse = (id: ts.Identifier) => {
      const parent = id.parent;
      if (ts.isImportSpecifier(parent)) return;
      if (!ts.isCallExpression(parent) || parent.expression !== id) {
        add(id, "rule3-cin7-get", `${id.text} used other than as a direct call`);
        return;
      }
      const opts = parent.arguments[2];
      if (!opts || !ts.isObjectLiteralExpression(opts)) {
        add(parent, "rule3-cin7-get", `${id.text} call without an inline options object carrying method: "GET"`);
        return;
      }
      if (opts.properties.some((p) => ts.isSpreadAssignment(p))) add(parent, "rule3-cin7-get", `${id.text} options use a spread (could override method)`);
      const methods = opts.properties.filter(
        (p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && ((ts.isIdentifier(p.name) && p.name.text === "method") || (ts.isStringLiteral(p.name) && p.name.text === "method")),
      );
      const ok = methods.length === 1 && ts.isPropertyAssignment(methods[0]) && ts.isStringLiteral(methods[0].initializer) && methods[0].initializer.text === "GET";
      if (!ok) add(parent, "rule3-cin7-get", `${id.text} call does not pass method: "GET" literally`);
    };
    const walk = (n: ts.Node) => {
      if (ts.isIdentifier(n) && cin7RequestLocals.has(n.text)) checkUse(n);
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }
  return findings;
}

/** Every direct cin7Request(...) call in a file passes method "GET" literally (used for src/cin7/sale-attachments.ts). */
export function cin7RequestCallsAreGet(text: string, fileName: string): { calls: number; violations: string[] } {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  let calls = 0;
  const violations: string[] = [];
  const walk = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "cin7Request") {
      calls++;
      const o = n.arguments[2];
      const m =
        o && ts.isObjectLiteralExpression(o) && !o.properties.some(ts.isSpreadAssignment)
          ? o.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === "method")
          : undefined;
      if (!m || !ts.isStringLiteral(m.initializer) || m.initializer.text !== "GET") violations.push(`line ${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`);
    }
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return { calls, violations };
}
