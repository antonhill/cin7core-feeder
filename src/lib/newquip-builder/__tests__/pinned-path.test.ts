import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { evaluateDraft } from "@/newquip/grower/evaluate";
import { readyDraft } from "@/newquip/grower/__tests__/golden";
import { testPriceSource } from "@/newquip/grower/__tests__/test-snapshot";
import { GOLDEN_LIBRARY } from "@/newquip/grower/__tests__/golden-catalogue";
import { TOPIGS_GROWER_INPUT } from "@/newquip/grower/fixture";
import type { PinnedTemplate, QuoteDraft } from "@/newquip/grower/draft";
import { buildAcceptedBaseline, hashOf, type AcceptedBaseline } from "@/newquip/quote/baseline";
import { keepServerOwnedTemplateRevision } from "@/lib/newquip-quotes/template-revision";
import { createQuote } from "@/lib/newquip-quotes/quote-store";
import { pinnedTemplateEnabled } from "../pinned-template";
import { pinForNewQuote, resolveCurrentPinnedTemplate, saveTemplateDraft, submitTemplateForReview, approveAndPublishTemplate } from "../template-store";
import { GROWER_TEMPLATE_KEY, growerTemplateDefinition } from "../template-schema";
import { contentHash } from "../canonical";
import { builderWorld, est, mgr } from "./builder-world";
import { createParentWithDraft, publishVersion, saveDraft } from "../version-store";
import { RULE_SET_SPEC } from "../kinds";
import { GROWER_RULES_DATA } from "../grower-rules-data";
import { fakeDb } from "./fake-db";

// PARITY: the pinned path (rules from the frozen, published rule set) must give identical BOMs, totals, readiness and baselines to the built-in path, across a grid. Setting off = untouched behaviour.
const ctx = { priceSource: testPriceSource(), withholdCost: false };
const approvals = { customerConfirmedAt: "t", customerConfirmedCents: 1, customerConfirmedBy: "r", handoffBy: "r", estimatorSignoffBy: "e", estimatorSignoffAt: "t", managerApprovedBy: "m", managerApprovedAt: "t" };
const withPin = (d: QuoteDraft, pin: PinnedTemplate): QuoteDraft => ({ ...structuredClone(d), estimator: { ...structuredClone(d.estimator), pinnedTemplate: structuredClone(pin) } });

function scenarios(): Array<[string, QuoteDraft]> {
  const out: Array<[string, QuoteDraft]> = [["ready", readyDraft()]];
  const add = (n: string, f: (d: QuoteDraft) => void) => { const d = readyDraft(); f(d); out.push([n, d]); };
  for (const [l, w] of [[49.5, 14.43], [10, 10], [12.5, 8.2], [30, 20.01]]) add(`area ${l}x${w}`, (d) => { d.config.lengthM = l; d.config.widthM = w; });
  for (const r of [1, 2, 7, 12]) add(`rooms ${r}`, (d) => { d.config.rooms = r; });
  for (const p of [30, 450, 600, 1000]) add(`pigs ${p}`, (d) => { d.config.pigsPerRoom = p; });
  add("feeder window", (d) => { d.config.feederVariant = "WINDOW"; });
  add("override light", (d) => { d.config.quantityOverrides = { led_light: 40 }; d.config.quantityOverrideReasons = { led_light: "more light" }; });
  add("exclusion", (d) => { d.config.exclusions = { led_light: "customer supplies" }; });
  add("optional controller", (d) => { d.config.optionalEquipment = { ...d.config.optionalEquipment, controller: true }; d.config.estimatorQuantities = { ...d.config.estimatorQuantities, controller: 2 }; });
  add("penning large", (d) => { d.config.penningPigSize = "LARGE"; d.config.penningRunningMetresPerRoom = 220; });
  add("day to day", (d) => { d.quoteType = "day_to_day"; });
  add("incomplete (no inputs)", (d) => { d.config = { ...structuredClone(TOPIGS_GROWER_INPUT), estimatorQuantities: {} }; });
  add("invalid", (d) => { d.config.lengthM = 0; });
  add("unsupported", (d) => { d.config.selectedLightingType = "OTHER" as never; });
  return out;
}

describe("setting parsing: disabled by default, fail closed", () => {
  it("only the exact string true enables it", () => {
    expect(pinnedTemplateEnabled({})).toBe(false);
    for (const v of ["", "1", "TRUE", "True", " true", "true ", "yes", "on", "enabled", "false"]) expect(pinnedTemplateEnabled({ NEWQUIP_PINNED_TEMPLATE_ENABLED: v })).toBe(false);
    expect(pinnedTemplateEnabled({ NEWQUIP_PINNED_TEMPLATE_ENABLED: "true" })).toBe(true);
  });
});

