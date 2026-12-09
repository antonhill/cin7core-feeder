import "server-only";
// Single-use Manager confirmation of ONE Production Cin7 write (migration 0146). Server-issued, short-lived, bound to the organisation, instance, action and a hash of the exact
// payload, and consumed by one conditional UPDATE, so two clicks or two workers cannot both spend it. The confirming Manager must differ from the person who performs the write.
import { createHash } from "node:crypto";
import type { createServiceRoleClient } from "@/supabase/server";

type Db = ReturnType<typeof createServiceRoleClient>;
export const CONFIRMATION_TTL_MINUTES = 10;
const lc = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/** Canonical JSON (sorted keys) so the same payload always hashes the same. */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(",")}}`;
}
export const payloadHash = (payload: unknown): string => createHash("sha256").update(stableStringify(payload)).digest("hex");

export interface ConfirmationTarget { orgId: string; instanceId: string; action: string; payloadHash: string }

/** A Manager (checked by the caller) confirms one specific write. Returns the confirmation id. */
export async function issueWriteConfirmation(db: Db, t: ConfirmationTarget, manager: { email: string }, reason: string, now = new Date()): Promise<string> {
  const why = reason.trim();
  if (why.length < 10) throw new Error("Give the reason for this Production write (at least a short sentence).");
  if (!lc(manager.email)) throw new Error("Your identity could not be established.");
  const ins = await db.from("newquip_write_confirmations").insert({
    org_id: t.orgId, instance_id: t.instanceId, action: t.action, payload_hash: t.payloadHash, confirmed_by_email: lc(manager.email), reason: why,
    expires_at: new Date(now.getTime() + CONFIRMATION_TTL_MINUTES * 60_000).toISOString(),
  }).select("id").single();
  if (ins.error || !ins.data) throw new Error(`Could not record the confirmation: ${ins.error?.message ?? "no row"}`);
  return (ins.data as { id: string }).id;
}

/** Spends the confirmation for exactly this write. Throws unless it was open, unexpired, for this target and payload, and confirmed by someone other than the performer. */
export async function consumeWriteConfirmation(db: Db, id: string, t: ConfirmationTarget, performer: { email: string }, now = new Date()): Promise<void> {
  if (!id) throw new Error("This Production write needs a Manager confirmation.");
  const found = await db.from("newquip_write_confirmations").select("confirmed_by_email").eq("id", id).eq("org_id", t.orgId).maybeSingle();
  if (found.error) throw new Error(`Could not read the confirmation: ${found.error.message}`);
  if (!found.data) throw new Error("That confirmation does not exist for this organisation.");
  if (lc((found.data as { confirmed_by_email: string }).confirmed_by_email) === lc(performer.email)) throw new Error("A different Manager must confirm this write; you cannot confirm your own.");
  const upd = await db.from("newquip_write_confirmations").update({ consumed_at: now.toISOString(), consumed_by_email: lc(performer.email) })
    .eq("id", id).eq("org_id", t.orgId).eq("instance_id", t.instanceId).eq("action", t.action).eq("payload_hash", t.payloadHash).is("consumed_at", null).gt("expires_at", now.toISOString()).select("id");
  if (upd.error) throw new Error(`Could not use the confirmation: ${upd.error.message}`);
  if (!upd.data?.length) throw new Error("That confirmation is not valid for this write: it was already used, has expired, or was given for something different.");
}
