/**
 * PRODUCTION MUST RUN NODE >= 22. unpdf 1.9.1 ("engines": ">=22") bundles pdf.js 6.4.299 (pdfjs-dist
 * ">=22.13.0 || >=24"). These shims exist ONLY so that CI on Node 20 exercises the real PDF code
 * paths. They are installed only when the Node major version is below 22 AND the runtime genuinely
 * lacks the API, so a Node 22/24 deployment never runs any of them.
 *
 * Root cause they address (observed on Node 20.20): pdf.js's own Iterator.prototype.join shim reads
 * the GLOBAL `Iterator`, which does not exist before Node 22, so loading pdf.js threw "ReferenceError:
 * Iterator is not defined"; and pdf.js calls ArrayBuffer.prototype.transferToFixedLength (Node >= 21)
 * while building operator lists, without which getOperatorList silently returned an EMPTY list.
 * (pdf-hygiene.ts also fails closed on such truncation on any runtime.)
 *
 * Deliberately NOT shimmed: Uint8Array.fromBase64 / toBase64. pdf.js uses them only for XFA and the
 * signature editor, both refused by hygiene; if pdf.js ever calls them on Node 20 it throws, and
 * hygiene fails closed with PARSE_ERROR.
 */

const nodeMajor = Number((typeof process !== "undefined" && process.versions?.node ? process.versions.node : "99").split(".")[0]);
/** True only on Node < 22, where the shims below may be installed. */
export const SHIMS_ALLOWED = Number.isFinite(nodeMajor) && nodeMajor < 22;

type AnyIter = Iterator<unknown> & { return?: (v?: unknown) => IteratorResult<unknown> };

const g = globalThis as unknown as Record<string, unknown>;
const IteratorPrototype = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())) as Record<PropertyKey, unknown>;

function define(target: object, name: PropertyKey, value: unknown): void {
  Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
}