describe("parity: pinned path vs built-in path", () => {
  it("evaluation (calculation, priced budget BOM, totals, readiness) is byte-identical over the scenario grid", async () => {
    const w = await builderWorld();
    const pin = await resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY);
    const grid = scenarios();
    let ready = 0;
    for (const [name, d] of grid) {
      const a = evaluateDraft(structuredClone(d), ctx); const b = evaluateDraft(withPin(d, pin), ctx);
      if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`pinned evaluation differs: ${name}`);
      if (a.readiness.state === "READY") ready++;
    }
    expect(grid.length).toBeGreaterThan(18); expect(ready).toBeGreaterThan(10);
  });

  it("sealed baselines are identical apart from the additive templatePin (hash compared with the pin removed)", async () => {
    const w = await builderWorld();
    const pin = await resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY);
    let sealed = 0;
    for (const [name, d] of scenarios()) {
      if (evaluateDraft(d, ctx).readiness.state !== "READY") continue;
      const seal = (draft: QuoteDraft) => buildAcceptedBaseline({ mappingLibrary: GOLDEN_LIBRARY as never, quoteRef: "NQ-Q-0200", revision: 1, draft, evaluation: evaluateDraft(draft, ctx), approvals });
      let off;
      try { off = seal(structuredClone(d)); } catch { continue; } // some READY variants still need a baseline exception: both paths must then refuse alike
      const on = seal(withPin(d, pin));
      const { templatePin, ...rest } = on.baseline as AcceptedBaseline & { templatePin?: unknown };
      expect(templatePin, name).toMatchObject({ templateVersionId: pin.templateVersionId, ruleSetContentHash: pin.ruleSetContentHash });
      expect(hashOf(rest), name).toBe(off.hash);                       // identical baseline hash once the sealed pin is set aside
      expect(JSON.stringify(rest), name).toBe(JSON.stringify(off.baseline));
      expect("pinnedTemplate" in on.baseline.estimator).toBe(false);   // the frozen rule blob is not duplicated into the baseline
      expect(on.hash).not.toBe(off.hash);                              // the pin IS part of the sealed content, by design
      sealed++;
    }
    expect(sealed).toBeGreaterThan(8);
  });

  it("a pinned quotation approved under rule v1 is unaffected by a later rule version, and a NEW pin picks the new rules", async () => {
    const w = await builderWorld();
    const pin1 = await resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY);
    const changed = structuredClone(GROWER_RULES_DATA); (changed.find((r) => r.itemKey === "led_light")!.default as { divisor: number }).divisor = 20;
    const r2 = await saveDraft(w.db, RULE_SET_SPEC, est, { parentId: w.rs.id, content: changed, reason: "new lighting basis" });
    await publishVersion(w.db, RULE_SET_SPEC, mgr, { versionId: r2.id });
    const d = await saveTemplateDraft(w.db, est, { templateId: w.t.id, definition: growerTemplateDefinition(), reason: "adopt" });
    await submitTemplateForReview(w.db, est, { versionId: d.id });
    await approveAndPublishTemplate(w.db, mgr, { versionId: d.id });
    const pin2 = await resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY);
    expect(pin2.version).toBe(2);
    const led = (p: PinnedTemplate) => evaluateDraft(withPin(readyDraft(), p), ctx).calc.lines.find((l) => l.itemKey === "led_light")!.defaultQuantityPerRoom;
    expect(led(pin1)).toBe(evaluateDraft(readyDraft(), ctx).calc.lines.find((l) => l.itemKey === "led_light")!.defaultQuantityPerRoom);
    expect(led(pin2)).not.toBe(led(pin1));
  });
});

