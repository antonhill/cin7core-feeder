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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Neutral on purpose: a caller who fails the gate learns nothing about e-sign (the page is a 404).
const unavailable = (): SendActionResult => ({ ok: false, message: "This action is not available." });
const failed = (): SendActionResult => ({ ok: false, message: "Something went wrong. Check the sale's signing status before trying again." });

export async function sendQuoteForSignatureAction(_prev: SendActionResult | null, formData: FormData): Promise<SendActionResult> {
  let current;
  try {
    current = await requireEsignAccess("write");
  } catch (e) {
    unstable_rethrow(e);
    return unavailable();
  }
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
