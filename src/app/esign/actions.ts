"use server";
// E-sign server actions (design record §5.1, §5.1a; PR4). Async function exports ONLY: one
// non-function export fails the whole module at request time (CLAUDE.md). Types and helpers live
// in src/esign/send/*.
//
// Every action: requireEsignAccess("write") first (ESIGN_ENABLED + member + opt-in row +
// owner/admin + plan); org and actor come only from it. Refusals are fixed messages; only
// allow-listed outcome fields are logged (never the form, recipient, PDF bytes or tokens).
import { unstable_rethrow } from "next/navigation";
import { requireEsignAccess } from "@/esign/send/access";
import { parseSendForm } from "@/esign/send/form";
import { formError, logFields, toActionResult, type SendActionResult } from "@/esign/send/messages";
import { reconcileForOrg, sendForOrg } from "@/esign/send/server";
import { runReconcile } from "@/esign/poller/server";
import { cancelForOrg } from "@/esign/requests/server";
import { cancelMessage } from "@/esign/requests/cancel";
import { allowAll, supabaseThrottle } from "@/esign/throttle";
import { createServiceRoleClient } from "@/supabase/server";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Neutral on purpose: a caller who fails the gate learns nothing about e-sign (the page is a 404).
const unavailable = (): SendActionResult => ({ ok: false, message: "This action is not available." });
const failed = (): SendActionResult => ({ ok: false, message: "Something went wrong. Check the sale's signing status before trying again." });
const throttled = (): SendActionResult => ({ ok: false, message: "Too many requests for this organisation. Wait a few minutes and try again." });

export async function sendQuoteForSignatureAction(_prev: SendActionResult | null, formData: FormData): Promise<SendActionResult> {
  let current;
  try {
    current = await requireEsignAccess("write");
  } catch (e) {
    unstable_rethrow(e);
    return unavailable();
  }
  // Per-org and per-user send throttle (fails closed), counted before any Cin7 or provider call.
  if (!(await allowAll(supabaseThrottle(createServiceRoleClient()), [["send_org", current.orgId], ["send_user", current.userId]]))) return throttled();
  const parsed = parseSendForm(formData);
  if (!parsed.ok) return formError(parsed.field);
  try {
    const outcome = await sendForOrg(current, parsed.value);
    console.info("[esign] send", logFields(outcome));
    return toActionResult(outcome);
  } catch (e) {
    unstable_rethrow(e);
    console.error("[esign] send failed unexpectedly");
    return failed();
  }
}

export async function reconcileEsignRequestAction(requestId: string): Promise<SendActionResult> {
  let current;
  try {
    current = await requireEsignAccess("write");
  } catch (e) {
    unstable_rethrow(e);
    return unavailable();
  }
  if (typeof requestId !== "string" || !UUID.test(requestId)) return { ok: false, message: "This request is not waiting for confirmation." };
  if (!(await allowAll(supabaseThrottle(createServiceRoleClient()), [["reconcile_org", current.orgId]]))) return throttled();
  try {
    const outcome = await reconcileForOrg(current, requestId);
    console.info("[esign] reconcile", logFields(outcome));
    return toActionResult(outcome);
  } catch (e) {
    unstable_rethrow(e);
    console.error("[esign] reconcile failed unexpectedly");
    return failed();
  }
}

/**
 * "Reconcile now" (design record §5.1a, pilot): one bounded poller batch for the caller's org
 * only. Same write gate; the reply is aggregate counts, never ids.
 */
export async function reconcileOrgNowAction(_prev: { ok: boolean; message: string } | null): Promise<{ ok: boolean; message: string }> {
  void _prev; // useActionState's previous state is not needed
  let current;
  try {
    current = await requireEsignAccess("write");
  } catch (e) {
    unstable_rethrow(e);
    return { ok: false, message: "This action is not available." };
  }
  try {
    const c = await runReconcile(process.env, current.orgId);
    console.info("[esign] reconcile now", { examined: String(c.examined), skipped: c.skipped ?? "-" });
    // Neutral: never says whether another org's run holds the lease.
    if (c.skipped) return { ok: false, message: "Reconciliation ran recently. Try again in a few minutes." };
    return {
      ok: true,
      message: `Checked ${c.examined} open request(s): ${c.transitioned} updated, ${c.expired} expired, ${c.sendFailed} marked send failed, ${c.timeouts} sent for review, ${c.retries} to retry, ${c.archivedOrphans} orphan envelope(s) archived.`,
    };
  } catch (e) {
    unstable_rethrow(e);
    console.error("[esign] reconcile now failed unexpectedly");
    return { ok: false, message: "Reconciliation could not run. Try again shortly." };
  }
}

/**
 * Cancel one request of the caller's org (design record §5.1 step 7; PR8): `sent`/`viewed` →
 * `archived`, links revoked, provider envelope archived. Same write gate, per-org throttle. The form
 * carries only the request id and an explicit confirmation; the org comes from the gate.
 */
export async function cancelEsignRequestAction(_prev: { ok: boolean; message: string } | null, formData: FormData): Promise<{ ok: boolean; message: string }> {
  void _prev;
  let current;
  try {
    current = await requireEsignAccess("write");
  } catch (e) {
    unstable_rethrow(e);
    return unavailable();
  }
  const requestId = formData.get("requestId");
  if (typeof requestId !== "string" || !UUID.test(requestId)) return { ok: false, message: "This request was not found." };
  if (formData.get("confirm") !== "yes") return { ok: false, message: "Tick the box to confirm the cancellation." };
  if (!(await allowAll(supabaseThrottle(createServiceRoleClient()), [["cancel_org", current.orgId]]))) return throttled();
  try {
    const outcome = await cancelForOrg(current, requestId.toLowerCase());
    console.info("[esign] cancel", { status: outcome.status, reason: outcome.status === "refused" ? outcome.reason : "-" });
    return cancelMessage(outcome);
  } catch (e) {
    unstable_rethrow(e);
    console.error("[esign] cancel failed unexpectedly");
    return { ok: false, message: "Something went wrong. Refresh to check the request's status before trying again." };
  }
}
