import { NEWQUIP_POC_CIN7_INSTANCE_ID } from "./access";
import { supabaseWiring } from "@/lib/projects/write-flag";

// The ONE, independent control for "may the Toolbox Quotes module create Cin7 quotations for the NewQuip POC organisation".
//
// It is deliberately NOT the NewQuip Grower switch (NEWQUIP_CIN7_WRITES_ENABLED, which governs Sales Orders, progress invoices and the other Projects writes). Turning one on never turns
// the other on, and this one cannot reach any writer except the Toolbox Quotes submit action.
//
// FAIL CLOSED: the environment variable alone never permits a write. ALL of these must hold, each checked independently:
//  1. NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED is exactly the string "true" ("TRUE", "1", "yes", " true" are OFF).
//  2. Approved deployment environment: a Vercel PREVIEW, or the dedicated UAT deployment (VERCEL_ENV=production AND CIN7_CREDENTIAL_STORE=uat). Any other
//     production, local, test or unknown environment is OFF. There is no production-approval mechanism in this build: production Toolbox quote writes stay OFF.
//  3. Approved database: both Supabase URLs point at the required project ref.
//  4. Approved integration target: the quote's Cin7 instance id is the NewQuip POC instance AND is listed in NEWQUIP_TOOLBOX_QUOTE_WRITE_INSTANCE_IDS (explicit, comma-separated;
//     unset or empty = nothing approved).
//  5. Explicit authorised actor: the signed-in user's email is listed in NEWQUIP_TOOLBOX_QUOTE_WRITE_USER_EMAILS (unset or empty = nobody is authorised).
//  * Every other organisation is unaffected: this module is never consulted for them.

export const TOOLBOX_QUOTE_WRITES_FLAG = "NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED";
export const TOOLBOX_QUOTE_WRITE_INSTANCES_ENV = "NEWQUIP_TOOLBOX_QUOTE_WRITE_INSTANCE_IDS";
export const TOOLBOX_QUOTE_WRITE_USERS_ENV = "NEWQUIP_TOOLBOX_QUOTE_WRITE_USER_EMAILS";

const list = (raw: string | undefined): string[] => (raw ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);

/** Approved deployment environment only (same rule as the Grower switch, restated here so the two can never drift into a wider rule silently). */
export function approvedQuoteWriteEnvironment(env: Record<string, string | undefined>): boolean {
  return env.VERCEL_ENV === "preview" || (env.VERCEL_ENV === "production" && env.CIN7_CREDENTIAL_STORE === "uat");
}

export function toolboxQuoteWritesEnabled(env: Record<string, string | undefined>): boolean {
  if (env[TOOLBOX_QUOTE_WRITES_FLAG] !== "true") return false;
  if (!approvedQuoteWriteEnvironment(env)) return false;
  return supabaseWiring(env).ok;
}

export type NewquipQuoteGate = { ok: true } | { ok: false; error: string };

const NOT_ENABLED = "Creating Cin7 quotations from the Toolbox is not enabled for this organization yet. Nothing was sent to Cin7.";

export function newquipQuoteSubmitGate(env: Record<string, string | undefined>, instanceId: string | null | undefined, actorEmail?: string | null): NewquipQuoteGate {
  if (!toolboxQuoteWritesEnabled(env)) return { ok: false, error: NOT_ENABLED };
  if (instanceId !== NEWQUIP_POC_CIN7_INSTANCE_ID || !list(env[TOOLBOX_QUOTE_WRITE_INSTANCES_ENV]).includes(NEWQUIP_POC_CIN7_INSTANCE_ID)) {
    return { ok: false, error: "This quotation is not linked to the approved NewQuip POC Cin7 instance, so it was not sent. Nothing was sent to Cin7." };
  }
  const who = (actorEmail ?? "").trim().toLowerCase();
  if (!who || !list(env[TOOLBOX_QUOTE_WRITE_USERS_ENV]).includes(who)) {
    return { ok: false, error: "You are not authorised to create Cin7 quotations from the Toolbox. Nothing was sent to Cin7." };
  }
  return { ok: true };
}
