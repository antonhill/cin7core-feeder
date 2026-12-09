import "server-only";
// What the Manager confirmation screen does, kept out of the "use server" file. A Manager previews ONE Toolbox quotation write (the same canonical payload the submit hashes), and may
// confirm it only when the Production control would otherwise permit it. Confirming creates the single-use code (migration 0146); it does not send anything to Cin7, and it never turns the
// Production switch on. The person who then submits must be someone else, and the code is spent by the submit.
import type { createServiceRoleClient } from "@/supabase/server";
import { decideProductionWrite, isProtectedTarget, isUnrestrictedProduction } from "./production-write-control";
import { issueWriteConfirmation, payloadHash, CONFIRMATION_TTL_MINUTES } from "./write-confirmation";
import { summariseToolboxQuotePayload, toolboxQuoteSubmitPayload, TOOLBOX_QUOTE_SUBMIT_ACTION } from "./toolbox-quote-payload";

type Db = ReturnType<typeof createServiceRoleClient>;
type Env = Readonly<Record<string, string | undefined>>;

export type ControlState = { state: "NOT_APPLICABLE"; message: string } | { state: "BLOCKED"; message: string } | { state: "READY"; message: string };
export interface WritePreview { quoteId: string; status: string; summary: ReturnType<typeof summariseToolboxQuotePayload>; payloadHash: string; instanceId: string; control: ControlState }

async function controlFor(db: Db, env: Env, orgId: string, instanceId: string): Promise<ControlState> {
  if (!isUnrestrictedProduction(env) || !isProtectedTarget({ orgId, instanceId })) return { state: "NOT_APPLICABLE", message: "No Manager confirmation is needed here: this is not an unrestricted Production write for NewQuip, so the ordinary switches apply." };
  const inst = await db.from("cin7_instances").select("id, account_id, active").eq("org_id", orgId);
  if (inst.error) return { state: "BLOCKED", message: "The organisation's Cin7 instances could not be read, so nothing can be confirmed." };
  const rows = (inst.data ?? []) as Array<{ id: string; account_id: string | null; active: boolean }>;
  const d = decideProductionWrite(env, { orgId, instanceId, accountId: rows.find((r) => r.id === instanceId)?.account_id ?? null, activeInstanceIds: rows.filter((r) => r.active).map((r) => r.id) });
  return d.allowed ? { state: "READY", message: "The Production write control would permit this write once it is confirmed." } : { state: "BLOCKED", message: `${d.reason} A confirmation cannot be given while this is so, and nothing can be sent to Cin7.` };
}

export async function previewToolboxQuoteWrite(db: Db, env: Env, orgId: string, quoteId: string): Promise<WritePreview> {
  const q = await db.from("quotes").select("id, status, instance_id, customer_name, location").eq("org_id", orgId).eq("id", quoteId).maybeSingle();
  if (q.error) throw new Error("The quotation could not be read.");
  if (!q.data) throw new Error("Quote not found.");
  const row = q.data as { id: string; status: string; instance_id: string; customer_name: string | null; location: string | null };
  const lines = await db.from("quote_lines").select("*").eq("quote_id", quoteId).order("line_number");
  if (lines.error) throw new Error("The quotation lines could not be read.");
  const payload = toolboxQuoteSubmitPayload({ quoteId, instanceId: row.instance_id, customer: row.customer_name, location: row.location }, (lines.data ?? []) as never);
  return { quoteId, status: row.status, summary: summariseToolboxQuotePayload(payload), payloadHash: payloadHash(payload), instanceId: row.instance_id, control: await controlFor(db, env, orgId, row.instance_id) };
}

/** Confirms exactly what the Manager previewed (`expectedHash`). Refuses when the quotation changed since, when the control is not READY, or when the status cannot be submitted. */
export async function confirmToolboxQuoteWrite(db: Db, env: Env, orgId: string, quoteId: string, expectedHash: string, reason: string, manager: { email: string }): Promise<{ confirmationId: string; expiresInMinutes: number; preview: WritePreview }> {
  const p = await previewToolboxQuoteWrite(db, env, orgId, quoteId);
  if (p.control.state !== "READY") throw new Error(p.control.message);
  if (!["draft", "failed", "submitting"].includes(p.status)) throw new Error(`This quotation cannot be submitted (status: ${p.status}), so there is nothing to confirm.`);
  if (p.payloadHash !== expectedHash) throw new Error("The quotation changed since you reviewed it. Review it again before confirming.");
  const id = await issueWriteConfirmation(db, { orgId, instanceId: p.instanceId, action: TOOLBOX_QUOTE_SUBMIT_ACTION, payloadHash: p.payloadHash }, manager, reason);
  return { confirmationId: id, expiresInMinutes: CONFIRMATION_TTL_MINUTES, preview: p };
}

export interface ConfirmationRow { id: string; action: string; confirmed_by_email: string; reason: string; created_at: string; expires_at: string; consumed_at: string | null; consumed_by_email: string | null }
export async function listRecentConfirmations(db: Db, orgId: string, limit = 25): Promise<ConfirmationRow[]> {
  const r = await db.from("newquip_write_confirmations").select("id, action, confirmed_by_email, reason, created_at, expires_at, consumed_at, consumed_by_email").eq("org_id", orgId).order("created_at", { ascending: false }).limit(limit);
  if (r.error) return [];
  return (r.data ?? []) as ConfirmationRow[];
}

export async function candidateQuotes(db: Db, orgId: string): Promise<Array<{ id: string; customer_name: string | null; location: string | null; status: string; updated_at: string }>> {
  const r = await db.from("quotes").select("id, customer_name, location, status, updated_at").eq("org_id", orgId).in("status", ["draft", "failed", "submitting"]).order("updated_at", { ascending: false }).limit(50);
  return r.error ? [] : ((r.data ?? []) as never);
}
