import { z } from "zod";
import type { PackageMapping } from "@/newquip/grower/commercial";

// PRODUCT / PACKAGE definitions as data. A product version is a bill of materials of real Cin7 SKUs with the quantity per ONE commercial unit. Quantities that depend on
// layout or engineering are never invented: such a component is `requires_validation` and a version containing one cannot be published (it stays a draft).

const sku = z.string().trim().min(1).max(60);

export const productComponentSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,60}$/),
  /** Cin7 product code. Null while the identity is uncertain/unidentified (draft only). */
  sku: sku.nullable(),
  candidateSkus: z.array(sku).max(10).optional(),
  description: z.string().trim().min(1).max(300),
  identity: z.enum(["source_backed", "uncertain", "unidentified"]),
  quantityStatus: z.enum(["source_fixed", "requires_validation"]),
  /** Quantity per ONE commercial unit; set only when source_fixed. */
  qtyPerUnit: z.number().finite().positive().nullable(),
  unit: z.enum(["each", "metre"]).default("each"),
  /** A shared quantity (e.g. one power supply per two windows): the project total is rounded UP to whole items. */
  roundUpTotal: z.boolean().optional(),
  /** Never priced automatically (the reason is shown to the estimator). */
  pricingException: z.string().max(500).optional(),
  note: z.string().max(1000).optional(),
  evidence: z.string().max(1000),
}).strict().superRefine((c, ctx) => {
  if (c.quantityStatus === "source_fixed" && c.qtyPerUnit == null) ctx.addIssue({ code: "custom", message: "a source_fixed component needs a quantity per unit", path: ["qtyPerUnit"] });
  if (c.quantityStatus === "requires_validation" && c.qtyPerUnit != null) ctx.addIssue({ code: "custom", message: "a quantity that still needs validation carries no quantity per unit", path: ["qtyPerUnit"] });
  if (c.identity === "source_backed" && !c.sku) ctx.addIssue({ code: "custom", message: "a source_backed component needs a SKU", path: ["sku"] });
});
export type ProductComponent = z.infer<typeof productComponentSchema>;

export const productComponentsSchema = z.array(productComponentSchema).max(100).superRefine((cs, ctx) => {
  const ids = new Set<string>();
  cs.forEach((c, i) => { if (ids.has(c.id)) ctx.addIssue({ code: "custom", message: `duplicate component id ${c.id}`, path: [i, "id"] }); ids.add(c.id); });
});

export const PRODUCT_KINDS = ["ITEM", "PACKAGE"] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

export const productHeaderSchema = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(PRODUCT_KINDS),
});

export function parseComponents(raw: unknown): ProductComponent[] {
  const r = productComponentsSchema.safeParse(raw);
  if (!r.success) throw new Error("Invalid components: " + r.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data;
}

/** Why a draft cannot be published yet (empty = publishable). A published version must be fully priceable: every component has a Cin7 SKU and a fixed quantity. */
export function publishBlockers(kind: ProductKind, components: readonly ProductComponent[]): string[] {
  const out: string[] = [];
  if (components.length === 0) out.push("add at least one component");
  if (kind === "ITEM" && components.length > 1) out.push("an item has exactly one SKU; use a package for a composition");
  for (const c of components) {
    if (!c.sku || c.identity !== "source_backed") out.push(`${c.id}: the Cin7 SKU is not confirmed`);
    if (c.quantityStatus !== "source_fixed") out.push(`${c.id}: the quantity per unit is not confirmed`);
  }
  return out;
}

/** The existing Grower package compositions, expressed as catalogue components without changing any of them (seed / migration path). */
export function packageMappingToComponents(m: PackageMapping): ProductComponent[] {
  return parseComponents(m.components.map((c) => ({
    id: c.id, sku: c.sku, ...(c.candidateSkus?.length ? { candidateSkus: c.candidateSkus } : {}), description: c.description, identity: c.identity, quantityStatus: c.quantityStatus,
    qtyPerUnit: c.quantityStatus === "source_fixed" ? c.qtyPerUnit : null, unit: c.quantityUnit ?? "each",
    ...(c.roundUpTotal ? { roundUpTotal: true } : {}), ...(c.pricingException ? { pricingException: c.pricingException } : {}), ...(c.note ? { note: c.note } : {}), evidence: c.evidence,
  })));
}