/** Closes an iterator early (spec IteratorClose). */
function closeIter(it: AnyIter): void {
  if (typeof it.return === "function") it.return();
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

/**
 * Lazy helper: maps each value to zero or more outputs. The underlying iterator is closed if the
 * consumer stops early (return() on the generator), if a callback throws, or when `limit` values
 * have been taken.
 */
function* lazy(it: AnyIter, body: (v: unknown, i: number) => Iterable<unknown>, limit = Infinity): Generator<unknown> {
  let i = 0;
  let exhausted = false;
  try {
    while (i < limit) {
      const r = it.next();
      if (r.done) {
        exhausted = true;
        return;
      }
      yield* body(r.value, i++);
    }
  } finally {
    if (!exhausted) closeIter(it);
  }
}

/** Eager helper: consumes until a result is known, closing the iterator on short-circuit or throw. */
function eager<T>(it: AnyIter, step: (v: unknown, i: number) => { value: T } | undefined, end: () => T): T {
  let i = 0;
  for (;;) {
    const r = it.next();
    if (r.done) return end();
    let res: { value: T } | undefined;
    try {
      res = step(r.value, i++);
    } catch (e) {
      closeIter(it);
      throw e;
    }
    if (res) {
      closeIter(it);
      return res.value;
    }
  }
}

/** The iterator-helper implementations (exported for tests; installed only on Node < 22 where missing). */
export const iteratorHelpers: Record<string, (this: AnyIter, ...args: unknown[]) => unknown> = {
  map(f) {
    const m = fn(f, "mapper");
    return lazy(this, (v, i) => [m(v, i)]);
  },
  filter(f) {
    const p = fn(f, "predicate");
    return lazy(this, (v, i) => (p(v, i) ? [v] : []));
  },
  take(n) {
    const limit = count(n);
    return lazy(this, (v) => [v], limit);
  },
  drop(n) {
    const skip = count(n);
    return lazy(this, (v, i) => (i < skip ? [] : [v]));
  },
  flatMap(f) {
    const m = fn(f, "mapper");
    return lazy(this, (v, i) => m(v, i) as Iterable<unknown>);
  },
  toArray() {
    const out: unknown[] = [];
    for (let r = this.next(); !r.done; r = this.next()) out.push(r.value);
    return out;
  },
  forEach(f) {
    const m = fn(f, "callback");
    eager(this, (v, i) => void m(v, i), () => undefined);
  },
  some(f) {
    const p = fn(f, "predicate");
    return eager(this, (v, i) => (p(v, i) ? { value: true } : undefined), () => false);
  },
  every(f) {
    const p = fn(f, "predicate");
    return eager(this, (v, i) => (p(v, i) ? undefined : { value: false }), () => true);
  },
  find(f) {
    const p = fn(f, "predicate");
    return eager<unknown>(this, (v, i) => (p(v, i) ? { value: v } : undefined), () => undefined);
  },
  reduce(f, ...init) {
    const m = fn(f, "reducer");
    let started = init.length > 0;
    let acc: unknown = started ? init[0] : undefined;
    return eager(
      this,
      (v, i) => {
        if (!started) {
          acc = v;
          started = true;
        } else acc = m(acc, v, i);
        return undefined;
      },
      () => {
        if (!started) throw new TypeError("Reduce of empty iterator with no initial value");
        return acc;
      },
    );
  },
};

/** Iterator.from: returns an iterator inheriting the helper prototype, wrapping if needed. Exported for tests. */
export function iteratorFrom(obj: unknown): unknown {
  if (obj === null || obj === undefined) throw new TypeError("Iterator.from requires an object or string");
  const o = Object(obj) as Record<PropertyKey, unknown>;
  const getIter = o[Symbol.iterator];
  const it = (typeof getIter === "function" ? (getIter as () => AnyIter).call(obj) : obj) as AnyIter;
  if (!it || typeof it.next !== "function") throw new TypeError("not an iterator");
  if (Object.prototype.isPrototypeOf.call(IteratorPrototype, it)) return it;
  const wrapper = Object.create(IteratorPrototype) as Record<string, unknown>;
  define(wrapper, "next", (...a: unknown[]) => (it.next as (...x: unknown[]) => unknown).apply(it, a));
  define(wrapper, "return", () => (typeof it.return === "function" ? it.return() : { done: true, value: undefined }));
  return wrapper;
}

function copyAndDetach(src: ArrayBuffer, newLength: number | undefined, keepResizable: boolean): ArrayBuffer {
  const len = newLength === undefined ? src.byteLength : count(newLength);
  const s = src as unknown as { resizable?: boolean; maxByteLength?: number };
  const out =
    keepResizable && s.resizable === true
      ? new (ArrayBuffer as unknown as new (n: number, o: { maxByteLength: number }) => ArrayBuffer)(len, { maxByteLength: Math.max(len, s.maxByteLength ?? len) })
      : new ArrayBuffer(len);
  new Uint8Array(out).set(new Uint8Array(src, 0, Math.min(len, src.byteLength)));
  structuredClone(src, { transfer: [src] }); // detach the source, as the native method does
  return out;
}
/** ArrayBuffer.prototype.transfer (exported for tests): keeps resizability, detaches the source. */
export function transferImpl(this: ArrayBuffer, newLength?: number): ArrayBuffer {
  return copyAndDetach(this, newLength, true);
}
/** ArrayBuffer.prototype.transferToFixedLength (exported for tests): always a FIXED-length buffer. */
export function transferToFixedLengthImpl(this: ArrayBuffer, newLength?: number): ArrayBuffer {
  return copyAndDetach(this, newLength, false);
}

if (SHIMS_ALLOWED) {
  if (typeof g.Iterator === "undefined") {
    const IteratorCtor = function Iterator() {
      throw new TypeError("Iterator is an abstract class");
    } as unknown as Record<string, unknown> & { prototype: unknown };
    IteratorCtor.prototype = IteratorPrototype;
    define(IteratorCtor, "from", iteratorFrom);
    define(g, "Iterator", IteratorCtor);
  }
  if (!(Symbol.toStringTag in IteratorPrototype)) define(IteratorPrototype, Symbol.toStringTag, "Iterator");
  for (const [name, impl] of Object.entries(iteratorHelpers)) if (typeof IteratorPrototype[name] !== "function") define(IteratorPrototype, name, impl);
  const ABP = ArrayBuffer.prototype as unknown as Record<string, unknown>;
  if (typeof ABP.transfer !== "function") define(ABP, "transfer", transferImpl);
  if (typeof ABP.transferToFixedLength !== "function") define(ABP, "transferToFixedLength", transferToFixedLengthImpl);
}
