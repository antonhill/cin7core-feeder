import { describe, expect, it, vi } from "vitest";

vi.mock("@/cin7/products", () => ({ findProductBySku: vi.fn(async () => { throw new Error("lookup failed"); }) }));
vi.mock("@/cin7/http", async (orig) => ({ ...(await orig<object>()), cin7Request: vi.fn() }));

import { Cin7ApiError, cin7Request } from "@/cin7/http";
import { createSaleQuote } from "../sale-quote-write";

const header = { customer: "Test Customer", location: "Main", saleOrderDate: "2026-01-01", taxInclusive: false, taxRule: "t", externalId: "QUOTE-x" };
const run = (outcome: () => Promise<unknown>) => {
  vi.mocked(cin7Request).mockImplementationOnce(outcome as never);
  return createSaleQuote({} as never, header, []);
};

describe("quote header create: only proven non-creation is definite", () => {
  it.each([500, 502, 504, 200, 429])("HTTP %i is ambiguous", async (status) => {
    await expect(run(async () => { throw new Cin7ApiError(status, "x", false); })).rejects.toMatchObject({ stage: "header", ambiguous: true });
  });
  it("a 200 without an ID is ambiguous", async () => {
    await expect(run(async () => ({}))).rejects.toMatchObject({ stage: "header", ambiguous: true });
    await expect(run(async () => undefined)).rejects.toMatchObject({ stage: "header", ambiguous: true });
  });
  it.each([
    ["4xx", new Cin7ApiError(400, "bad", false)],
    ["rate limit", new Cin7ApiError(503, "limited", true)],
    ["not sent", new Cin7ApiError(0, "read-only", false, false, true)],
  ])("%s is definite", async (_n, error) => {
    await expect(run(async () => { throw error; })).rejects.toMatchObject({ stage: "header", ambiguous: false });
  });
  it("a product lookup failure is a definite pre-create failure, so the claim is released", async () => {
    const line = { productSku: "A", productName: "A", quantity: 1, unitPrice: 1, discountPct: 0, taxRule: "t", taxRatePct: 0 };
    await expect(createSaleQuote({} as never, header, [line])).rejects.toMatchObject({ name: "SaleQuoteCreateError", stage: "header", ambiguous: false });
  });
});
