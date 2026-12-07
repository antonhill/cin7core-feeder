import { GROWER_ITEM_KEYS } from "@/newquip/grower/types";
import { packageFor, recommendedSkuFor, TEMPLATE_REVISION_CURRENT, TEMPLATE_REVISION_LEGACY, type TemplateRevision } from "@/newquip/grower/commercial";
import { contentHash } from "./canonical";
import { packageMappingToComponents, type ProductComponent, type ProductKind } from "./product-schema";

// Seed for the product catalogue: the Grower House items and packages as they exist today, per template revision. Nothing is changed or invented: package compositions come from
// commercial.ts verbatim (quantity status and identity included), single-SKU items from the source-backed recommendation. Items whose SKU or quantity is not yet confirmed
// seed as DRAFT versions that cannot be published (see publishBlockers), exactly mirroring "never silently fill a gap". The parametric cooling package (quantities depend on system length)
// is a rule-driven product, covered by the rule-set slice, and is not seeded as a fixed bill of materials.

export interface CatalogueSeedVersion { revisions: TemplateRevision[]; components: ProductComponent[]; hash: string }
export interface CatalogueSeedProduct { key: string; name: string; kind: ProductKind; versions: CatalogueSeedVersion[] }

const keyOf = (itemKey: string) => `grower-${itemKey.replace(/_/g, "-")}`;

export function growerCatalogueSeed(): CatalogueSeedProduct[] {
  const out: CatalogueSeedProduct[] = [];
  for (const itemKey of GROWER_ITEM_KEYS) {
    const versions: CatalogueSeedVersion[] = [];
    let name: string | null = null; let kind: ProductKind = "PACKAGE";
    for (const revision of [TEMPLATE_REVISION_LEGACY, TEMPLATE_REVISION_CURRENT] as const) {
      const pkg = packageFor(itemKey, revision);
      let components: ProductComponent[] | null = null;
      if (pkg) { components = packageMappingToComponents(pkg); name ??= pkg.name; kind = "PACKAGE"; }
      else if (revision === TEMPLATE_REVISION_CURRENT || !versions.length) {
        const single = recommendedSkuFor(itemKey);
        if (single) {
          kind = "ITEM"; name ??= itemKey.replace(/_/g, " ");
          components = [{ id: "item", sku: single.recommendedSku, identity: "source_backed", quantityStatus: "source_fixed", qtyPerUnit: 1, unit: "each", description: name, evidence: single.basis.slice(0, 1000) }];
        }
      }
      if (!components) continue;
      const hash = contentHash(components);
      const existing = versions.find((v) => v.hash === hash);
      if (existing) existing.revisions.push(revision); else versions.push({ revisions: [revision], components, hash });
    }
    if (name && versions.length) out.push({ key: keyOf(itemKey), name, kind, versions });
  }
  return out;
}
