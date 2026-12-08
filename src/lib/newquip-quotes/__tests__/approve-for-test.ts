// Test helper: records a Manager approval of every Provisional commercial value on a quotation, through the real approval function.
import { approveReadiness, readinessFor } from "../governance";

export async function approveForTest(db: unknown, orgId: string, quoteId: string, again = false): Promise<void> {
  const view = await readinessFor(db as never, orgId, quoteId, {});
  const items = view.items.filter((i) => i.status === "provisional" || (again && i.status === "approved")).map((i) => ({ key: i.key, values: i.values }));
  if (items.length) await approveReadiness(db as never, orgId, quoteId, { email: "mgr@nq", ownerEmail: null }, items, {});
}
