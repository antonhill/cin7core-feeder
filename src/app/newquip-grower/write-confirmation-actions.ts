"use server";

// NewQuip: the Manager confirmation screen for a Production Cin7 write. MANAGER ONLY, on a two-factor session, never in Demo Mode, re-authorised inside EVERY action. Confirming creates a
// single-use code (10 minutes, bound to this exact quotation content); it does not send anything to Cin7 and cannot enable Production writes, which stay off unless the separate switch,
// allowlist and company checks all pass. Only async functions and erased types are exported.
import { authoriseActor, auditActor, errText } from "./actor";
import { requireAal2 } from "@/lib/require-privileged";
import { createServiceRoleClient } from "@/supabase/server";
import { candidateQuotes, confirmToolboxQuoteWrite, listRecentConfirmations, previewToolboxQuoteWrite, type ConfirmationRow, type WritePreview } from "@/lib/cin7-control/confirmation-service";

export interface WriteConfirmResult<T> { ok: boolean; error?: string; data?: T }
export interface WriteConfirmOverview { quotes: Array<{ id: string; customer_name: string | null; location: string | null; status: string; updated_at: string }>; recent: ConfirmationRow[]; me: string }
export interface WriteConfirmIssued { confirmationId: string; expiresInMinutes: number; preview: WritePreview }

async function manager() {
  const a = await authoriseActor();
  if (a.demo) throw new Error("Production write confirmations are not available in Demo Mode.");
  if (!a.roles.has("manager") || a.tier !== "admin") throw new Error("Only a Manager can confirm a Production Cin7 write.");
  return a;
}

export async function getWriteConfirmationOverviewAction(): Promise<WriteConfirmResult<WriteConfirmOverview>> {
  try {
    const a = await manager(); const db = createServiceRoleClient();
    return { ok: true, data: { quotes: await candidateQuotes(db, a.orgId), recent: await listRecentConfirmations(db, a.orgId), me: a.email } };
  } catch (e) { return { ok: false, error: errText(e) }; }
}

export async function previewProductionWriteAction(quoteId: string): Promise<WriteConfirmResult<WritePreview>> {
  try {
    if (typeof quoteId !== "string" || !/^[0-9a-f-]{36}$/i.test(quoteId)) throw new Error("Choose a quotation.");
    const a = await manager();
    return { ok: true, data: await previewToolboxQuoteWrite(createServiceRoleClient(), process.env, a.orgId, quoteId) };
  } catch (e) { return { ok: false, error: errText(e) }; }
}

export async function confirmProductionWriteAction(quoteId: string, expectedHash: string, reason: string): Promise<WriteConfirmResult<WriteConfirmIssued>> {
  try {
    if (typeof quoteId !== "string" || !/^[0-9a-f-]{36}$/i.test(quoteId) || typeof expectedHash !== "string" || !/^[0-9a-f]{64}$/.test(expectedHash) || typeof reason !== "string") throw new Error("The request was not valid.");
    const a = await manager();
    await requireAal2("confirm a Production Cin7 write");
    const db = createServiceRoleClient();
    const r = await confirmToolboxQuoteWrite(db, process.env, a.orgId, quoteId, expectedHash, reason, { email: a.email });
    await auditActor(db, a, { action: "newquip.production_write_confirmed", summary: "A Manager confirmed one Production Cin7 write (single use; nothing was sent)", detail: { quoteId, payloadHash: expectedHash, instanceId: r.preview.instanceId, expiresInMinutes: r.expiresInMinutes } });
    return { ok: true, data: r };
  } catch (e) { return { ok: false, error: errText(e) }; }
}
