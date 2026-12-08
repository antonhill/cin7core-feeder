import { COMMERCIAL_SCHEMA, parseCommercialSettings, type CommercialSettings } from "@/newquip/pricing/commercial-settings";

// THE INTERIM STORE for Manager-entered commercial settings (pure helpers; the database calls live in document-store.ts).
//
// There is deliberately NO new table: the owner has not approved a database change. Settings live as a versioned `commercial` block INSIDE the existing append-only
// newquip_company_profiles.profile jsonb (every save inserts a NEW row; earlier rows are never changed). They are kept strictly apart from the customer-facing fields:
//   - `latestProfile()` returns the profile WITHOUT the block, so the customer-document builder, the missing-fields check and the company-details page can never read it;
//   - saving company details (cleanProfile builds a fresh object) carries the existing block forward untouched;
//   - saving commercial settings carries the customer-facing fields forward untouched.
// MIGRATION PATH: a dedicated append-only newquip_commercial_settings table (org_id, revision, settings jsonb, entered_by, created_at, Manager-only write, Rep-isolated read like
// the 0122 tables); backfill from the latest `commercial` block of each org's newest profile row; then stop writing the block here. The block shape is the table's row shape.
// Database-level Rep isolation of newquip_company_profiles (migration 0122) is what keeps a Rep's own session from reading the block directly; the application never sends it to a Rep.

export interface CommercialBlock {
  schema: typeof COMMERCIAL_SCHEMA;
  /** 1, 2, 3 ... counts commercial changes only (a company-details save does not bump it). */
  revision: number;
  enteredBy: string;
  enteredAt: string;
  /** The revision at which a PRICING-RELEVANT setting (anything but the exchange rates) last changed. A refresh of the rates alone moves `revision` but not `epoch`, so a quotation priced under an earlier revision stays consistent. Absent on older blocks (then epoch = revision). */
  epoch?: number;
  settings: CommercialSettings;
}
export interface CommercialVersion { revision: number; /** see CommercialBlock.epoch */ epoch: number; enteredBy: string; enteredAt: string; settings: CommercialSettings }

/** True when two settings differ ONLY in their exchange rates (and the rates' maximum age is the same). */
export function sameExceptFx(a: CommercialSettings, b: CommercialSettings): boolean {
  // Stable: object keys are sorted so the order a form or the database returns them in can never look like a change.
  const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([x], [y]) => x.localeCompare(y)).map(([k, x]) => [k, canon(x)])) : v);
  const strip = (s: CommercialSettings) => JSON.stringify(canon({ ...s, fx: {} }));
  return strip(a) === strip(b);
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Manager governance records kept beside the commercial block: commercial-readiness approvals (commercial-readiness.ts) and quotation validity extensions (newquip-portal/validity.ts). */
export const GOVERNANCE_KEYS = ["commercialApprovals", "validityExtensions"] as const;
export type GovernanceKey = (typeof GOVERNANCE_KEYS)[number];

/** The profile exactly as the customer-facing code may see it: no `commercial` key and no governance records, ever. */
export function withoutCommercial<T extends object>(profile: T): T {
  const rest = { ...profile } as Record<string, unknown>;
  for (const k of ["commercial", ...GOVERNANCE_KEYS]) delete rest[k];
  return rest as T;
}

export const governanceList = (profile: unknown, key: GovernanceKey): unknown[] => (isObj(profile) && Array.isArray(profile[key]) ? (profile[key] as unknown[]) : []);
/** The next profile jsonb with one governance record appended; everything else carried forward verbatim. */
export function nextProfileWithRecord(storedProfile: unknown, key: GovernanceKey, record: object): Record<string, unknown> {
  const base = isObj(storedProfile) ? storedProfile : {};
  return { ...base, [key]: [...governanceList(base, key), record] };
}

/** The commercial block of a stored profile, or null when there is none or it does not validate (a damaged block is treated as not set, never trusted). */
export function commercialOf(profile: unknown, nowIso: string): CommercialVersion | null {
  if (!isObj(profile) || !isObj(profile.commercial)) return null;
  const c = profile.commercial;
  const parsed = parseCommercialSettings(c.settings, nowIso);
  if (!parsed.ok || c.schema !== COMMERCIAL_SCHEMA || !Number.isSafeInteger(c.revision) || (c.revision as number) < 1 || typeof c.enteredBy !== "string" || typeof c.enteredAt !== "string") return null;
  const epoch = Number.isSafeInteger(c.epoch) && (c.epoch as number) >= 1 && (c.epoch as number) <= (c.revision as number) ? (c.epoch as number) : (c.revision as number);
  return { revision: c.revision as number, epoch, enteredBy: c.enteredBy, enteredAt: c.enteredAt, settings: parsed.value };
}

/** The next profile jsonb for a commercial change: every customer-facing field carried forward verbatim, the block replaced by the next revision. */
export function nextProfileWithCommercial(storedProfile: unknown, prior: CommercialVersion | null, settings: CommercialSettings, enteredBy: string, nowIso: string): Record<string, unknown> {
  const base: Record<string, unknown> = isObj(storedProfile) ? { ...storedProfile } : {};
  const revision = (prior?.revision ?? 0) + 1;
  const epoch = prior && sameExceptFx(prior.settings, settings) ? prior.epoch : revision;
  const block: CommercialBlock = { schema: COMMERCIAL_SCHEMA, revision, epoch, enteredBy, enteredAt: nowIso, settings };
  return { ...base, commercial: block };
}

/** The next profile jsonb for a company-details change: the validated customer fields, with the stored block (if any) carried forward byte for byte. */
export function nextProfileWithDetails(cleanDetails: object, storedProfile: unknown): Record<string, unknown> {
  const block = isObj(storedProfile) && isObj(storedProfile.commercial) ? storedProfile.commercial : undefined;
  const kept = Object.fromEntries(GOVERNANCE_KEYS.flatMap((k) => (isObj(storedProfile) && storedProfile[k] !== undefined ? [[k, storedProfile[k]]] : [])));
  return { ...cleanDetails, ...(block ? { commercial: block } : {}), ...kept };
}
