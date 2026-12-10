import "server-only";
// A voided Cin7 document: record it, with a reason, after a READ-ONLY read-back. Nothing is ever written to Cin7. The original reference stays on its
// row (the schema keeps one posting per claim and one Sale per project). A new document becomes possible only where the record never carried one:
// an UNCERTAIN attempt whose document turns out to be voided, and nothing live carries its reference.
import type { createServiceRoleClient } from "@/supabase/server";
import { isVoided } from "./cin7-posting";
import type { Cin7Port, PostingRow, WriteGates } from "./cin7-posting-store";
import { loadSaleLink } from "./cin7-posting-store";
import { loadCreation, splitVoidedSales, type SaleCreationPort } from "./cin7-sale-creation-store";
import { SETTLING_MESSAGE, hasSettled } from "./posting-staleness";

type Db = ReturnType<typeof createServiceRoleClient>;
type Gates = Pick<WriteGates, "orgEnabled" | "isManager">;
export interface VoidResult { message: string; retryAllowed: boolean; documents: string[] }

function fail(message: string): never {
  throw new Error(message);
}
function check(gates: Gates, reason: string): string {
  if (!gates.orgEnabled) fail("Cin7 recovery is not enabled for this organization.");
  if (!gates.isManager) fail("Only a manager can record a voided Cin7 document.");
  const why = reason.trim();
  if (!why) fail("A reason is required.");
  return why.slice(0, 500);
}
/** Appends to the row's evidence, keeping what was there. */
const withVoid = (evidence: unknown, entry: Record<string, unknown>) => {
  const e = (evidence ?? {}) as { voids?: unknown[] };
  return { ...e, voids: [...(e.voids ?? []), entry] };
};

export async function recordVoidedInvoice(
  db: Db, port: Cin7Port, gates: Gates, email: string, input: { orgId: string; projectId: string; claimId: string; reason: string; now?: Date },
): Promise<VoidResult> {
  const reason = check(gates, input.reason);
  const now = input.now ?? new Date();
  const r = await db.from("project_claim_cin7_postings").select("*").eq("org_id", input.orgId).eq("project_id", input.projectId).eq("claim_id", input.claimId).maybeSingle();
  if (r.error) fail(r.error.message);
  const posting = r.data as PostingRow | null;
  const recorded = posting?.posting_state === "CREATED" || posting?.posting_state === "RECONCILED";
  if (!posting || (!recorded && posting.posting_state !== "FAILED_UNCERTAIN")) fail("Nothing to record for this claim.");
  if (recorded && posting.last_error_code === "INVOICE_VOIDED") return { message: "Already recorded as voided.", retryAllowed: false, documents: [posting.cin7_invoice_number!] };

  const sale = await port.fetchSale(posting.cin7_sale_id);
  if (sale.id !== posting.cin7_sale_id) fail("Cin7 returned a different Sale; nothing was changed.");
  const live = sale.invoices.filter((i) => i.memo === posting.memo && !isVoided(i.status));
  if (live.length) fail(`Cin7 holds a live invoice (${live.map((i) => i.invoiceNumber ?? "?").join(", ")}) with this claim's reference. Nothing was changed.`);
  const mine = recorded
    ? sale.invoices.filter((i) => i.invoiceNumber === posting.cin7_invoice_number && (!i.taskId || !posting.cin7_task_id || i.taskId === posting.cin7_task_id))
    : sale.invoices.filter((i) => i.memo === posting.memo);
  if (!mine.length || mine.some((i) => !isVoided(i.status)) || (recorded && mine.length !== 1)) fail("Cin7 does not show this claim's invoice as VOIDED. Nothing was changed.");
  if (!recorded && !hasSettled(Date.parse(posting.requested_at), now.getTime())) fail(SETTLING_MESSAGE);

  const documents = mine.map((i) => i.invoiceNumber ?? "?");
  const evidence = withVoid(posting.evidence, { documents, taskIds: mine.map((i) => i.taskId), reason, by: email, at: now.toISOString() });
  const message = recorded
    ? `Invoice ${documents.join(", ")} is voided in Cin7. Recorded. This app cannot post this claim again.`
    : `Invoice ${documents.join(", ")} is voided in Cin7 and no live one exists. A retry is now permitted.`;
  const u = await db.from("project_claim_cin7_postings").update(
    recorded
      ? { cin7_status: "VOIDED", last_error_code: "INVOICE_VOIDED", last_error_message: message, evidence }
      : { posting_state: "FAILED_CONFIRMED_NO_WRITE", last_error_code: "RECONCILED_VOIDED", last_error_message: message, evidence },
  ).eq("org_id", input.orgId).eq("id", posting.id).eq("posting_state", posting.posting_state).select("*");
  if (u.error || !u.data?.length) fail("The posting changed meanwhile; try again.");
  return { message, retryAllowed: !recorded, documents };
}

export async function recordVoidedSale(
  db: Db, port: SaleCreationPort, gates: Gates, email: string, input: { orgId: string; projectId: string; reason: string; now?: Date },
): Promise<VoidResult> {
  const reason = check(gates, input.reason);
  const now = input.now ?? new Date();
  const [link, row] = await Promise.all([loadSaleLink(db, input.orgId, input.projectId), loadCreation(db, input.orgId, input.projectId)]);
  if (!link && row?.creation_state !== "FAILED_UNCERTAIN" && row?.creation_state !== "CREATED") fail("Nothing to record for this project.");

  const known = link?.cin7_sale_id ?? row?.cin7_sale_id ?? null;
  const candidates = new Map<string, string | null>();
  if (known) candidates.set(known, link?.cin7_sale_number ?? row?.cin7_sale_number ?? null);
  if (!link && row) {
    const since = new Date(Date.parse(row.requested_at) - 86_400_000).toISOString();
    for (const f of await port.findByExternalId(row.plan.customer, row.external_id, since)) candidates.set(f.saleId, f.saleNumber);
  }
  const { live, voided } = await splitVoidedSales(port, [...candidates].map(([saleId, saleNumber]) => ({ saleId, saleNumber })));
  if (live.length || !voided.length) fail("The Sale is not VOIDED in Cin7 (or none was found). Nothing was changed.");
  const documents = voided.map((s) => s.saleNumber ?? s.saleId);

  // Only an uncertain attempt that never recorded a Sale may be released: the schema keeps a recorded Sale forever.
  const retry = !link && row?.creation_state === "FAILED_UNCERTAIN" && !row.cin7_sale_id && row.progress === "NONE";
  if (retry && !hasSettled(Date.parse(row.requested_at), now.getTime())) fail(SETTLING_MESSAGE);
  const message = retry
    ? `Sale ${documents.join(", ")} is voided in Cin7 and no live one exists. A new Sales Order may now be created.`
    : `Sale ${documents.join(", ")} is voided in Cin7. Recorded. This app cannot create a replacement for this project.`;
  if (row && (retry || row.last_error_code !== "SALE_VOIDED")) {
    const evidence = withVoid(row.evidence, { documents, saleIds: voided.map((s) => s.saleId), reason, by: email, at: now.toISOString() });
    const u = await db.from("project_cin7_sale_creations")
      .update({ ...(retry ? { creation_state: "FAILED_CONFIRMED_NO_WRITE" } : {}), last_error_code: "SALE_VOIDED", last_error_message: message, evidence })
      .eq("org_id", input.orgId).eq("id", row.id).eq("creation_state", row.creation_state).select("*");
    if (u.error || !u.data?.length) fail("The creation record changed meanwhile; try again.");
  }
  return { message, retryAllowed: retry, documents };
}
