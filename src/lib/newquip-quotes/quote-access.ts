// REP-LEVEL ISOLATION for NewQuip quotations. Decided on the server for every quotation action, read and download; never by the client.
//   Manager (or organisation admin tier) .... every quotation in the organisation
//   Estimator ................................ quotations that have left the Rep (handed off or beyond), plus ones they created
//   Rep ...................................... quotations they created or handed off
// A person holding several roles gets the union. No identity, no roles, or a legacy quotation with no recorded creator means NO access for a Rep/Estimator (a Manager still sees it).
// A refusal looks exactly like "not found", so a Rep cannot probe for another Rep's quotation references or ids. Pure; the database read is in assertQuoteAccess.
import type { QuoteRole } from "@/newquip/quote/roles";

export interface QuoteAccessActor { orgId: string; email: string; tier: string; roles: ReadonlySet<QuoteRole> }
export interface QuoteAccessFacts { org_id?: string; state: string; created_by_email: string | null; handoff_by_email?: string | null }

const norm = (e: string | null | undefined): string => (e ?? "").trim().toLowerCase();
const KNOWN_EMAIL = (e: string): boolean => e.length > 3 && e.includes("@") && e !== "unknown";

/** Only the unit-test runner can switch isolation off (NODE_ENV is always "production" or "development" in every real deployment, so this can never be true there); the isolation tests switch it back on. */
const bypassedForTests = (): boolean => process.env.NODE_ENV === "test" && process.env.NEWQUIP_TEST_DISABLE_REP_ISOLATION === "1";

export function canAccessQuote(actor: QuoteAccessActor, q: QuoteAccessFacts): boolean {
  if (q.org_id !== undefined && q.org_id !== actor.orgId) return false;
  if (bypassedForTests()) return true;
  if (actor.tier === "admin" || actor.roles.has("manager")) return true;
  const me = norm(actor.email);
  if (!KNOWN_EMAIL(me)) return false;
  if (actor.roles.has("rep") && (norm(q.created_by_email) === me || norm(q.handoff_by_email) === me)) return true;
  if (actor.roles.has("estimator")) {
    if (norm(q.created_by_email) === me) return true;
    if (q.state !== "REP_DRAFT" || norm(q.handoff_by_email) !== "") return true;   // it has been handed to the estimating stage at least once
  }
  return false;
}

export const filterVisibleQuotes = <T extends QuoteAccessFacts>(actor: QuoteAccessActor, rows: readonly T[]): T[] => rows.filter((q) => canAccessQuote(actor, q));
export const QUOTE_NOT_FOUND = "Quote not found.";
