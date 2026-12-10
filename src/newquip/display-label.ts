// Display only: stored labels (tax rule, price-source name) carry internal programme wording that customers' staff should not read. The stored value is never changed.
export const displayLabel = (s: string): string => s.replace(/ \(NewQuip POC\)/g, "").replace(/ [–-] POC controlled snapshot/g, " (controlled snapshot)");
