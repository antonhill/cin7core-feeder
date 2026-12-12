// THE DECISION'S BLOCKERS, EACH ONCE. The approval gate lists several statements that are one fact told three ways (the sign-off is missing; costing is incomplete; the quotation is therefore not commercially ready). The
// status strip already says whose move it is, so the sign-off line adds nothing next to a real blocker, and "not commercially ready: costing incomplete" restates "costing is incomplete". Nothing is hidden that is
// not said by another line: this only removes statements that another line already makes. Pure presentation; the gates themselves are untouched.
export function distinctDecisionBlockers(texts: readonly string[]): string[] {
  const unique = [...new Set(texts.map((t) => t.trim()).filter(Boolean))];
  const costing = unique.some((t) => /^costing is incomplete/i.test(t));
  const kept = unique.filter((t) => !(costing && /^not commercially ready: costing incomplete/i.test(t)));
  const others = kept.filter((t) => !/sign-off is missing|awaiting estimator sign-off/i.test(t));
  return others.length > 0 ? others : kept;
}
