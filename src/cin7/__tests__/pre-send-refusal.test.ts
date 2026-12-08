import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/cin7/rate-limit", () => ({ acquireCin7Slot: vi.fn(async () => "granted"), reportCin7RateLimitCooldown: vi.fn() }));

import { cin7Request } from "../http";
import { acquireCin7Slot } from "@/cin7/rate-limit";
import { createSaleProgressInvoice } from "../sale-invoice-write";
import { createAdvancedSale } from "../sale-order-write";
import { cin7WritesEnabled, NEWQUIP_REQUIRED_SUPABASE_REF } from "@/lib/projects/write-flag";
import { toolboxQuoteWritesEnabled } from "@/newquip/toolbox-quote-write";

const creds = { accountId: "a", applicationKey: "k" } as never;
const invoice = { saleId: "s", memo: "m", invoiceDate: "2026-01-01", invoiceDueDate: "2026-01-31", taxRule: "t", account: "200", charges: [{ description: "c", priceExVat: 100, taxAmount: 15 }] };
const header = { customer: "Test Customer", location: "Main", saleOrderDate: "2026-01-01", taxRule: "t", externalId: "x" };
const charge = { description: "c", priceExVat: 100, taxAmount: 15, taxRule: "t", account: "200" };

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.mocked(acquireCin7Slot).mockResolvedValue("granted"); });

describe("refusals made before fetch are definitely not sent", () => {
  it.each([
    ["read-only deployment", () => vi.stubEnv("CIN7_READ_ONLY", "1")],
    ["rate coordinator", () => { vi.mocked(acquireCin7Slot).mockResolvedValue("blocked"); vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 20 }); }],
  ])("%s: invoice and sale writers report rejected, not uncertain", async (_n, arrange) => {
    const fetchSpy = vi.fn(); vi.stubGlobal("fetch", fetchSpy);
    arrange();
    const run = Promise.all([createSaleProgressInvoice(creds, invoice), createAdvancedSale(creds, header, [], [charge])]);
    if (vi.isFakeTimers()) await vi.runAllTimersAsync();
    const [inv, sale] = await run;
    vi.useRealTimers();
    expect(inv).toMatchObject({ kind: "rejected", httpStatus: 0 });
    expect(sale).toMatchObject({ kind: "rejected", httpStatus: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("a refusal after an earlier attempt reached Cin7 is NOT flagged as unsent", async () => {
    vi.mocked(acquireCin7Slot).mockResolvedValueOnce("granted").mockResolvedValue("blocked");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("dropped"); }));
    await expect(cin7Request(creds, "/sale", { method: "PUT", maxRetries: 1, operationTimeoutMs: 5 })).rejects.toMatchObject({ notSent: false });
  });
  it("both write gates report writes as disabled on a read-only deployment", () => {
    const url = `https://${NEWQUIP_REQUIRED_SUPABASE_REF}.supabase.co`;
    const env = { SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_URL: url, VERCEL_ENV: "preview", NEWQUIP_CIN7_WRITES_ENABLED: "true", NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED: "true" };
    expect([cin7WritesEnabled(env), toolboxQuoteWritesEnabled(env)]).toEqual([true, true]);
    expect([cin7WritesEnabled({ ...env, CIN7_READ_ONLY: "1" }), toolboxQuoteWritesEnabled({ ...env, CIN7_READ_ONLY: "1" })]).toEqual([false, false]);
  });
});
