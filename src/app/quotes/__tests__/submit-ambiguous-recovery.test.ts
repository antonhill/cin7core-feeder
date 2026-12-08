import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/authorization", () => ({ requireModuleAccess: vi.fn(), requireModuleWrite: vi.fn(async () => ({ userId: "u", orgId: "org", email: "a@example.com" })) }));
vi.mock("@/supabase/server", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/cin7/sale-quote-write", async (orig) => ({ ...(await orig<object>()), createSaleQuote: vi.fn(), findSaleByExternalId: vi.fn() }));
vi.mock("@/cin7/load-credentials", () => ({ loadCin7Credentials: vi.fn(async () => ({})) }));
vi.mock("@/cin7/customers", () => ({ fetchCustomerDefaults: vi.fn(async () => ({ taxRule: "VAT", revenueAccount: "200" })) }));
vi.mock("@/cin7/reference-lookups", async (orig) => ({ ...(await orig<object>()), fetchAllTaxRules: vi.fn(async () => []) }));

import { submitQuoteAction } from "../actions";
import { createServiceRoleClient } from "@/supabase/server";
import { createSaleQuote, findSaleByExternalId } from "@/cin7/sale-quote-write";

const NOW = new Date("2026-03-10T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
let claimedAt: string;
/** The claim row found before claiming; null = none. */
let claimStatus: string | null;
let deletes: number;
let deleted: unknown[];
let filters: unknown[][];
function db() {
  return {
    rpc: async () => ({ data: [{ claimed: true, existing_status: "pending" }], error: null }),
    from: (t: string) => {
      const c: Record<string, unknown> = {};
      for (const m of ["select", "order", "update"]) c[m] = () => c;
      c.eq = (...a: unknown[]) => { filters.push(a); return c; };
      c.delete = () => { deletes++; filters = []; return c; };
      c.maybeSingle = async () => ({ data: t === "quotes" ? { status: "failed", customer_name: "Test Customer", location: "Main", instance_id: "i", updated_at: claimedAt } : claimStatus && { status: claimStatus, created_at: claimedAt }, error: null });
      c.then = (res: (v: unknown) => void) => res({ data: t === "quote_creation_claims" ? deleted : t === "quote_lines" ? [{ line_type: "product", product_sku: "A", quantity: 1, unit_price: 1, discount_pct: 0 }] : [], error: null });
      return c;
    },
  } as unknown as ReturnType<typeof createServiceRoleClient>;
}
beforeEach(() => {
  vi.clearAllMocks(); deletes = 0; claimStatus = "ambiguous"; deleted = [{}]; filters = []; vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.mocked(createServiceRoleClient).mockReturnValue(db());
  vi.mocked(findSaleByExternalId).mockResolvedValue(null);
  vi.mocked(createSaleQuote).mockResolvedValue({ saleId: "s2", quoteNumber: null, totals: { totalBeforeTax: 0, tax: 0, total: 0 } });
});
afterEach(() => vi.useRealTimers());

describe("recovery of an ambiguous quote submit", () => {
  it("a late retry searches from the original attempt, not from now", async () => {
    claimedAt = ago(3 * 24 * 3600_000);
    await submitQuoteAction("q1");
    const since = vi.mocked(findSaleByExternalId).mock.calls[0][3];
    expect(Date.parse(since)).toBeLessThan(Date.parse(claimedAt));
  });
  it("right after the attempt, 'not found' neither discards the claim nor creates again", async () => {
    claimedAt = ago(60_000);
    const r = await submitQuoteAction("q1");
    expect(r.ok === false && r.error).toMatch(/too soon after the attempt/);
    expect(deletes).toBe(0);
    expect(createSaleQuote).not.toHaveBeenCalled();
  });
  it("discards only the same ambiguous claim it checked", async () => {
    claimedAt = ago(3600_000);
    await submitQuoteAction("q1");
    expect(filters).toEqual(expect.arrayContaining([["status", "ambiguous"], ["created_at", claimedAt]]));
  });
  it("losing the race to another retry creates nothing", async () => {
    claimedAt = ago(3600_000);
    deleted = [];
    const r = await submitQuoteAction("q1");
    expect(r.ok === false && r.error).toMatch(/Another retry/);
    expect(createSaleQuote).not.toHaveBeenCalled();
  });
  it("an incomplete search keeps the claim and asks for a manual check", async () => {
    claimedAt = ago(3600_000);
    vi.mocked(findSaleByExternalId).mockResolvedValue("incomplete");
    const r = await submitQuoteAction("q1");
    expect(r.ok === false && r.error).toMatch(/Check Cin7.*QUOTE-q1/);
    expect(deletes).toBe(0);
    expect(createSaleQuote).not.toHaveBeenCalled();
  });
  it.each([["a claim left 'pending' (marking it ambiguous failed)", "pending"], ["no claim at all", null]])("a failed quote with %s still searches Cin7 before creating", async (_n, status) => {
    claimStatus = status;
    claimedAt = ago(3600_000);
    vi.mocked(findSaleByExternalId).mockResolvedValue({ saleId: "s1", quoteNumber: null });
    expect(await submitQuoteAction("q1")).toMatchObject({ ok: true, data: { cin7SaleId: "s1" } });
    expect(createSaleQuote).not.toHaveBeenCalled();
  });
  it("a stale 'pending' claim is discarded only as that same pending attempt, and only after a complete search", async () => {
    claimStatus = "pending";
    claimedAt = ago(3600_000);
    vi.mocked(findSaleByExternalId).mockResolvedValue("incomplete");
    await submitQuoteAction("q1");
    expect([deletes, vi.mocked(createSaleQuote).mock.calls.length]).toEqual([0, 0]);
    vi.mocked(findSaleByExternalId).mockResolvedValue(null);
    await submitQuoteAction("q1");
    expect(filters).toEqual(expect.arrayContaining([["status", "pending"], ["created_at", claimedAt]]));
    expect(createSaleQuote).toHaveBeenCalledTimes(1);
  });
});
