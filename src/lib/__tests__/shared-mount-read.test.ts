// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { sharedMountRead } from "../shared-mount-read";

const deferred = <T,>() => { let res!: (v: T) => void; const promise = new Promise<T>((r) => { res = r; }); return { promise, res }; };

describe("sharedMountRead", () => {
  it("shares one in-flight read between identical mount-time requests, and caches nothing afterwards", async () => {
    const d = deferred<number>(); const read = vi.fn(() => d.promise);
    const a = sharedMountRead("k1", read), b = sharedMountRead("k1", read);
    expect(read).toHaveBeenCalledTimes(1); d.res(5); expect(await Promise.all([a, b])).toEqual([5, 5]);
    await sharedMountRead("k1", read); expect(read).toHaveBeenCalledTimes(2); // completed: the next request reads again
  });
  it("different keys never share", async () => {
    const read = vi.fn(async () => 1); await Promise.all([sharedMountRead("x", read), sharedMountRead("y", read)]); expect(read).toHaveBeenCalledTimes(2);
  });
  it("any user input after a read started ends the sharing: a read after a change goes to the server for itself", async () => {
    const d = deferred<number>(); const read = vi.fn(() => d.promise);
    const a = sharedMountRead("k2", read);
    await new Promise((r) => setTimeout(r, 5)); window.dispatchEvent(new Event("pointerdown")); // the person clicked (e.g. saved a change)
    const b = sharedMountRead("k2", read);
    expect(read).toHaveBeenCalledTimes(2); d.res(1); await Promise.all([a, b]);
  });
});
