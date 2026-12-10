import "server-only";
// Generic lifecycle store for the builder's versioned definitions (products, rule sets, and later quote templates): create the stable parent, save DRAFT versions, PUBLISH (hash + freeze) and
// RETIRE. The database trigger (newquip_builder_version_guard, migration 0135) is the last line of defence for immutability; this layer adds role checks, validation, publish gates,
// organisation scoping on EVERY query and an append-only audit event per change. A refused request writes nothing.
import type { createServiceRoleClient } from "@/supabase/server";
import { contentHash } from "./canonical";

type Db = ReturnType<typeof createServiceRoleClient>;
function fail(m: string): never { throw new Error(m); }
const missingTable = (m: string) => /does not exist|schema cache|relation/i.test(m);
const PENDING = "The builder is not available yet (database migration pending).";

/** Who is asking. Built from the server-side actor in the action layer (never from client input). */
export interface BuilderAuth {
  orgId: string; email: string; canAuthor: boolean; canPublish: boolean;
  /** Separation of duties on template approval is ENFORCED unless the deployment explicitly sets this (a single-Manager organisation); a self-approval then also needs a recorded reason. */
  allowSelfApproval?: boolean;
}

export interface VersionKindSpec<C> {
  entity: "product" | "rule_set";
  parentTable: "newquip_products" | "newquip_rule_sets";
  versionTable: "newquip_product_versions" | "newquip_rule_versions";
  fk: "product_id" | "rule_set_id";
  contentCol: "components" | "rules";
  /** Validates raw content; throws a plain-language error. */
  parse(raw: unknown): C;
  /** Reasons the content cannot be published (empty = publishable). */
  blockers(parentRow: Record<string, unknown>, content: C): string[];
}

export interface VersionRowOut {
  id: string; parentId: string; version: number; status: "DRAFT" | "PUBLISHED" | "RETIRED"; content: unknown; contentHash: string | null; reason: string;
  createdByEmail: string; createdAt: string; publishedByEmail: string | null; publishedAt: string | null; retiredAt: string | null;
}
export interface ParentOut { id: string; key: string; name: string; kind?: string; createdByEmail: string; createdAt: string; versions: VersionRowOut[] }

const toVersion = (spec: VersionKindSpec<unknown>, r: Record<string, unknown>): VersionRowOut => ({
  id: r.id as string, parentId: r[spec.fk] as string, version: r.version as number, status: r.status as VersionRowOut["status"], content: r[spec.contentCol], contentHash: (r.content_hash as string | null) ?? null,
  reason: r.reason as string, createdByEmail: r.created_by_email as string, createdAt: r.created_at as string, publishedByEmail: (r.published_by_email as string | null) ?? null,
  publishedAt: (r.published_at as string | null) ?? null, retiredAt: (r.retired_at as string | null) ?? null,
});

async function audit(db: Db, a: BuilderAuth, entity: string, entityId: string, action: string, detail: Record<string, unknown>): Promise<void> {
  const r = await db.from("newquip_builder_events").insert({ org_id: a.orgId, entity_type: entity, entity_id: entityId, action, actor_email: a.email, detail });
  if (r.error) fail("The change was saved but its audit record failed: " + r.error.message);
}

const requireAuthor = (a: BuilderAuth) => { if (!a.canAuthor) fail("Only an Estimator or Manager can change the catalogue and rules."); };
const requirePublisher = (a: BuilderAuth) => { if (!a.canPublish) fail("Only a Manager can publish or retire a version."); };
const clean = (s: string, what: string, max: number) => { const t = (s ?? "").trim(); if (!t) fail(`${what} is required.`); if (t.length > max) fail(`${what} is too long.`); return t; };

/** Every parent of the organisation with its versions (newest first), or null when the tables do not exist yet. */
export async function listParents(db: Db, spec: VersionKindSpec<unknown>, orgId: string): Promise<ParentOut[] | null> {
  const p = await db.from(spec.parentTable).select("*").eq("org_id", orgId).order("name", { ascending: true });
  if (p.error) { if (missingTable(p.error.message)) return null; fail(p.error.message); }
  const v = await db.from(spec.versionTable).select("*").eq("org_id", orgId).order("version", { ascending: false });
  if (v.error) fail(v.error.message);
  const byParent = new Map<string, VersionRowOut[]>();
  for (const row of (v.data ?? []) as Record<string, unknown>[]) { const o = toVersion(spec, row); (byParent.get(o.parentId) ?? byParent.set(o.parentId, []).get(o.parentId)!).push(o); }
  return ((p.data ?? []) as Record<string, unknown>[]).map((r) => ({ id: r.id as string, key: r.key as string, name: r.name as string, kind: r.kind as string | undefined, createdByEmail: r.created_by_email as string, createdAt: r.created_at as string, versions: byParent.get(r.id as string) ?? [] }));
}

