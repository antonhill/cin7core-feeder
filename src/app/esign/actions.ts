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
