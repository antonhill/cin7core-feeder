import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { readyDraft } from "@/newquip/grower/__tests__/golden";
import type { QuoteDraft } from "@/newquip/grower/draft";
import { applyEstimatorPricing, attestEstimatorRates, recordManualPriceEvidence, verifyEstimatorCosts } from "@/lib/newquip-quotes/pricing-store";
import { resolveCurrentPinnedTemplate } from "../template-store";
import { GROWER_TEMPLATE_KEY } from "../template-schema";
import { builderWorld } from "./builder-world";

// Every pricing write goes through ONE persistence path (persist). For a pinned quotation it re-verifies the pin first: a tampered pin makes the write fail before any build or RPC.
const refused = /no longer matches what was published/;
const viewer = { roles: new Set(["estimator", "manager"]), canSeeCost: true } as never;
async function setup(opts: { pinned: boolean; tamper?: boolean }) {
  const w = await builderWorld();
  const pin = await resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY);
  const draft: QuoteDraft = opts.pinned ? { ...readyDraft(), estimator: { ...readyDraft().estimator, pinnedTemplate: structuredClone(pin) } } : readyDraft();
  if (opts.tamper) (draft.estimator.pinnedTemplate!.rules.find((r) => r.itemKey === "led_light")!.default as { divisor: number }).divisor = 1;
  w.tables.newquip_quotes = [{ id: "q1", org_id: "o1", quote_ref: "NQ-Q-0400", revision: 1, state: "ESTIMATOR_REVIEW", draft, draft_hash: "h", template_version_id: opts.pinned ? pin.templateVersionId : null }];
  const rpc = vi.fn(async () => ({ data: null, error: null }));
  const real = w.db as unknown as { from: (t: string) => unknown };
  const db = { from: real.from, rpc } as never;
  return { db, rpc };
}
const writers: Array<[string, (db: never) => Promise<{ ok: boolean; errors?: string[] }>]> = [
  ["applyEstimatorPricing", (db) => applyEstimatorPricing(db, "o1", "q1", viewer, "e@x", null, "switch off") as never],
  ["verifyEstimatorCosts", (db) => verifyEstimatorCosts(db, "o1", "q1", viewer, "e@x", [] as never, "evidence") as never],
  ["attestEstimatorRates", (db) => attestEstimatorRates(db, "o1", "q1", viewer, "e@x", [], "evidence") as never],
  ["recordManualPriceEvidence", (db) => recordManualPriceEvidence(db, "o1", "q1", viewer, "e@x", []) as never],
];

describe("pricing writes re-verify the pin", () => {
  for (const [name, run] of writers) {
    it(`${name}: a tampered pin fails before the build step and before any RPC`, async () => {
      const { db, rpc } = await setup({ pinned: true, tamper: true });
      const r = await run(db);
      expect(r.ok).toBe(false); expect(r.errors?.join(" ")).toMatch(refused);
      expect(rpc).not.toHaveBeenCalled();
    });
    it(`${name}: an intact pin passes verification (the write then proceeds to its normal rules); an unpinned quotation is unaffected`, async () => {
      for (const pinned of [true, false]) {
        const { db } = await setup({ pinned });
        const r = await run(db);
        expect(r.errors?.join(" ") ?? "").not.toMatch(refused); // not refused by the pin check: any outcome here is the writer's own rules (e.g. pricing not switched on)
      }
    });
  }
  it("recordManualPriceEvidence specifically: tampered refused, intact reaches the writer's own check", async () => {
    const bad = await setup({ pinned: true, tamper: true });
    expect((await recordManualPriceEvidence(bad.db, "o1", "q1", viewer, "e@x", [])).ok).toBe(false);
    const good = await setup({ pinned: true });
    const r = await recordManualPriceEvidence(good.db, "o1", "q1", viewer, "e@x", []);
    expect(r).toMatchObject({ ok: false, errors: ["Supplier pricing is not switched on for this quotation."] }); // past the pin check, into the normal rule
  });
});