async function loadParent(db: Db, spec: VersionKindSpec<unknown>, orgId: string, parentId: string): Promise<Record<string, unknown>> {
  const p = await db.from(spec.parentTable).select("*").eq("org_id", orgId).eq("id", parentId).maybeSingle();
  if (p.error) { if (missingTable(p.error.message)) fail(PENDING); fail(p.error.message); }
  return (p.data as Record<string, unknown> | null) ?? fail("That item was not found.");
}

async function loadVersion(db: Db, spec: VersionKindSpec<unknown>, orgId: string, versionId: string): Promise<Record<string, unknown>> {
  const v = await db.from(spec.versionTable).select("*").eq("org_id", orgId).eq("id", versionId).maybeSingle();
  if (v.error) { if (missingTable(v.error.message)) fail(PENDING); fail(v.error.message); }
  return (v.data as Record<string, unknown> | null) ?? fail("That version was not found.");
}

/** Creates the stable parent AND its first DRAFT version (the content is validated first, so nothing is written for an invalid request). */
export async function createParentWithDraft<C>(db: Db, spec: VersionKindSpec<C>, a: BuilderAuth, input: { key: string; name: string; kind?: string; content: unknown; reason: string }): Promise<ParentOut> {
  requireAuthor(a);
  const name = clean(input.name, "A name", 120); const reason = clean(input.reason, "A reason", 500);
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(input.key)) fail("The key must be 2-64 lowercase letters, digits, hyphens or underscores.");
  const content = spec.parse(input.content);
  const parentRow: Record<string, unknown> = { org_id: a.orgId, key: input.key, name, created_by_email: a.email, ...(input.kind ? { kind: input.kind } : {}) };
  const p = await db.from(spec.parentTable).insert(parentRow).select("*").single();
  if (p.error) { if (missingTable(p.error.message)) fail(PENDING); fail(/duplicate key|unique/i.test(p.error.message) ? "That key already exists." : p.error.message); }
  const parent = p.data as Record<string, unknown>;
  const v = await db.from(spec.versionTable).insert({ org_id: a.orgId, [spec.fk]: parent.id, version: 1, [spec.contentCol]: content, reason, created_by_email: a.email }).select("*").single();
  if (v.error) {
    await db.from(spec.parentTable).delete().eq("org_id", a.orgId).eq("id", parent.id as string); // no orphan parent without a version (the database allows removing a version-less parent)
    fail(v.error.message);
  }
  const ver = toVersion(spec as VersionKindSpec<unknown>, v.data as Record<string, unknown>);
  await audit(db, a, spec.entity, parent.id as string, "created", { key: input.key, version: 1 });
  return { id: parent.id as string, key: input.key, name, kind: parent.kind as string | undefined, createdByEmail: a.email, createdAt: parent.created_at as string, versions: [ver] };
}

/** Saves content as the working DRAFT: updates the open draft, or opens the next version when the newest one is published/retired. */
export async function saveDraft<C>(db: Db, spec: VersionKindSpec<C>, a: BuilderAuth, input: { parentId: string; content: unknown; reason: string }): Promise<VersionRowOut> {
  requireAuthor(a);
  const reason = clean(input.reason, "A reason", 500);
  const content = spec.parse(input.content);
  await loadParent(db, spec as VersionKindSpec<unknown>, a.orgId, input.parentId);
  const latest = await db.from(spec.versionTable).select("*").eq("org_id", a.orgId).eq(spec.fk, input.parentId).order("version", { ascending: false }).limit(1);
  if (latest.error) fail(latest.error.message);
  const top = ((latest.data ?? []) as Record<string, unknown>[])[0];
  if (top && top.status === "DRAFT") {
    const u = await db.from(spec.versionTable).update({ [spec.contentCol]: content, reason }).eq("org_id", a.orgId).eq("id", top.id as string).eq("status", "DRAFT").select("*").single();
    if (u.error) fail(u.error.message);
    await audit(db, a, `${spec.entity}_version`, top.id as string, "draft_saved", { version: top.version });
    return toVersion(spec as VersionKindSpec<unknown>, u.data as Record<string, unknown>);
  }
  const next = ((top?.version as number | undefined) ?? 0) + 1;
  const i = await db.from(spec.versionTable).insert({ org_id: a.orgId, [spec.fk]: input.parentId, version: next, [spec.contentCol]: content, reason, created_by_email: a.email }).select("*").single();
  if (i.error) fail(/duplicate key|unique|next version/i.test(i.error.message) ? "Someone else changed this at the same time. Reload and try again." : i.error.message);
  await audit(db, a, `${spec.entity}_version`, (i.data as Record<string, unknown>).id as string, "draft_created", { version: next });
  return toVersion(spec as VersionKindSpec<unknown>, i.data as Record<string, unknown>);
}

