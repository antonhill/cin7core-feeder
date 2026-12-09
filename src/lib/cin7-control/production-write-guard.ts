import "server-only";
// The one entry point a Production Cin7 write for NewQuip goes through: decide (switch, allowlist, single active instance, company identity), spend the single-use Manager
// confirmation, record the audit entry BEFORE anything is sent, then hand back a request-scoped permit that the Cin7 gateway checks. Without a permit the gateway refuses.
import type { createServiceRoleClient } from "@/supabase/server";
import { logActivityStrict } from "@/lib/activity-log";
import { decideProductionWrite, isProtectedTarget, isUnrestrictedProduction } from "./production-write-control";
import type { WritePermit } from "./production-write-permit";
import { consumeWriteConfirmation, payloadHash } from "./write-confirmation";

type Db = ReturnType<typeof createServiceRoleClient>;
/** `permit` is set only for a permitted Production write: the CALLER must enter it (enterWritePermit / runWithWritePermit) in its own async flow; a helper cannot do it for them. */
export type GuardResult = { ok: true; production: boolean; permit?: WritePermit } | { ok: false; error: string };

/**
 * Returns { ok: true, production: false } when the control does not apply (not an unrestricted Production, or not a protected organisation/instance): the caller's own gates decide.
 * In a protected Production it either returns ok with a permit to enter, or an error that says nothing was sent.
 */
export async function guardProductionCin7Write(
  db: Db, env: Readonly<Record<string, string | undefined>>,
  w: { orgId: string; instanceId: string; action: string; payload: unknown; confirmationId: string | null; actor: { userId: string; email: string } },
): Promise<GuardResult> {
  if (!isUnrestrictedProduction(env) || !isProtectedTarget(w)) return { ok: true, production: false };
  const stop = (m: string): GuardResult => ({ ok: false, error: `${m} Nothing was sent to Cin7.` });
  try {
    const inst = await db.from("cin7_instances").select("id, account_id, active").eq("org_id", w.orgId);
    if (inst.error) return stop("The organisation's Cin7 instances could not be read.");
    const rows = (inst.data ?? []) as Array<{ id: string; account_id: string | null; active: boolean }>;
    const mine = rows.find((r) => r.id === w.instanceId);
    const decision = decideProductionWrite(env, { orgId: w.orgId, instanceId: w.instanceId, accountId: mine?.account_id ?? null, activeInstanceIds: rows.filter((r) => r.active).map((r) => r.id) });
    if (!decision.allowed) return stop(decision.reason);
    const target = { orgId: w.orgId, instanceId: w.instanceId, action: w.action, payloadHash: payloadHash(w.payload) };
    await consumeWriteConfirmation(db, w.confirmationId ?? "", target, w.actor);
    await logActivityStrict(db, { orgId: w.orgId, actor: { userId: w.actor.userId, email: w.actor.email }, action: "newquip.production_cin7_write_permitted", summary: `A confirmed Production Cin7 write was permitted: ${w.action}`, detail: { instanceId: w.instanceId, action: w.action, payloadHash: target.payloadHash, confirmationId: w.confirmationId } });
    return { ok: true, production: true, permit: { orgId: w.orgId, instanceId: w.instanceId, action: w.action, confirmationId: w.confirmationId! } };
  } catch (e) {
    return stop(e instanceof Error ? e.message : "The write could not be confirmed.");
  }
}
