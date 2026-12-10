import { createParentWithDraft, publishVersion, type BuilderAuth } from "../version-store";
import { PRODUCT_SPEC, RULE_SET_SPEC } from "../kinds";
import { GROWER_RULES_DATA, GROWER_RULE_SET_KEY } from "../grower-rules-data";
import { growerCatalogueSeed } from "../grower-catalogue-seed";
import { publishBlockers } from "../product-schema";
import { growerTemplateDefinition, GROWER_TEMPLATE_KEY } from "../template-schema";
import { approveAndPublishTemplate, createTemplateWithDraft, submitTemplateForReview } from "../template-store";
import { fakeDb } from "./fake-db";

// Test helper: an organisation with the Grower rule set and every publishable Grower product PUBLISHED. `publishTemplate` also publishes Grower House template v1 (Estimator submits, a different Manager approves).
export const mgr: BuilderAuth = { orgId: "o1", email: "m@x", canAuthor: true, canPublish: true };
export const est: BuilderAuth = { orgId: "o1", email: "e@x", canAuthor: true, canPublish: false };
export async function builderWorld(opts: { publishTemplate?: boolean } = {}) {
  const f = fakeDb();
  const rs = await createParentWithDraft(f.db, RULE_SET_SPEC, mgr, { key: GROWER_RULE_SET_KEY, name: "Grower House", content: GROWER_RULES_DATA, reason: "seed" });
  await publishVersion(f.db, RULE_SET_SPEC, mgr, { versionId: rs.versions[0].id });
  for (const p of growerCatalogueSeed()) {
    const cur = p.versions[p.versions.length - 1];
    if (publishBlockers(p.kind, cur.components).length) continue;
    const made = await createParentWithDraft(f.db, PRODUCT_SPEC, mgr, { key: p.key, name: p.name, kind: p.kind, content: cur.components, reason: "seed" });
    await publishVersion(f.db, PRODUCT_SPEC, mgr, { versionId: made.versions[0].id });
  }
  const t = await createTemplateWithDraft(f.db, est, { key: GROWER_TEMPLATE_KEY, name: "Grower House", definition: growerTemplateDefinition(), reason: "v1" });
  await submitTemplateForReview(f.db, est, { versionId: t.versions[0].id });
  const v1 = opts.publishTemplate === false ? null : await approveAndPublishTemplate(f.db, mgr, { versionId: t.versions[0].id });
  return { ...f, rs, t, v1 };
}
