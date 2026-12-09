// Rep isolation for the approvals surfaces: an approval request for a QUOTE is visible only to people who may see that quotation (src/lib/newquip-quotes/quote-access.ts).
// Requests for other document types (claims, variations) are unchanged here. Used by the approvals Server Actions on every read and decision.
import { canAccessQuote, QUOTE_NOT_FOUND, type QuoteAccessActor } from "@/lib/newquip-quotes/quote-access";
import { listQuotes, loadQuote } from "@/lib/newquip-quotes/quote-store";
import { resolveRoles } from "./role-store";
import { toQuoteRoles } from "./roles";
import type { createServiceRoleClient } from "@/supabase/server";

type Db = ReturnType<typeof createServiceRoleClient>;
export interface ScopeCtx { orgId: string; userId: string; email: string; isManager: boolean }
const actorOf = async (db: Db, c: ScopeCtx): Promise<QuoteAccessActor> => ({ orgId: c.orgId, email: c.email, tier: c.isManager ? "admin" : "member", roles: toQuoteRoles(await resolveRoles(db, c.orgId, c.userId, c.isManager)) });

/** A predicate over approval requests: QUOTE requests only when the viewer may see that quotation; everything else passes. One quotation read for the whole list. */
export async function requestScope(db: Db, c: ScopeCtx): Promise<(r: { doc_type: string; doc_id: string }) => boolean> {
  const a = await actorOf(db, c);
  if (a.tier === "admin" || a.roles.has("manager")) return () => true;
  const byId = new Map((await listQuotes(db, c.orgId)).map((q) => [q.id, q]));
  return (r) => { if (r.doc_type !== "QUOTE") return true; const q = byId.get(r.doc_id); return !!q && canAccessQuote(a, q); };
}

/** Refuses (as "not found") a QUOTE document the viewer may not see. */
export async function assertDocumentVisible(db: Db, c: ScopeCtx, docType: string, docId: string): Promise<void> {
  if (docType !== "QUOTE") return;
  const a = await actorOf(db, c);
  const q = await loadQuote(db, c.orgId, docId);
  if (!q || !canAccessQuote(a, q)) throw new Error(QUOTE_NOT_FOUND);
}
