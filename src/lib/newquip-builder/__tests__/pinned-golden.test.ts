import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import golden from "@/newquip/grower/__tests__/golden-legacy/original-template-evaluations.json";
import { evaluateDraft } from "@/newquip/grower/evaluate";
import { evaluationContext } from "@/lib/newquip-quotes/context";
import type { PinnedTemplate, QuoteDraft } from "@/newquip/grower/draft";
import { resolveCurrentPinnedTemplate } from "../template-store";
import { GROWER_TEMPLATE_KEY } from "../template-schema";
import { builderWorld } from "./builder-world";

// The pre-reconfiguration GOLDEN evaluations (the frozen original template) run through BOTH paths: built-in rules and the pinned, frozen rule set. Both must equal the golden file.
const config = { rooms: 12, widthM: 14.43, lengthM: 49.5, totalPens: 20, exclusions: {}, pigsPerRoom: 600, hospitalPens: 2, feederVariant: "STANDARD", penningPigSize: "SMALL", optionalEquipment: { cone_fans: false, controller: false, manure_plug: false, pad_cooling: false, control_panel: false, silo_weighing: false, emergency_windows: false }, quantityOverrides: { led_light: 38, feed_saver_mat: 18 }, selectedFeederType: "CCM", slattedFloorAreaM2: 120, estimatorQuantities: { feeder: 18, pvc_door: 2, bulk_tank: 1, cone_fans: 4, controller: 2, flex_auger: 1, cup_drinker: 54, manure_plug: 2, pad_cooling: 3, concrete_slat: 1320, control_panel: 2, silo_weighing: 2, emergency_windows: 2 }, selectedDrinkerType: "CUP_NEW", selectedPenningType: "PP_GREEN_VENTED", selectedFlooringType: "CONCRETE_1200X450X70", selectedLightingType: "FORTIS_1_2_5000K", quantityOverrideReasons: { led_light: "Test", feed_saver_mat: "Test" }, penningRunningMetresPerRoom: 20 };
const R = (n: number) => ({ reason: "Master workbook has no usable price. Temporary POC estimator value only.", unitPriceExVat: n });
const draft = (): QuoteDraft => ({ customerName: "Test Customer", siteName: "Test Farm 1", quoteType: "day_to_day", config, estimator: { charges: { delivery: 979992, installation: 1200000, concrete_slat_delivery: 250000 }, unitPrices: { flex_auger: 45000 }, assumptions: "Test", priceResolutions: { pvc_door: R(3000), led_light: R(881), cup_drinker: R(548), concrete_slat: R(203), feed_saver_mat: R(919) }, confirmedMappings: { feeder: "PNQ082", pvc_door: "NQ2114", bulk_tank: "SYSH-2750-3", concrete_slat: "NQ1161", feed_saver_mat: "ERT053" }, confirmedPackages: ["cup_drinker", "led_light"] } } as unknown as QuoteDraft);
const summary = (d: QuoteDraft) => { const b = evaluateDraft(d, evaluationContext(false)).budget!; return JSON.parse(JSON.stringify({ total: b.totals.subtotalExTax, incomplete: b.incomplete, blockers: b.blockers, warnings: b.warnings, lines: b.lines.map((l) => ({ k: l.itemKey, s: l.status, sku: l.sku, rev: l.revenueExTax, q: (l as { projectQuantity?: number }).projectQuantity ?? (l as { quantity?: number }).quantity, comps: (l.components ?? []).map((c) => [c.sku, c.quantity, c.status, c.revenueExTax]) })) })); };
const pinned = (d: QuoteDraft, pin: PinnedTemplate): QuoteDraft => ({ ...d, estimator: { ...d.estimator, pinnedTemplate: structuredClone(pin) } });
describe("golden evaluations: flag off (built-in) and flag on (pinned) are identical", () => {
  for (const k of ["NQ-Q-0007", "NQ-Q-0018"] as const) {
    it(`${k} shape equals the golden file on both paths`, async () => {
      const w = await builderWorld();
      const pin = await resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY);
      expect(summary(draft())).toEqual((golden as Record<string, unknown>)[k]);
      expect(summary(pinned(draft(), pin))).toEqual((golden as Record<string, unknown>)[k]);
    });
  }
});
