import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { allowAll, supabaseThrottle, THROTTLES, throttleSubjectHash } from "@/esign/throttle";

function db(result: { data?: unknown; error?: unknown } | Error) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const client = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (result instanceof Error) throw result;
      return result;
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

describe("e-sign throttles", () => {
  it("count through esign_rate_limit_hit with a hashed, domain-separated subject (no ids in clear)", async () => {
    const d = db({ data: true, error: null });
    expect(await supabaseThrottle(d.client)("send_org", "org-1")).toBe(true);
    expect(d.calls).toEqual([
      { fn: "esign_rate_limit_hit", args: { p_scope: "key", p_subject_hash: throttleSubjectHash("send_org", "org-1"), p_window_seconds: 900, p_max: 10 } },
    ]);
    expect(JSON.stringify(d.calls)).not.toContain("org-1");
    expect(throttleSubjectHash("send_org", "x")).not.toBe(throttleSubjectHash("send_user", "x"));
  });

  it.each([
    ["over the limit", { data: false, error: null }],
    ["an RPC error", { data: null, error: { code: "42501" } }],
    ["a non-boolean reply", { data: "true", error: null }],
    ["a thrown error", new Error("network")],
  ])("fail closed on %s", async (_n, r) => {
    expect(await supabaseThrottle(db(r as never).client)("cancel_org", "org-1")).toBe(false);
  });

  it("an empty subject is refused without a call", async () => {
    const d = db({ data: true, error: null });
    expect(await supabaseThrottle(d.client)("download_user", "")).toBe(false);
    expect(d.calls).toEqual([]);
  });

  it("allowAll counts every limit and needs all of them", async () => {
    const seen: string[] = [];
    const t = async (n: string) => (seen.push(n), n !== "send_user");
    expect(await allowAll(t as never, [["send_org", "o"], ["send_user", "u"]])).toBe(false);
    expect(seen).toEqual(["send_org", "send_user"]);
  });

  it("limits stay within the 0131 counter's bounds", () => {
    for (const { windowSeconds, max } of Object.values(THROTTLES)) {
      expect(windowSeconds).toBeGreaterThanOrEqual(1);
      expect(windowSeconds).toBeLessThanOrEqual(86400);
      expect(max).toBeGreaterThanOrEqual(1);
    }
  });
});
