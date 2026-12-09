import { z } from "zod";
import { GROWER_ITEM_KEYS } from "@/newquip/grower/types";
import { GROWER_RULES_DATA, GROWER_RULE_SET_KEY } from "./grower-rules-data";
import { growerCatalogueSeed } from "./grower-catalogue-seed";
import { publishBlockers } from "./product-schema";

// A QUOTE TEMPLATE definition is data: which input fields it asks for (rendered dynamically in Phase 1B), which sections and items it contains, which rule set decides quantities and which
// catalogue product each item uses. References are by KEY (and optionally an exact version); they are resolved to exact versions and content hashes when the template is published and frozen then.

const key = z.string().regex(/^[a-z][a-z0-9_]{1,40}$/);
const fieldKey = z.string().regex(/^[a-z][A-Za-z0-9_]{1,40}$/);
const fieldSchema = z.object({
  key: fieldKey, label: z.string().trim().min(1).max(80),
  type: z.enum(["number", "integer", "select", "boolean", "text"]),
  required: z.boolean(), unit: z.string().max(20).optional(),
  min: z.number().finite().optional(), max: z.number().finite().optional(),
  options: z.array(z.string().min(1).max(60)).max(30).optional(),
}).strict();
const itemSchema = z.object({
  itemKey: key, label: z.string().trim().min(1).max(120),
  /** catalogue = a catalogue product (resolved at publish); estimator_mapped = the Estimator chooses the Cin7 product per quotation (as today for tanks, doors, optional equipment). */
  mode: z.enum(["catalogue", "estimator_mapped"]),
  productKey: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/).optional(),
  productVersion: z.number().int().min(1).optional(),
}).strict();
const sectionSchema = z.object({ key, title: z.string().trim().min(1).max(80), items: z.array(itemSchema).min(1).max(100) }).strict();

export const templateDefinitionSchema = z.object({
  inputSchema: z.object({ fields: z.array(fieldSchema).min(1).max(60) }).strict(),
  sections: z.array(sectionSchema).min(1).max(30),
  ruleSetKey: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/),
  ruleSetVersion: z.number().int().min(1).optional(),
  pricingMode: z.enum(["current_pricing_revision"]),
}).strict().superRefine((d, ctx) => {
  const items = new Set<string>(); const fields = new Set<string>(); const secs = new Set<string>();
  d.inputSchema.fields.forEach((f, i) => { if (fields.has(f.key)) ctx.addIssue({ code: "custom", message: `duplicate field ${f.key}`, path: ["inputSchema", "fields", i] }); fields.add(f.key); if (f.type === "select" && !f.options?.length) ctx.addIssue({ code: "custom", message: `select field ${f.key} needs options`, path: ["inputSchema", "fields", i, "options"] }); });
  d.sections.forEach((s, si) => {
    if (secs.has(s.key)) ctx.addIssue({ code: "custom", message: `duplicate section ${s.key}`, path: ["sections", si] }); secs.add(s.key);
    s.items.forEach((it, ii) => {
      if (items.has(it.itemKey)) ctx.addIssue({ code: "custom", message: `duplicate item ${it.itemKey}`, path: ["sections", si, "items", ii] }); items.add(it.itemKey);
      if (it.mode === "catalogue" && !it.productKey) ctx.addIssue({ code: "custom", message: `${it.itemKey}: a catalogue item needs a product`, path: ["sections", si, "items", ii, "productKey"] });
      if (it.mode === "estimator_mapped" && (it.productKey || it.productVersion)) ctx.addIssue({ code: "custom", message: `${it.itemKey}: an estimator-mapped item has no catalogue product`, path: ["sections", si, "items", ii] });
    });
  });
});
export type TemplateDefinition = z.infer<typeof templateDefinitionSchema>;

export function parseTemplateDefinition(raw: unknown): TemplateDefinition {
  const r = templateDefinitionSchema.safeParse(raw);
  if (!r.success) throw new Error("Invalid template: " + r.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data;
}

/** What publishing freezes: the exact rule-set and product versions (and their content hashes) the template resolved to. */
export interface ResolvedRefs {
  ruleSet: { key: string; versionId: string; version: number; contentHash: string };
  items: { itemKey: string; productKey: string; versionId: string; version: number; contentHash: string }[];
}

/** Grower House as a template definition (v1). Same items, same rule set: the calculations are the rule set's, unchanged. */
export function growerTemplateDefinition(): TemplateDefinition {
  // Only products whose CURRENT composition is fully confirmed (publishable) are catalogue items; the rest stay estimator-mapped exactly as they are in the quote today.
  const productKeys = new Set(growerCatalogueSeed().filter((p) => publishBlockers(p.kind, p.versions[p.versions.length - 1].components).length === 0).map((p) => p.key));
  const labelOf = (itemKey: string) => GROWER_RULES_DATA.find((r) => r.itemKey === itemKey)?.label ?? itemKey;
  const item = (itemKey: string) => {
    const pk = `grower-${itemKey.replace(/_/g, "-")}`;
    return productKeys.has(pk) ? { itemKey, label: labelOf(itemKey), mode: "catalogue" as const, productKey: pk } : { itemKey, label: labelOf(itemKey), mode: "estimator_mapped" as const };
  };
  const core = ["bulk_tank", "flex_auger", "feeder", "feed_saver_mat", "cup_drinker", "concrete_slat", "penning_package", "led_light", "pvc_door"];
  const optional = GROWER_ITEM_KEYS.filter((k) => !core.includes(k));
  return parseTemplateDefinition({
    inputSchema: { fields: [
      { key: "lengthM", label: "Room length", type: "number", required: true, unit: "m", min: 0 }, { key: "widthM", label: "Room width", type: "number", required: true, unit: "m", min: 0 },
      { key: "rooms", label: "Number of rooms", type: "integer", required: true, min: 1 }, { key: "totalPens", label: "Total pens per room", type: "integer", required: true, min: 1 },
      { key: "hospitalPens", label: "Hospital pens per room", type: "integer", required: true, min: 0 }, { key: "pigsPerRoom", label: "Pigs per room", type: "integer", required: true, min: 1 },
      { key: "slattedFloorAreaM2", label: "Slatted floor area per room", type: "number", required: false, unit: "m²", min: 0 },
      { key: "penningPigSize", label: "Penning pig size", type: "select", required: false, options: ["SMALL", "MEDIUM", "LARGE"] },
      { key: "penningRunningMetresPerRoom", label: "Penning running metres per room", type: "number", required: false, unit: "m", min: 0 },
      { key: "coolingSystemLengthM", label: "Pad-cooling system length", type: "number", required: false, unit: "m", min: 0 },
    ] },
    sections: [
      { key: "core", title: "Grower house equipment", items: core.map(item) },
      { key: "optional", title: "Optional additional elements", items: optional.map(item) },
    ],
    ruleSetKey: GROWER_RULE_SET_KEY, pricingMode: "current_pricing_revision",
  });
}
export const GROWER_TEMPLATE_KEY = "grower-house";
