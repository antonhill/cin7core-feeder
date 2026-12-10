import type { BundlePart } from "../actions";
import type { DeliveryView } from "../delivery-actions";
import type { QuoteDocumentsView } from "../document-actions";
import type { QuoteCustomerView } from "../customer-actions";
import type { BudgetStatus } from "../budget-actions";
import type { ReadinessPanelView } from "../governance-actions";
import type { WorkspaceBundle } from "@/lib/newquip-quotes/pricing-service";
import { inputSince } from "@/lib/shared-mount-read";

// The opening page bundle (getQuotePageBundleAction) hands the approved quotation's delivery status and issued documents to the page's gate and to the Stage 4 / 5 panels, so they do not
// each read them again. A seed is valid for ONE use per consumer (the gate once; a panel once, then it asks the page to drop it), only for the exact quotation version AND viewer it was read for
// (id, last update, linked Project, revision, organisation, the viewer's roles and cost visibility) and only for 30 seconds, measured from the SERVER's read time (`readAt`) and from its arrival
// here (`at`, so a client clock that is behind the server's can never extend it). After that, or after any change, every consumer reads for itself as it always did.
export interface BundleSeed {
  key: string; /** When the bundle arrived in this browser (client clock). */ at: number; /** When the server read the data (server clock, carried in the bundle). */ readAt: number;
  delivery?: BundlePart<DeliveryView>; documents?: BundlePart<QuoteDocumentsView>;
  gateUsed: boolean;
}
export const SEED_MAX_AGE_MS = 30_000;
export const gateKeyOf = (q: { id: string; updated_at: string; project_id: string | null }): string => `${q.id}:${q.updated_at}:${q.project_id ?? ""}`;
/** What a seed is bound to: the quotation version AND the viewer (organisation, roles, cost visibility). A seed produced for anything else is never used. */
export const seedKeyOf = (q: { id: string; updated_at: string; project_id: string | null; revision: number; org_id: string }, v: { roles: readonly string[]; canViewCommercials: boolean }): string =>
  `${gateKeyOf(q)}:r${q.revision}:${q.org_id}:${[...v.roles].sort().join(",")}:${v.canViewCommercials ? "cost" : "nocost"}`;
export const seedFresh = (s: BundleSeed, now: number = Date.now()): boolean => now - s.at < SEED_MAX_AGE_MS && now - s.readAt < SEED_MAX_AGE_MS;
/** The seed a consumer may use: only one bound to exactly this quotation version and viewer (never when the key is unknown). */
export const seedIfBound = (s: BundleSeed | null, key: string): BundleSeed | null => (s && key !== "" && s.key === key ? s : null);

/**
 * The customer details and Budget status that arrive in the opening bundle, handed to the panels that would otherwise each read them (one server call each, queued one after another).
 * A part is used only for the exact quotation version and viewer it was read for, only for 10 seconds after the page opened (the panels mount, and re-mount once as the page settles, within a few
 * milliseconds), and ONLY while the person has not touched the page since the bundle arrived (any click, key press or submit - such as choosing another customer - ends it). After that every panel reads
 * for itself, exactly as before. Nothing is kept beyond this page view.
 */
export interface OpeningReads { key: string; at: number; readAt: number; customer?: BundlePart<QuoteCustomerView>; budget?: BundlePart<BudgetStatus>; readiness?: BundlePart<ReadinessPanelView>; pricing?: BundlePart<WorkspaceBundle> }
/** How long after the page opened these reads may still stand in for a panel's own read. Short on purpose: it only has to cover the panels mounting (and re-mounting) as the page opens. */
export const OPENING_MAX_AGE_MS = 10_000;
export type TakeOpeningRead = <K extends "customer" | "budget" | "readiness" | "pricing">(part: K, consumer: string) => NonNullable<OpeningReads[K]> | null;
export function takeOpeningRead<K extends "customer" | "budget" | "readiness" | "pricing">(o: OpeningReads | null, currentKey: string, part: K, consumer: string, now: number = Date.now(), touched: (sinceMs: number) => boolean = inputSince): NonNullable<OpeningReads[K]> | null {
  if (!o || currentKey === "" || o.key !== currentKey) return null;
  if (now - o.at >= OPENING_MAX_AGE_MS || now - o.readAt >= OPENING_MAX_AGE_MS) return null;
  if (touched(o.at)) return null;
  const p = o[part]; if (!p || !p.ok || p.data === undefined) return null;
  void consumer; return p as NonNullable<OpeningReads[K]>;
}
