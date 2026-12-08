import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/authorization", () => ({ requireModuleAccess: vi.fn(), requireModuleWrite: vi.fn(async () => ({ userId: "u", orgId: "org", email: "a@example.com" })) }));
vi.mock("@/supabase/server", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/cin7/sale-quote-write", async (orig) => ({ ...(await orig<object>()), createSaleQuote: vi.fn(), findSaleByExternalId: vi.fn() }));
vi.mock("@/cin7/load-credentials", () => ({ loadCin7Credentials: vi.fn(async () => ({})) }));
vi.mock("@/cin7/customers", () => ({ fetchCustomerDefaults: vi.fn(async () => ({ taxRule: "VAT", revenueAccount: "200" })) }));
vi.mock("@/cin7/reference-lookups", async (orig) => ({ ...(await orig<object>()), fetchAllTaxRules: vi.fn(async () => []) }));

import { saveQuoteAction, submitQuoteAction } from "../actions";
import { createServiceRoleClient } from "@/supabase/server";
import { createSaleQuote, findSaleByExternalId } from "@/cin7/sale-quote-write";
import { fetchCustomerDefaults } from "@/cin7/customers";

const NOW = new Date("2026-03-10T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
let claimedAt: string;
let quoteStatus: string;
let storedCustomer: string;
/** The claim row found before claiming; null = none. */
let claimStatus: string | null;
let deletes: number;
let deleted: unknown[];
let filters: unknown[][];
/** Rows the draft update matched; the instance the quote moves to once the claim is taken. */
let updated: unknown[]; let switchTo: string | null; let storedInstance: string;
/** Changes made by a save once the claim is taken, or by a submit once the draft update has run. */
let location: string; let quantity: number; let onClaim: (() => void) | null; let statusAfterUpdate: string | null;
function db() {
  return {
    rpc: async () => { if (switchTo) storedInstance = switchTo; onClaim?.(); return { data: [{ claimed: true, existing_status: "pending" }], error: null }; },
    from: (t: string) => {
      const c: Record<string, unknown> = {};
      for (const m of ["select", "order", "in", "limit"]) c[m] = () => c;
      c.update = () => { if (statusAfterUpdate) quoteStatus = statusAfterUpdate; return c; };
      c.eq = (...a: unknown[]) => { filters.push(a); return c; };
      c.delete = () => { deletes++; filters = []; return c; };
      c.maybeSingle = async () => ({ data: t === "quotes" ? { id: "q1", status: quoteStatus, customer_name: storedCustomer, location, instance_id: storedInstance, updated_at: claimedAt } : claimStatus && { status: claimStatus, created_at: claimedAt }, error: null });
      c.then = (res: (v: unknown) => void) => res({ data: t === "quote_creation_claims" ? deleted : t === "quotes" ? updated : t === "quote_lines" ? [{ line_type: "product", product_sku: "A", quantity, unit_price: 1, discount_pct: 0 }] : [], error: null });
      return c;
    },
  } as unknown as ReturnType<typeof createServiceRoleClient>;
}
beforeEach(() => {
  vi.clearAllMocks(); deletes = 0; claimStatus = "ambiguous"; deleted = [{}]; filters = []; quoteStatus = "failed"; storedCustomer = "Test Customer"; updated = [{ id: "q1" }]; switchTo = null; storedInstance = "i"; location = "Main"; quantity = 1; onClaim = null; statusAfterUpdate = null; vi.useFakeTimers({ toFake: ["Date"], now: NOW });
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

describe("recovery of a quote left 'submitting'", () => {
  beforeEach(() => { quoteStatus = "submitting"; claimStatus = "pending"; });
  it.each(["pending", "ambiguous", null])("within the settle window (claim %s): no search, no create", async (status) => {
    claimStatus = status;
    claimedAt = ago(60_000);
    expect((await submitQuoteAction("q1")).ok).toBe(false);
    expect([vi.mocked(findSaleByExternalId).mock.calls.length, vi.mocked(createSaleQuote).mock.calls.length, deletes]).toEqual([0, 0, 0]);
  });
  it("adopts a sale found in Cin7, even when the customer's tax rule can no longer be read", async () => {
    claimedAt = ago(3600_000);
    vi.mocked(fetchCustomerDefaults).mockResolvedValueOnce(null);
    vi.mocked(findSaleByExternalId).mockResolvedValue({ saleId: "s1", quoteNumber: "SO-1" });
    expect(await submitQuoteAction("q1")).toMatchObject({ ok: true, data: { cin7SaleId: "s1" } });
    expect(createSaleQuote).not.toHaveBeenCalled();
  });
  it("creates once after a complete search finds nothing", async () => {
    claimedAt = ago(3600_000);
    expect((await submitQuoteAction("q1")).ok).toBe(true);
    expect(createSaleQuote).toHaveBeenCalledTimes(1);
  });
  it("an incomplete search never creates", async () => {
    claimedAt = ago(3600_000);
    vi.mocked(findSaleByExternalId).mockResolvedValue("incomplete");
    expect((await submitQuoteAction("q1")).ok).toBe(false);
    expect(createSaleQuote).not.toHaveBeenCalled();
  });
  it("two retries at once: the one that loses the discard creates nothing", async () => {
    claimedAt = ago(3600_000);
    deleted = [];
    const r = await submitQuoteAction("q1");
    expect(r.ok === false && r.error).toMatch(/Another retry/);
    expect(createSaleQuote).not.toHaveBeenCalled();
  });
});

describe("customer changed since the earlier attempt", () => {
  it("a renamed/removed customer is searched across all customers", async () => {
    claimedAt = ago(3600_000);
    vi.mocked(fetchCustomerDefaults).mockResolvedValue(null);
    const r = await submitQuoteAction("q1");
    expect(vi.mocked(findSaleByExternalId).mock.calls[0][1]).toBeNull();
    expect(r.ok).toBe(false);
    expect(createSaleQuote).not.toHaveBeenCalled();
    vi.mocked(fetchCustomerDefaults).mockResolvedValue({ taxRule: "VAT", revenueAccount: "200" } as never);
  });
  it("an editable draft with an unresolved claim is searched across all customers", async () => {
    quoteStatus = "draft";
    claimedAt = ago(3600_000);
    await submitQuoteAction("q1");
    expect(vi.mocked(findSaleByExternalId).mock.calls[0][1]).toBeNull();
  });
  it.each([["customer", { instanceId: "i", customerName: "Other" }], ["instance", { instanceId: "j", customerName: "Test Customer" }]])("saving a different %s is refused while an attempt is unresolved", async (_n, change) => {
    quoteStatus = "draft";
    claimedAt = ago(3600_000);
    deleted = [{ status: "ambiguous" }];
    const r = await saveQuoteAction({ quoteId: "q1", lines: [], ...change });
    expect(r.ok === false && r.error).toMatch(/unresolved/);
  });
});

describe("a save racing a submit", () => {
  it("an instance switch between the read and 'submitting' sends nothing", async () => {
    quoteStatus = "draft"; claimStatus = null; claimedAt = ago(3600_000); switchTo = "j";
    const r = await submitQuoteAction("q1");
    expect(r.ok === false && r.error).toMatch(/changed while submitting/);
    expect(createSaleQuote).not.toHaveBeenCalled();
  });
  it("a draft save that matches no row fails before the lines are touched", async () => {
    quoteStatus = "draft"; claimedAt = ago(3600_000); updated = [];
    const r = await saveQuoteAction({ quoteId: "q1", instanceId: "i", customerName: "Test Customer", lines: [] });
    expect(r.ok === false && r.error).toMatch(/no longer be edited/);
    expect(deletes).toBe(0);
  });
});

describe("nothing is sent that a concurrent save changed", () => {
  it.each([["location", () => { location = "Other"; }], ["line", () => { quantity = 2; }]])("a changed %s after the claim sends nothing", async (_n, change) => {
    quoteStatus = "draft"; claimStatus = null; claimedAt = ago(3600_000); onClaim = change;
    const r = await submitQuoteAction("q1");
    expect(r.ok === false && r.error).toMatch(/changed while submitting/);
    expect(createSaleQuote).not.toHaveBeenCalled();
  });
  it("a save does not replace lines once the quote has left draft after its header update", async () => {
    quoteStatus = "draft"; claimedAt = ago(3600_000); statusAfterUpdate = "submitting";
    const r = await saveQuoteAction({ quoteId: "q1", instanceId: "i", customerName: "Test Customer", lines: [] });
    expect(r.ok === false && r.error).toMatch(/lines were not changed/);
    expect(deletes).toBe(0);
  });
});