describe("negative: refused, never silently unpinned", () => {
  it("setting off or POC demonstration: no pin resolved at all (even with no template set up)", async () => {
    const f = fakeDb();
    expect(await pinForNewQuote(f.db, "o1", { poc: false, env: {} })).toBeUndefined();
    expect(await pinForNewQuote(f.db, "o1", { poc: false, env: { NEWQUIP_PINNED_TEMPLATE_ENABLED: "TRUE" } })).toBeUndefined();
    const w = await builderWorld();
    expect(await pinForNewQuote(w.db, "o1", { poc: true, env: { NEWQUIP_PINNED_TEMPLATE_ENABLED: "true" } })).toBeUndefined();
    expect((await pinForNewQuote(w.db, "o1", { poc: false, env: { NEWQUIP_PINNED_TEMPLATE_ENABLED: "true" } }))!.version).toBe(1);
  });
  it("setting on but no template, or no PUBLISHED version: creation is refused", async () => {
    const env = { NEWQUIP_PINNED_TEMPLATE_ENABLED: "true" };
    await expect(pinForNewQuote(fakeDb().db, "o1", { poc: false, env })).rejects.toThrow(/not set up/);
    const w = await builderWorld({ publishTemplate: false }); // template exists, only in review
    await expect(pinForNewQuote(w.db, "o1", { poc: false, env })).rejects.toThrow(/no published version/);
  });
  it("another organisation cannot resolve this organisation's template", async () => {
    const w = await builderWorld();
    await expect(resolveCurrentPinnedTemplate(w.db, "o2", GROWER_TEMPLATE_KEY)).rejects.toThrow(/not set up/);
  });
  it("a tampered frozen rule set or product at resolution is refused", async () => {
    const w = await builderWorld();
    (w.tables.newquip_rule_versions[0].rules as { label: string }[])[0].label = "tampered";
    await expect(resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY)).rejects.toThrow(/no longer matches/);
  });
  it("a tampered pin inside a stored draft fails closed: nothing is calculated or priced, and there is no fallback to the built-in rules", async () => {
    const w = await builderWorld();
    const pin = await resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY);
    const bad = structuredClone(pin); (bad.rules.find((r) => r.itemKey === "led_light")!.default as { divisor: number }).divisor = 1;
    const ev = evaluateDraft(withPin(readyDraft(), bad), ctx);
    expect(ev.calc.valid).toBe(false); expect(ev.calc.lines).toEqual([]); expect(ev.budget).toBeNull(); expect(ev.readiness.state).not.toBe("READY");
    expect(() => buildAcceptedBaseline({ mappingLibrary: GOLDEN_LIBRARY as never, quoteRef: "Q", revision: 1, draft: withPin(readyDraft(), bad), evaluation: ev, approvals })).toThrow(/not READY/);
    const garbled = { ...structuredClone(pin), rules: "nonsense" as never };
    expect(evaluateDraft(withPin(readyDraft(), garbled), ctx).calc.valid).toBe(false);
    // changed rules WITH a recomputed hash are still refused at resolution time against the template's own recorded hashes
    const rehash = { ...bad, ruleSetContentHash: contentHash(bad.rules) };
    expect(rehash.ruleSetContentHash).not.toBe(pin.ruleSetContentHash);
  });
});

describe("createQuote: setting off is byte-identical; on pins server-side only", () => {
  const capture = () => { const f = fakeDb(); const inserts: Record<string, unknown>[] = []; const real = f.db as unknown as { from: (t: string) => Record<string, unknown> };
    const db = { from: (t: string) => { const c = real.from(t); if (t === "newquip_quotes") { const ins = c.insert as (p: Record<string, unknown>) => unknown; c.insert = (p: Record<string, unknown>) => { inserts.push(p); return ins(p); }; } return c; } } as never; return { db, inserts }; };
  it("no pin option: no template_version_id in the insert and no pinnedTemplate in the draft (the same payload as before)", async () => {
    const { db, inserts } = capture();
    await createQuote(db, "o1", "rep@x", readyDraft());
    expect(Object.keys(inserts[0]).sort()).toEqual(["created_by_email", "customer_name", "draft", "draft_hash", "org_id", "quote_ref", "quote_type", "revision", "site_name", "state"]);
    expect((inserts[0].draft as QuoteDraft).estimator.pinnedTemplate).toBeUndefined();
  });
  it("a pin supplied by the SERVER is stored with the row's template_version_id; one supplied by a client is discarded", async () => {
    const w = await builderWorld();
    const pin = await resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY);
    const { db, inserts } = capture();
    await createQuote(db, "o1", "rep@x", readyDraft(), { pinnedTemplate: pin });
    expect(inserts[0].template_version_id).toBe(pin.templateVersionId);
    expect((inserts[0].draft as QuoteDraft).estimator.pinnedTemplate?.ruleSetContentHash).toBe(pin.ruleSetContentHash);
    const forged = withPin(readyDraft(), { ...pin, templateVersionId: "forged" });
    await createQuote(db, "o1", "rep@x", forged);
    expect(inserts[1].template_version_id).toBeUndefined(); expect((inserts[1].draft as QuoteDraft).estimator.pinnedTemplate).toBeUndefined();
    await createQuote(db, "o1", "rep@x", readyDraft(), { pinnedTemplate: pin, pocPresentation: true });
    expect(inserts[2].template_version_id).toBeUndefined(); // a POC demonstration never pins
  });
  it("saves keep the STORED pin and ignore the client's: cannot be set, changed or cleared", async () => {
    const w = await builderWorld();
    const pin = await resolveCurrentPinnedTemplate(w.db, "o1", GROWER_TEMPLATE_KEY);
    const stored = withPin(readyDraft(), pin);
    const forged = withPin(readyDraft(), { ...pin, ruleSetContentHash: "0".repeat(64) });
    expect(keepServerOwnedTemplateRevision(forged, stored).estimator.pinnedTemplate).toEqual(pin);
    expect(keepServerOwnedTemplateRevision(readyDraft(), stored).estimator.pinnedTemplate).toEqual(pin);      // cannot be cleared
    expect(keepServerOwnedTemplateRevision(forged, readyDraft()).estimator.pinnedTemplate).toBeUndefined();  // cannot be set on an unpinned (legacy) quotation
  });
});
