import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { createParentWithDraft, discardDraft, listParents, publishVersion, retireVersion, saveDraft, type BuilderAuth } from "../version-store";
import { PRODUCT_SPEC, RULE_SET_SPEC } from "../kinds";
import { GROWER_RULES_DATA } from "../grower-rules-data";
import { contentHash } from "../canonical";
import { fakeDb } from "./fake-db";

const mgr: BuilderAuth = { orgId: "o1", email: "m@x", canAuthor: true, canPublish: true };
const est: BuilderAuth = { orgId: "o1", email: "e@x", canAuthor: true, canPublish: false };
const nobody: BuilderAuth = { orgId: "o1", email: "r@x", canAuthor: false, canPublish: false };
const comp = (over: Record<string, unknown> = {}) => ({ id: "a", sku: "NQ1", description: "d", identity: "source_backed", quantityStatus: "source_fixed", qtyPerUnit: 1, unit: "each", evidence: "e", ...over });

describe("product lifecycle", () => {
  it("an Estimator drafts, only a Manager publishes; publishing stamps the hash and freezes", async () => {
    const { db, tables } = fakeDb();
    const p = await createParentWithDraft(db, PRODUCT_SPEC, est, { key: "pkg-one", name: "Package one", kind: "PACKAGE", content: [comp()], reason: "first" });
    expect(p.versions[0].status).toBe("DRAFT");
    await expect(publishVersion(db, PRODUCT_SPEC, est, { versionId: p.versions[0].id })).rejects.toThrow(/Only a Manager/);
    const v = await publishVersion(db, PRODUCT_SPEC, mgr, { versionId: p.versions[0].id });
    expect(v.status).toBe("PUBLISHED"); expect(v.contentHash).toBe(contentHash([{ ...comp() }]));
    expect(v.publishedByEmail).toBe("m@x");
    expect(tables.newquip_builder_events.map((e) => e.action)).toEqual(["created", "published"]);
    await expect(publishVersion(db, PRODUCT_SPEC, mgr, { versionId: v.id })).rejects.toThrow(/Only a draft/);
  });
  it("editing after publication opens the NEXT draft and leaves the published version untouched", async () => {
    const { db, tables } = fakeDb();
    const p = await createParentWithDraft(db, PRODUCT_SPEC, mgr, { key: "pkg-one", name: "P", kind: "ITEM", content: [comp()], reason: "r" });
    await publishVersion(db, PRODUCT_SPEC, mgr, { versionId: p.versions[0].id });
    const d = await saveDraft(db, PRODUCT_SPEC, est, { parentId: p.id, content: [comp({ sku: "NQ2" })], reason: "swap sku" });
    expect(d.version).toBe(2); expect(d.status).toBe("DRAFT");
    const again = await saveDraft(db, PRODUCT_SPEC, est, { parentId: p.id, content: [comp({ sku: "NQ3" })], reason: "swap again" });
    expect(again.id).toBe(d.id); // the open draft is updated, not a third version
    expect((tables.newquip_product_versions[0].components as { sku: string }[])[0].sku).toBe("NQ1");
  });
  it("an unconfirmed SKU or quantity cannot be published (the draft stays a draft)", async () => {
    const { db } = fakeDb();
    const open = comp({ sku: null, identity: "unidentified", quantityStatus: "requires_validation", qtyPerUnit: null });
    const p = await createParentWithDraft(db, PRODUCT_SPEC, mgr, { key: "pkg-gap", name: "Gap", kind: "PACKAGE", content: [open], reason: "r" });
    await expect(publishVersion(db, PRODUCT_SPEC, mgr, { versionId: p.versions[0].id })).rejects.toThrow(/cannot be published yet/);
  });
  it("a person without authoring authority changes nothing; invalid content writes nothing", async () => {
    const { db, tables } = fakeDb();
    await expect(createParentWithDraft(db, PRODUCT_SPEC, nobody, { key: "x1", name: "X", kind: "ITEM", content: [comp()], reason: "r" })).rejects.toThrow(/Estimator or Manager/);
    await expect(createParentWithDraft(db, PRODUCT_SPEC, mgr, { key: "BAD KEY", name: "X", kind: "ITEM", content: [comp()], reason: "r" })).rejects.toThrow(/key/);
    await expect(createParentWithDraft(db, PRODUCT_SPEC, mgr, { key: "x1", name: "X", kind: "ITEM", content: [comp({ qtyPerUnit: -1 })], reason: "r" })).rejects.toThrow(/Invalid components/);
    await expect(createParentWithDraft(db, PRODUCT_SPEC, mgr, { key: "x1", name: "X", kind: "ITEM", content: [comp()], reason: "  " })).rejects.toThrow(/reason/);
    expect(Object.values(tables).flat()).toEqual([]);
  });
  it("another organisation can neither read, edit, publish nor retire it", async () => {
    const { db } = fakeDb();
    const p = await createParentWithDraft(db, PRODUCT_SPEC, mgr, { key: "pkg-one", name: "P", kind: "ITEM", content: [comp()], reason: "r" });
    const other: BuilderAuth = { ...mgr, orgId: "o2" };
    expect(await listParents(db, PRODUCT_SPEC as never, "o2")).toEqual([]);
    await expect(saveDraft(db, PRODUCT_SPEC, other, { parentId: p.id, content: [comp()], reason: "r" })).rejects.toThrow(/not found/);
    await expect(publishVersion(db, PRODUCT_SPEC, other, { versionId: p.versions[0].id })).rejects.toThrow(/not found/);
    await expect(retireVersion(db, PRODUCT_SPEC, other, { versionId: p.versions[0].id })).rejects.toThrow(/not found/);
  });
  it("retire needs a Manager and a published version; discard never removes the first draft", async () => {
    const { db } = fakeDb();
    const p = await createParentWithDraft(db, PRODUCT_SPEC, mgr, { key: "pkg-one", name: "P", kind: "ITEM", content: [comp()], reason: "r" });
    await expect(retireVersion(db, PRODUCT_SPEC, mgr, { versionId: p.versions[0].id })).rejects.toThrow(/published/);
    await expect(discardDraft(db, PRODUCT_SPEC, mgr, { versionId: p.versions[0].id })).rejects.toThrow(/first draft/);
    await publishVersion(db, PRODUCT_SPEC, mgr, { versionId: p.versions[0].id });
    await expect(retireVersion(db, PRODUCT_SPEC, est, { versionId: p.versions[0].id })).rejects.toThrow(/Only a Manager/);
    expect((await retireVersion(db, PRODUCT_SPEC, mgr, { versionId: p.versions[0].id })).status).toBe("RETIRED");
  });
  it("a duplicate key is refused in plain language", async () => {
    const { db } = fakeDb();
    await createParentWithDraft(db, PRODUCT_SPEC, mgr, { key: "pkg-one", name: "P", kind: "ITEM", content: [comp()], reason: "r" });
    await expect(createParentWithDraft(db, PRODUCT_SPEC, mgr, { key: "pkg-one", name: "P2", kind: "ITEM", content: [comp()], reason: "r" })).rejects.toThrow(/already exists/);
  });
});

