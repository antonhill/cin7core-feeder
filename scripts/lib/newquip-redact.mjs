// Token-aware text transformations for the filtered NewQuip export. Nothing here uses a line-prefix heuristic for TypeScript:
// comment and literal ranges come from the TypeScript parser, so a `//` inside a string, template, JSX or regex is never mistaken for a comment.
import { createRequire } from "node:module";
const ts = createRequire(import.meta.url)("typescript");

const kindOf = (f) => (/\.tsx$/.test(f) ? ts.ScriptKind.TSX : /\.(ts|mts|cts)$/.test(f) ? ts.ScriptKind.TS : /\.(js|mjs|cjs)$/.test(f) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
const parse = (f, text) => ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, kindOf(f));

/** [start,end) ranges of every comment in a TS/JS file. */
export function commentRangesTs(f, text) {
  const sf = parse(f, text); const seen = new Map();
  const add = (rs) => { for (const r of rs ?? []) seen.set(r.pos, r.end); };
  // getChildren() includes punctuation tokens (e.g. a closing bracket), which forEachChild skips; comments before them would otherwise be missed.
  const walk = (n) => { add(ts.getLeadingCommentRanges(text, n.pos)); add(ts.getTrailingCommentRanges(text, n.end)); for (const c of n.getChildren(sf)) walk(c); };
  walk(sf);
  add(ts.getLeadingCommentRanges(text, sf.endOfFileToken.pos));
  return [...seen.entries()].sort((a, b) => a[0] - b[0]);
}
/** Ranges whose TEXT is data (identifier names and string/template literal text) in a TS/JS file. */
export function dataRangesTs(f, text) {
  const sf = parse(f, text); const out = [];
  const walk = (n) => {
    const k = n.kind;
    if (k === ts.SyntaxKind.Identifier || k === ts.SyntaxKind.StringLiteral || k === ts.SyntaxKind.NoSubstitutionTemplateLiteral || k === ts.SyntaxKind.TemplateHead || k === ts.SyntaxKind.TemplateMiddle || k === ts.SyntaxKind.TemplateTail || k === ts.SyntaxKind.JsxText) out.push([n.getStart(sf), n.end]);
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return out;
}
const splice = (text, ranges, fn) => { let out = "", at = 0, n = 0; for (const [s, e] of ranges) { if (s < at) continue; out += text.slice(at, s); const seg = text.slice(s, e); const r = fn(seg); if (r !== seg) n++; out += r; at = e; } return { text: out + text.slice(at), changed: n }; };

export function redactTs(f, text, re) {
  let count = 0;
  const r = splice(text, commentRangesTs(f, text), (seg) => seg.replace(re, () => { count++; return "[other customer]"; }));
  return { text: r.text, count };
}
/** AST-level behaviour check, independent of how comments were located: the printed program (comments removed) must be identical. */
export function sameProgramTs(f, a, b) {
  const pr = ts.createPrinter({ removeComments: true });
  return pr.printFile(parse(f, a)) === pr.printFile(parse(f, b));
}

// ---- SQL: `--` line comments and /* */ blocks, found by a small lexer that understands '...' strings, "..." identifiers and $tag$...$tag$ bodies.
// Inside a dollar-quoted body only `--` comments are recognised (plpgsql), and only when the line before the marker has balanced single quotes.
export function commentRangesSql(text) {
  const out = []; let i = 0; const n = text.length; let dollar = null;
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (dollar === null && c === "'") { i++; while (i < n) { if (text[i] === "'") { if (text[i + 1] === "'") i += 2; else { i++; break; } } else i++; } continue; }
    if (dollar === null && c === '"') { i++; while (i < n && text[i] !== '"') i++; i++; continue; }
    if (c === "$") { const m = /^\$[A-Za-z_]*\$/.exec(text.slice(i, i + 64)); if (m) { if (dollar === null) dollar = m[0]; else if (m[0] === dollar) dollar = null; i += m[0].length; continue; } }
    if (c === "-" && d === "-") {
      if (dollar !== null) { const ls = text.lastIndexOf("\n", i) + 1; const before = text.slice(ls, i); if (((before.match(/'/g) ?? []).length) % 2 === 1) { i += 2; continue; } }
      let e = text.indexOf("\n", i); if (e < 0) e = n; out.push([i, e]); i = e; continue;
    }
    if (dollar === null && c === "/" && d === "*") { let e = text.indexOf("*/", i + 2); e = e < 0 ? n : e + 2; out.push([i, e]); i = e; continue; }
    i++;
  }
  return out;
}
export function redactSql(text, re) {
  let count = 0;
  const r = splice(text, commentRangesSql(text), (seg) => seg.replace(re, () => { count++; return "[other customer]"; }));
  return { text: r.text, count };
}
/** SQL behaviour check: comment ranges are recomputed on EACH text, removed, and the remaining code must be identical. */
export function sameCodeSql(orig, redacted) {
  const strip = (t) => { let o = "", at = 0; for (const [x, y] of commentRangesSql(t)) { o += t.slice(at, x); at = y; } return o + t.slice(at); };
  return strip(orig) === strip(redacted);
}

/** Pseudonymise names, only inside identifier names, string/template text and comments (never regexes, numbers or syntax). */
export function pseudonymiseTs(f, text, rules) {
  const ranges = [...dataRangesTs(f, text), ...commentRangesTs(f, text)].sort((x, y) => x[0] - y[0]);
  const compiled = rules.map(([re, rep]) => [new RegExp(re, "g"), rep]);
  const r = splice(text, ranges, (seg) => compiled.reduce((t, [re, rep]) => t.replace(re, rep), seg));
  // proof obligations: injective (replacement text did not already exist) and token structure unchanged
  const collisions = rules.filter(([, rep]) => text.includes(rep)).map(([, rep]) => rep);
  const kinds = (t) => { const sc = ts.createScanner(ts.ScriptTarget.Latest, true, undefined, t); const k = []; for (let x = sc.scan(); x !== ts.SyntaxKind.EndOfFileToken; x = sc.scan()) k.push(x); return k.join(","); };
  const sameStructure = parse(f, text).statements.length === parse(f, r.text).statements.length && sameShape(f, text, r.text);
  return { text: r.text, changed: r.changed, collisions, sameStructure };
}
function sameShape(f, a, b) {
  const shape = (t) => { const out = []; const walk = (n) => { out.push(n.kind); ts.forEachChild(n, walk); }; walk(parse(f, t)); return out.join(","); };
  return shape(a) === shape(b);
}
