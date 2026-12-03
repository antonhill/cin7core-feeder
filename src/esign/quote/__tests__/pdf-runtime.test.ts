import { describe, expect, it } from "vitest";
import { iteratorFrom, iteratorHelpers, transferImpl, transferToFixedLengthImpl, SHIMS_ALLOWED } from "../pdf-runtime-shims";
import { inspectPdf } from "../pdf-hygiene";
import { buildPdf, buildPdf15, page, textOps } from "./fixtures/pdf-builder";

// CI runs Node 20; unpdf 1.9.1 / pdf.js 6.4.299 declare Node >= 22. See pdf-runtime-shims.ts.
const nums = () => [1, 2, 3, 4][Symbol.iterator]() as unknown as Iterator<number>;
const call = (name: string, ...a: unknown[]) => iteratorHelpers[name].call(nums() as never, ...a);

/** An iterator that records whether return() was called. */
function tracked(values: number[]) {
  let i = 0;
  const state = { closed: false };
  const it = {
    next: () => (i < values.length ? { done: false, value: values[i++] } : { done: true, value: undefined }),
    return: () => {
      state.closed = true;
      return { done: true, value: undefined };
    },
  };
  return { it, state };
}

describe("runtime shims: gating", () => {
  it("shims are allowed only on Node < 22 (production Node 22/24 never installs them)", () => {
    expect(SHIMS_ALLOWED).toBe(Number(process.versions.node.split(".")[0]) < 22);
  });
  it("a global Iterator exists after loading the PDF module (native on >= 22, shim on 20)", () => {
    const I = (globalThis as Record<string, unknown>).Iterator as { from?: unknown; prototype: object };
    expect(typeof I).toBe("function");
    expect(typeof I.from).toBe("function");
    expect(Object.prototype.toString.call(Object.create(I.prototype))).toBe("[object Iterator]");
  });
  it("Uint8Array base64 methods are NOT shimmed (native where present, absent otherwise)", () => {
    const U8 = Uint8Array as unknown as { fromBase64?: unknown };
    if (SHIMS_ALLOWED) expect(U8.fromBase64).toBeUndefined();
    else expect(["function", "undefined"]).toContain(typeof U8.fromBase64);
  });
  it("an XFA form (the pdf.js path that would need base64) fails hygiene", async () => {
    const r = await inspectPdf(buildPdf15({ content: textOps([[50, 780, "x"]]), catalogExtra: " /AcroForm << /Fields [] /XFA (x) >>" }));
    expect(r.hygiene.status).toBe("FAIL");
  });
});