describe("publish is atomic with the content that was hashed (review F1)", () => {
  it("an edit landing between the read and the publish update publishes nothing", async () => {
    const { db, tables, hooks } = fakeDb();
    const p = await createParentWithDraft(db, PRODUCT_SPEC, mgr, { key: "pkg-one", name: "P", kind: "ITEM", content: [comp()], reason: "r" });
    hooks.afterRead = (t) => { // someone saves the draft after the publisher read it
      if (t !== "newquip_product_versions") return; hooks.afterRead = undefined;
      const row = tables.newquip_product_versions[0]; row.components = [comp({ sku: "CHANGED" })]; row.rev = (row.rev as number) + 1;
    };
    await expect(publishVersion(db, PRODUCT_SPEC, mgr, { versionId: p.versions[0].id })).rejects.toThrow(/changed while it was being published/);
    expect(tables.newquip_product_versions[0].status).toBe("DRAFT");
    expect(tables.newquip_product_versions[0].content_hash).toBeNull();
    const v = await publishVersion(db, PRODUCT_SPEC, mgr, { versionId: p.versions[0].id }); // retried against the new content: hash matches what is published
    expect(v.contentHash).toBe(contentHash([comp({ sku: "CHANGED" })]));
  });
});

describe("rule set lifecycle: Grower House seeds, publishes and is frozen", () => {
  it("the Grower rule set publishes (it is internally consistent) and its hash matches the seed", async () => {
    const { db } = fakeDb();
    const p = await createParentWithDraft(db, RULE_SET_SPEC, mgr, { key: "grower-house", name: "Grower House", content: GROWER_RULES_DATA, reason: "seed from constants" });
    const v = await publishVersion(db, RULE_SET_SPEC, mgr, { versionId: p.versions[0].id });
    expect(v.contentHash).toBe(contentHash(GROWER_RULES_DATA));
  });
  it("an edited rule is a new draft version, never a change to the published one", async () => {
    const { db, tables } = fakeDb();
    const p = await createParentWithDraft(db, RULE_SET_SPEC, mgr, { key: "grower-house", name: "G", content: GROWER_RULES_DATA, reason: "seed" });
    await publishVersion(db, RULE_SET_SPEC, mgr, { versionId: p.versions[0].id });
    const edited = structuredClone(GROWER_RULES_DATA); (edited.find((r) => r.itemKey === "led_light")!.default as { divisor: number }).divisor = 20;
    const d = await saveDraft(db, RULE_SET_SPEC, est, { parentId: p.id, content: edited, reason: "trial" });
    expect(d.version).toBe(2);
    expect(tables.newquip_rule_versions[0].content_hash).toBe(contentHash(GROWER_RULES_DATA));
    expect(JSON.stringify(tables.newquip_rule_versions[0].rules)).toBe(JSON.stringify(GROWER_RULES_DATA));
  });
  it("a rule set with executable-looking content is refused before anything is written", async () => {
    const { db, tables } = fakeDb();
    const bad = structuredClone(GROWER_RULES_DATA) as unknown[]; (bad[0] as Record<string, unknown>).suggested = { kind: "script", source: "fetch('http://x')" };
    await expect(createParentWithDraft(db, RULE_SET_SPEC, mgr, { key: "evil", name: "E", content: bad, reason: "r" })).rejects.toThrow(/Invalid rule set/);
    expect(Object.values(tables).flat()).toEqual([]);
  });
});
