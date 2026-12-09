// Separation of duties for verifying a customer's emailed acceptance. Pure: no database, no environment.
// A person who prepared the quotation, handed it off, sent it, issued its response link or recorded the response may not VERIFY that acceptance;
// someone else must. Rejecting is always allowed: it is the safe direction, and it cannot start a Project.
export interface Actor { email: string; ownerEmail?: string | null }
export interface InvolvementSources {
  quote: { created_by_email?: string | null; handoff_by_email?: string | null };
  sends: ReadonlyArray<{ document_id: string; sent_by_email?: string | null; sent_by_owner_email?: string | null }>;
  links: ReadonlyArray<{ document_id: string; created_by_email?: string | null }>;
  response: { document_id: string; recorded_by_email?: string | null; recorded_by_owner_email?: string | null };
}
const norm = (v: string | null | undefined): string => (v ?? "").trim().toLowerCase();

/** Lower-cased emails of everyone involved in preparing, sending or recording this response. */
export function involvedEmails(s: InvolvementSources): Set<string> {
  const out = new Set<string>();
  const add = (v: string | null | undefined) => { const n = norm(v); if (n) out.add(n); };
  add(s.quote.created_by_email); add(s.quote.handoff_by_email);
  for (const x of s.sends) if (x.document_id === s.response.document_id) { add(x.sent_by_email); add(x.sent_by_owner_email); }
  for (const x of s.links) if (x.document_id === s.response.document_id) add(x.created_by_email);
  add(s.response.recorded_by_email); add(s.response.recorded_by_owner_email);
  return out;
}

/** Returns the refusal text when the reviewer is involved, otherwise null. The reviewer's own email and the owner email behind a shared login both count. */
export function verificationConflict(reviewer: Actor, s: InvolvementSources): string | null {
  const involved = involvedEmails(s);
  const me = [norm(reviewer.email), norm(reviewer.ownerEmail)].filter(Boolean);
  if (me.length === 0) return "Your identity could not be established, so you cannot verify this acceptance.";
  if (me.some((m) => involved.has(m))) return "You prepared, sent or recorded this quotation, so someone else must verify the customer's acceptance. You can still reject it.";
  return null;
}
