import { describe, expect, it } from "vitest";
import { iteratorHelpers, transferImpl } from "../pdf-runtime-shims";
import { inspectPdf } from "../pdf-hygiene";
import { buildPdf, buildPdf15, page, textOps } from "./fixtures/pdf-builder";

// CI runs Node 20; unpdf 1.9.1 / pdf.js 6.4.299 declare Node >= 22. See pdf-runtime-shims.ts.
const it3 = () => [1, 2, 3, 4][Symbol.iterator]() as unknown as Iterator<number> & Record<string, unknown>;
const call = (name: string, ...a: unknown[]) => iteratorHelpers[name].call(it3() as never, ...a);

describe("runtime shims (used only where the runtime lacks the API)", () => {
  it("a global Iterator exists after loading the PDF module", () => {
    expect(typeof (globalThis as Record<string, unknown>).Iterator).toBe("function");
  });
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
  it("ArrayBuffer transfer copies, resizes and detaches the source", () => {
    const src = new Uint8Array([1, 2, 3, 4]).buffer;
    const out = transferImpl.call(src, 2);
    expect([...new Uint8Array(out)]).toEqual([1, 2]);
    expect(src.byteLength).toBe(0);
    const same = new Uint8Array([9, 8]).buffer;
    expect([...new Uint8Array(transferImpl.call(same))]).toEqual([9, 8]);
    expect(same.byteLength).toBe(0);
  });
});

describe("pdf.js integrity: a silently truncated operator list fails closed", () => {
  it("with ArrayBuffer.prototype.transferToFixedLength missing (as on Node 20 without the shim), hygiene FAILs rather than PASSes", async () => {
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