/** Publishes a DRAFT: re-validates, applies the publish gates, stamps the content hash and freezes it. */
export async function publishVersion<C>(db: Db, spec: VersionKindSpec<C>, a: BuilderAuth, input: { versionId: string }): Promise<VersionRowOut> {
  requirePublisher(a);
  const row = await loadVersion(db, spec as VersionKindSpec<unknown>, a.orgId, input.versionId);
  if (row.status !== "DRAFT") fail("Only a draft can be published.");
  const parent = await loadParent(db, spec as VersionKindSpec<unknown>, a.orgId, row[spec.fk] as string);
  const content = spec.parse(row[spec.contentCol]);
  const blockers = spec.blockers(parent, content);
  if (blockers.length) fail("It cannot be published yet: " + blockers.slice(0, 6).join("; ") + (blockers.length > 6 ? `; and ${blockers.length - 6} more` : ""));
  const hash = contentHash(content);
  // Conditional on the revision that was READ and hashed: if anyone edited the draft in between, nothing is published (the hash must always match the published content).
  const u = await db.from(spec.versionTable).update({ status: "PUBLISHED", content_hash: hash, published_by_email: a.email, published_at: new Date().toISOString() })
    .eq("org_id", a.orgId).eq("id", input.versionId).eq("status", "DRAFT").eq("rev", row.rev as number).select("*").single();
  if (u.error || !u.data) fail("The draft was changed while it was being published. Review it and publish again.");
  await audit(db, a, `${spec.entity}_version`, input.versionId, "published", { version: row.version, contentHash: hash, authoredBy: row.created_by_email });
  return toVersion(spec as VersionKindSpec<unknown>, u.data as Record<string, unknown>);
}

export async function retireVersion<C>(db: Db, spec: VersionKindSpec<C>, a: BuilderAuth, input: { versionId: string }): Promise<VersionRowOut> {
  requirePublisher(a);
  const row = await loadVersion(db, spec as VersionKindSpec<unknown>, a.orgId, input.versionId);
  if (row.status !== "PUBLISHED") fail("Only a published version can be retired.");
  const u = await db.from(spec.versionTable).update({ status: "RETIRED", retired_at: new Date().toISOString() }).eq("org_id", a.orgId).eq("id", input.versionId).eq("status", "PUBLISHED").select("*").single();
  if (u.error) fail(u.error.message);
  await audit(db, a, `${spec.entity}_version`, input.versionId, "retired", { version: row.version });
  return toVersion(spec as VersionKindSpec<unknown>, u.data as Record<string, unknown>);
}

export async function discardDraft<C>(db: Db, spec: VersionKindSpec<C>, a: BuilderAuth, input: { versionId: string }): Promise<void> {
  requireAuthor(a);
  const row = await loadVersion(db, spec as VersionKindSpec<unknown>, a.orgId, input.versionId);
  if (row.status !== "DRAFT") fail("Only a draft can be discarded.");
  if (row.version === 1) fail("The first draft cannot be discarded; it would leave an empty item.");
  const d = await db.from(spec.versionTable).delete().eq("org_id", a.orgId).eq("id", input.versionId).eq("status", "DRAFT");
  if (d.error) fail(d.error.message);
  await audit(db, a, `${spec.entity}_version`, input.versionId, "draft_discarded", { version: row.version });
}

export function builderEventsQuery(db: Db, orgId: string, entityId: string) {
  return db.from("newquip_builder_events").select("*").eq("org_id", orgId).eq("entity_id", entityId).order("created_at", { ascending: true });
}