describe("runtime shims: implementations", () => {
  it("iterator helpers follow the TC39 semantics pdf.js relies on", () => {
    const arr = (x: unknown) => [...(x as Iterable<unknown>)];
    expect(arr(call("map", (v: number) => v * 2))).toEqual([2, 4, 6, 8]);
    expect(arr(call("filter", (v: number) => v % 2 === 0))).toEqual([2, 4]);
    expect(arr(call("take", 2))).toEqual([1, 2]);
    expect(arr(call("drop", 3))).toEqual([4]);
    expect(arr(call("flatMap", (v: number) => [v, v]))).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    expect(call("toArray")).toEqual([1, 2, 3, 4]);
    expect(call("some", (v: number) => v > 3)).toBe(true);
    expect(call("every", (v: number) => v > 3)).toBe(false);
    expect(call("find", (v: number) => v > 2)).toBe(3);
    expect(call("reduce", (a: number, v: number) => a + v)).toBe(10);
    expect(call("reduce", (a: number, v: number) => a + v, 5)).toBe(15);
    expect(() => call("take", -1)).toThrow(RangeError);
    expect(() => iteratorHelpers.reduce.call([][Symbol.iterator]() as never, (a: number) => a)).toThrow(TypeError);
  });

  it.each<[string, (it: never) => unknown]>([
    ["some", (it) => iteratorHelpers.some.call(it, (v: number) => v === 2)],
    ["every", (it) => iteratorHelpers.every.call(it, (v: number) => v < 2)],
    ["find", (it) => iteratorHelpers.find.call(it, (v: number) => v === 2)],
    ["take", (it) => [...(iteratorHelpers.take.call(it, 2) as Iterable<unknown>)]],
    ["map, consumer stops early", (it) => {
      for (const v of iteratorHelpers.map.call(it, (x: number) => x) as Iterable<number>) if (v === 2) break;
    }],
    ["filter, callback throws", (it) => {
      try {
        Array.from(
          iteratorHelpers.filter.call(it, () => {
            throw new Error("boom");
          }) as Iterable<unknown>,
        );
      } catch {
        /* expected */
      }
    }],
  ])("%s closes the underlying iterator on early exit", (_, f) => {
    const { it, state } = tracked([1, 2, 3, 4]);
    f(it as never);
    expect(state.closed).toBe(true);
  });

  it("a fully consumed iterator is not closed", () => {
    const { it, state } = tracked([1, 2]);
    Array.from(iteratorHelpers.map.call(it as never, (x: number) => x) as Iterable<unknown>);
    expect(state.closed).toBe(false);
  });

  it("Iterator.from wraps a plain iterator with the helper prototype and forwards return()", () => {
    const { it, state } = tracked([1, 2, 3]);
    const w = iteratorFrom(it) as { next: () => IteratorResult<number>; return: () => unknown };
    expect(Object.getPrototypeOf(w)).toBe(Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())));
    expect(w.next().value).toBe(1);
    w.return();
    expect(state.closed).toBe(true);
    const native = [1][Symbol.iterator]();
    expect(iteratorFrom(native)).toBe(native);
    expect(iteratorFrom([7, 8]) as Iterator<number>).toBeDefined();
    expect(() => iteratorFrom(null)).toThrow(TypeError);
  });

  it("transfer copies, resizes and detaches; transferToFixedLength always returns a fixed-length buffer", () => {
    const src = new Uint8Array([1, 2, 3, 4]).buffer;
    const out = transferImpl.call(src, 2);
    expect([...new Uint8Array(out)]).toEqual([1, 2]);
    expect(src.byteLength).toBe(0);
    const ctor = ArrayBuffer as unknown as new (n: number, o: { maxByteLength: number }) => ArrayBuffer & { resizable: boolean };
    const r1 = new ctor(4, { maxByteLength: 16 });
    expect((transferImpl.call(r1) as unknown as { resizable: boolean }).resizable).toBe(true);
    const r2 = new ctor(4, { maxByteLength: 16 });
    new Uint8Array(r2).set([5, 6, 7, 8]);
    const fixed = transferToFixedLengthImpl.call(r2) as ArrayBuffer & { resizable: boolean };
    expect(fixed.resizable).toBe(false);
    expect([...new Uint8Array(fixed)]).toEqual([5, 6, 7, 8]);
    expect(r2.byteLength).toBe(0);
  });
});

describe("pdf.js integrity: a silently truncated operator list fails closed", () => {
  it("with ArrayBuffer.prototype.transferToFixedLength missing, hygiene FAILs rather than PASSes", async () => {
    const ABP = ArrayBuffer.prototype as unknown as Record<string, unknown>;
    const saved = Object.getOwnPropertyDescriptor(ABP, "transferToFixedLength");
    delete ABP.transferToFixedLength;
    try {
      const hidden = await inspectPdf(buildPdf15({ content: textOps([[50, 780, "Total 125.00"]], "BT 3 Tr ET") }));
      expect(hidden.hygiene.status).toBe("FAIL");
      const clean = await inspectPdf(buildPdf([page([[[50, "Synthetic quotation"]]])]));
      expect(clean.hygiene.status).toBe("FAIL");
      expect(clean.hygiene.violations).toContainEqual(expect.objectContaining({ code: "PARSE_ERROR", layer: "structure" }));
    } finally {
      if (saved) Object.defineProperty(ABP, "transferToFixedLength", saved);
    }
    expect((await inspectPdf(buildPdf([page([[[50, "Synthetic quotation"]]])]))).hygiene.status).toBe("PASS");
  });
});
