// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { evaluateDraft } from "@/newquip/grower/evaluate";
import { readyDraft } from "@/newquip/grower/__tests__/golden";
import { testPriceSource } from "@/newquip/grower/__tests__/test-snapshot";
import type { PinnedTemplate, QuoteDraft } from "@/newquip/grower/draft";
import { growerTemplateSections } from "@/newquip/grower/template";
import { GROWER_RULES } from "@/newquip/grower/rules";
import { buildBudgetCoverage } from "@/newquip/grower/budget-coverage";
import { GROWER_ITEM_KEYS } from "@/newquip/grower/types";
import { ExclusionsSection, LineDecisionsTable } from "@/app/newquip-grower/[id]/RepConfigSections";
import { ruleFor, ruleTableFor } from "../rule-table";
import { GROWER_RULES_DATA } from "../grower-rules-data";
import { contentHash } from "../canonical";
import type { RuleDef } from "../rule-schema";

// A pinned rule set may ADD an item the built-in Grower table does not have, or DROP built-in ones. Display and coverage must follow the quotation's own rule table and never throw.
afterEach(cleanup);
const ctx = { priceSource: testPriceSource(), withholdCost: false };
const EXTRA: RuleDef = {
  id: "GROWER-EXTRA-001", itemKey: "extra_widget", label: "Extra widget (added by the template)", sourceInputs: [], classification: "manual", mode: "manual", treatment: "estimator_input", overrideAllowed: true, estimatorEntry: true,
  historic: { quantityPerRoom: null, source: "n/a" }, evidence: "Added by a pinned template version.", confidence: "none", seanQuestion: "n/a",
};
const pinWith = (rules: RuleDef[]): PinnedTemplate => ({ templateVersionId: "tv", templateKey: "grower-house", version: 9, contentHash: "a".repeat(64), ruleSetVersionId: "rv", ruleSetContentHash: contentHash(rules), rules });
const pinnedDraft = (rules: RuleDef[], estimatorQuantity?: number): QuoteDraft => {
  const d = readyDraft();
  if (estimatorQuantity != null) d.config.estimatorQuantities = { ...d.config.estimatorQuantities, extra_widget: estimatorQuantity } as never;
  return { ...d, estimator: { ...d.estimator, pinnedTemplate: pinWith(rules) } };
};
const WITH_EXTRA = [...GROWER_RULES_DATA, EXTRA];
const WITHOUT_LIGHTS = GROWER_RULES_DATA.filter((r) => r.itemKey !== "led_light" && r.itemKey !== "pvc_door");

describe("rule table follows the quotation", () => {
  it("unpinned = built-in; pinned = its own, including an item the built-in table lacks; ruleFor never throws", () => {
    expect(ruleTableFor(readyDraft())).toBe(GROWER_RULES);
    const t = ruleTableFor(pinnedDraft(WITH_EXTRA));
    expect(t.find((r) => (r.itemKey as string) === "extra_widget")?.id).toBe("GROWER-EXTRA-001");
    expect(ruleFor(t, "extra_widget").treatment).toBe("estimator_input");
    expect(ruleFor(t, "no_such_item").estimatorEntry).toBe(true); // neutral fallback, no throw
    expect(ruleFor(GROWER_RULES, "extra_widget").treatment).toBe("estimator_input");
    const bad = { ...pinnedDraft(WITH_EXTRA), estimator: { ...readyDraft().estimator, pinnedTemplate: { ...pinWith(WITH_EXTRA), rules: "garbage" as never } } };
    expect(ruleTableFor(bad)).toEqual([]);
  });
});

describe("template sections and coverage with a pinned rule table", () => {
  it("default arguments are exactly the built-in behaviour (no extra section, no placeholder ids)", () => {
    const s = growerTemplateSections();
    expect(s.map((x) => x.name)).not.toContain("Additional items in this template");
    expect(s.flatMap((x) => x.ruleRefs).join(" ")).not.toContain("no rule in this template");
    expect(buildBudgetCoverage([], "2026-12-08")).toHaveLength(GROWER_ITEM_KEYS.length);
  });
  it("a pinned rule set that ADDS an item lists it; one that DROPS built-in items does not throw", () => {
    const withExtra = growerTemplateSections(ruleTableFor(pinnedDraft(WITH_EXTRA)));
    expect(withExtra[withExtra.length - 1]).toMatchObject({ name: "Additional items in this template", ruleRefs: ["GROWER-EXTRA-001"] });
    const dropped = growerTemplateSections(ruleTableFor(pinnedDraft(WITHOUT_LIGHTS)));
    expect(dropped.find((x) => x.name === "Lighting")!.ruleRefs).toEqual(["(no rule in this template)"]);
    expect(dropped.find((x) => x.name === "Doors")!.ruleRefs).toEqual(["(no rule in this template)"]);
  });
  it("coverage gets an explicit 'no price source' row for the added item and keeps every built-in row", () => {
    const rows = buildBudgetCoverage([], "2026-12-08", ruleTableFor(pinnedDraft(WITH_EXTRA)));
    expect(rows).toHaveLength(GROWER_ITEM_KEYS.length + 1);
    const x = rows.find((r) => r.itemKey === "extra_widget")!;
    expect(x).toMatchObject({ label: "Extra widget (added by the template)", state: "NO_PRICE_SOURCE", approvedPriceReady: false, quantityRule: "Entered by the Rep. No approved engineering rule." });
    expect(buildBudgetCoverage([], "2026-12-08", ruleTableFor(pinnedDraft(WITHOUT_LIGHTS)))).toHaveLength(GROWER_ITEM_KEYS.length); // dropped rules fall back to built-in wording
  });
});

describe("quote screens render a pinned rule set without throwing", () => {
  const edit = () => undefined;
  it("LineDecisionsTable and ExclusionsSection with an item the built-in table lacks (and a table missing built-in items)", () => {
    for (const rules of [WITH_EXTRA, WITHOUT_LIGHTS]) {
      const draft = pinnedDraft(rules, 3); const ev = evaluateDraft(draft, ctx);
      expect(ev.calc.valid).toBe(true);
      if (rules === WITH_EXTRA) expect(ev.calc.lines.map((l) => l.itemKey as string)).toContain("extra_widget");
      render(createElement("div", null,
        createElement(LineDecisionsTable, { draft, ev, edit, roles: new Set(["estimator"]), editable: true, mode: "rep", quantitiesEditable: true }),
        createElement(ExclusionsSection, { draft, ev, edit })));
      if (rules === WITH_EXTRA) expect(screen.getAllByText(/Extra widget/).length).toBeGreaterThan(0);
      cleanup();
    }
  });
  it("the same screens for an UNPINNED quotation are unchanged (built-in table)", () => {
    const draft = readyDraft(); const ev = evaluateDraft(draft, ctx);
    render(createElement(LineDecisionsTable, { draft, ev, edit, roles: new Set(["rep"]), editable: true, mode: "rep", quantitiesEditable: true }));
    expect(screen.getAllByText(/GROWER-LIGHT-001/).length).toBe(1);
  });
});
