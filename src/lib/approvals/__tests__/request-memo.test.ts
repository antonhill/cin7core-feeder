import { describe, expect, it, vi } from "vitest";
import { RequestMemo, roleRows } from "../request-memo";

describe("RequestMemo: one authorisation, never shared", () => {
  it("runs a read once per key and shares its result within the same memo", async () => {
    const memo = new RequestMemo(); const read = vi.fn(async () => 7);
    expect(await Promise.all([memo.once("a", read), memo.once("a", read), memo.once("a", read)])).toEqual([7, 7, 7]);
    expect(read).toHaveBeenCalledTimes(1);
    await memo.once("b", read); expect(read).toHaveBeenCalledTimes(2);
  });
  it("a new memo (the next request) reads again, so nothing is stale across requests", async () => {
    const read = vi.fn(async () => 1);
    await new RequestMemo().once("a", read); await new RequestMemo().once("a", read);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("roleRows reads the table once with a memo and every time without one", async () => {
    const eq = vi.fn(async () => ({ data: [], error: null })); const db = { from: () => ({ select: () => ({ eq }) }) } as never;
    const memo = new RequestMemo();
    await roleRows(db, "org", memo); await roleRows(db, "org", memo); expect(eq).toHaveBeenCalledTimes(1);
    await roleRows(db, "org"); await roleRows(db, "org"); expect(eq).toHaveBeenCalledTimes(3);
  });
});
