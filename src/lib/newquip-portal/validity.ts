// Quotation validity (pure, dependency-free: shared with the public portal). A document is valid up to and including its printed validUntil, as a calendar date in
// Africa/Johannesburg (UTC+02:00, no daylight saving). The only exception is a Manager's recorded extension of THAT document. Issued documents are never altered.
export interface ValidityExtension { documentId: string; until: string; previousUntil: string; reason: string; by: string; at: string; ownerEmail?: string | null }

export const sastDate = (at: Date = new Date()): string => new Date(at.getTime() + 2 * 3_600_000).toISOString().slice(0, 10);

/** The extensions stored on a company-profile row (see commercial-block.ts GOVERNANCE_KEYS). Anything malformed is ignored, so it can never extend anything. */
export function extensionsOf(profile: unknown): ValidityExtension[] {
  const list = (profile as { validityExtensions?: unknown } | null | undefined)?.validityExtensions;
  return Array.isArray(list) ? (list as ValidityExtension[]).filter((x) => !!x && typeof x.documentId === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x.until)) : [];
}

type Dated = { id: string; content: { quote?: { validUntil?: string } } };
export function effectiveValidUntil(doc: Dated, extensions: readonly ValidityExtension[]): string | null {
  const printed = doc.content.quote?.validUntil;
  if (!printed) return null;
  return extensions.filter((x) => x.documentId === doc.id).reduce((a, x) => (x.until > a ? x.until : a), printed);
}
export const expiredOn = (validUntil: string | null, date: string): boolean => validUntil !== null && date > validUntil;

/** The document a quotation stands on: the latest REAL one. A UAT test PDF issued later never supersedes it. With no real document, the latest. */
export const currentDocumentOf = <T extends { content: { testOnly?: boolean } }>(newestFirst: readonly T[]): T | null => newestFirst.find((d) => d.content.testOnly !== true) ?? newestFirst[0] ?? null;
/** May this issued document still be acted on? The latest one (a test document's own flow), or the current real one. */
export const isCurrentDocument = <T extends { id: string; content: { testOnly?: boolean } }>(newestFirst: readonly T[], id: string): boolean => newestFirst[0]?.id === id || currentDocumentOf(newestFirst)?.id === id;
