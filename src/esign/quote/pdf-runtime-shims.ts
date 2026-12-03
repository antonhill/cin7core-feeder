/**
 * Runtime shims for the pdf.js build bundled by unpdf 1.9.1 (pdf.js 6.4.299), installed ONLY when
 * the running Node lacks them. Both packages declare Node >= 22 (unpdf "engines": ">=22";
 * pdfjs-dist ">=22.13.0 || >=24"), while this repository's CI runs Node 20.
 *
 * Root cause (observed on Node 20.20): pdf.js ships its own guarded shims for Promise.withResolvers,
 * Promise.try, Map.prototype.getOrInsert(Computed), Math.sumPrecise, Uint8Array.prototype.toHex and
 * others, but its Iterator.prototype.join shim reads the GLOBAL `Iterator`, which does not exist
 * before Node 22, so loading pdf.js throws "ReferenceError: Iterator is not defined". pdf.js also
 * calls iterator helpers (.filter/.toArray on Map key iterators, XFA code),
 * ArrayBuffer.prototype.transferToFixedLength (Node >= 21; used while building operator lists),
 * and Uint8Array.fromBase64 / toBase64 (XFA attachments, signature editor) without shims.
 *
 * Each shim below is installed only if missing, follows the ES2025 / TC39 semantics closely enough
 * for pdf.js, and never replaces a native implementation. On Node >= 22 this module does nothing
 * except for the Uint8Array base64 methods on runtimes that lack them. Hygiene results do not
 * depend on these shims: they only let pdf.js load; every check still runs unchanged.
 */
type AnyIter = Iterator<unknown> & { [k: string]: unknown };

const g = globalThis as unknown as Record<string, unknown>;
const IteratorPrototype = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())) as Record<string, unknown>;

function define(target: object, name: string, value: unknown): void {
  if (Object.prototype.hasOwnProperty.call(target, name) && typeof (target as Record<string, unknown>)[name] !== "undefined") return;
  Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
}

if (typeof g.Iterator === "undefined") {
  const IteratorCtor = function Iterator(this: unknown) {
    throw new TypeError("Iterator is an abstract class");
  } as unknown as { prototype: unknown };
  IteratorCtor.prototype = IteratorPrototype;
  define(g, "Iterator", IteratorCtor);
}

const fn = (f: unknown, what: string) => {
  if (typeof f !== "function") throw new TypeError(`${what} is not a function`);
  return f as (...a: unknown[]) => unknown;
};
const count = (n: unknown) => {
  const v = Number(n);
  if (Number.isNaN(v) || v < 0) throw new RangeError("must be a non-negative number");
  return Math.floor(v);
};

function* mapGen(it: AnyIter, m: (...a: unknown[]) => unknown) {
  let i = 0;
  for (let r = it.next(); !r.done; r = it.next()) yield m(r.value, i++);
}
function* filterGen(it: AnyIter, p: (...a: unknown[]) => unknown) {
  let i = 0;
  for (let r = it.next(); !r.done; r = it.next()) if (p(r.value, i++)) yield r.value;
}
function* takeGen(it: AnyIter, limit: number) {
  for (let i = 0; i < limit; i++) {
    const r = it.next();
    if (r.done) return;
    yield r.value;
  }
}
function* dropGen(it: AnyIter, skip: number) {
  for (let i = 0; i < skip; i++) if (it.next().done) return;
  for (let r = it.next(); !r.done; r = it.next()) yield r.value;
}
function* flatMapGen(it: AnyIter, m: (...a: unknown[]) => unknown) {
  let i = 0;
  for (let r = it.next(); !r.done; r = it.next()) yield* m(r.value, i++) as Iterable<unknown>;
}

/** The iterator-helper implementations (exported for tests; installed only where missing). */
export const iteratorHelpers: Record<string, (this: AnyIter, ...args: unknown[]) => unknown> = {
  map(f) {
    return mapGen(this, fn(f, "mapper"));
  },
  filter(f) {
    return filterGen(this, fn(f, "predicate"));
  },
  take(n) {
    return takeGen(this, count(n));
  },
  drop(n) {
    return dropGen(this, count(n));
  },
  flatMap(f) {
    return flatMapGen(this, fn(f, "mapper"));
  },
  toArray() {
    const out: unknown[] = [];
    for (let r = this.next(); !r.done; r = this.next()) out.push(r.value);
    return out;
  },
  forEach(f) {
    const m = fn(f, "callback");
    let i = 0;
    for (let r = this.next(); !r.done; r = this.next()) m(r.value, i++);
  },
  some(f) {
    const p = fn(f, "predicate");
    let i = 0;
    for (let r = this.next(); !r.done; r = this.next()) if (p(r.value, i++)) return true;
    return false;
  },
  every(f) {
    const p = fn(f, "predicate");
    let i = 0;
    for (let r = this.next(); !r.done; r = this.next()) if (!p(r.value, i++)) return false;
    return true;
  },
  find(f) {
    const p = fn(f, "predicate");
    let i = 0;
    for (let r = this.next(); !r.done; r = this.next()) if (p(r.value, i++)) return r.value;
    return undefined;
  },
  reduce(f, ...init) {
    const m = fn(f, "reducer");
    let i = 0;
    let acc: unknown;
    if (init.length > 0) acc = init[0];
    else {
      const first = this.next();
      if (first.done) throw new TypeError("Reduce of empty iterator with no initial value");
      acc = first.value;
      i = 1;
    }
    for (let r = this.next(); !r.done; r = this.next()) acc = m(acc, r.value, i++);
    return acc;
  },
};
for (const [name, impl] of Object.entries(iteratorHelpers)) if (typeof IteratorPrototype[name] !== "function") define(IteratorPrototype, name, impl);

// ArrayBuffer.prototype.transfer / transferToFixedLength (Node >= 21). Without them pdf.js throws
// "o.transferToFixedLength is not a function" part-way through an operator list.
const ABP = ArrayBuffer.prototype as unknown as Record<string, unknown>;
/** ArrayBuffer transfer implementation (exported for tests). */
export function transferImpl(this: ArrayBuffer, newLength?: number): ArrayBuffer {
  const len = newLength === undefined ? this.byteLength : count(newLength);
  if (len === this.byteLength) return structuredClone(this, { transfer: [this] });
  const out = new ArrayBuffer(len);
  new Uint8Array(out).set(new Uint8Array(this, 0, Math.min(len, this.byteLength)));
  structuredClone(this, { transfer: [this] }); // detach the source, as the native method does
  return out;
}
if (typeof ABP.transfer !== "function") define(ABP, "transfer", transferImpl);
if (typeof ABP.transferToFixedLength !== "function") define(ABP, "transferToFixedLength", transferImpl);

const U8 = Uint8Array as unknown as Record<string, unknown> & { prototype: Record<string, unknown> };
if (typeof U8.fromBase64 !== "function") {
  define(U8, "fromBase64", (s: string, opts?: { alphabet?: string }) => {
    if (typeof s !== "string") throw new TypeError("expected a string");
    return new Uint8Array(Buffer.from(s, opts?.alphabet === "base64url" ? "base64url" : "base64"));
  });
}
if (typeof U8.prototype.toBase64 !== "function") {
  define(U8.prototype, "toBase64", function (this: Uint8Array, opts?: { alphabet?: string }) {
    return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString(opts?.alphabet === "base64url" ? "base64url" : "base64");
  });
}

