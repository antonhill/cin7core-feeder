import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/cin7/http", async (orig) => ({ ...(await orig<object>()), cin7Request: vi.fn() }));
vi.mock("@/cin7/sales", () => ({ fetchAllSalesList: vi.fn() }));

import { cin7Request } from "@/cin7/http";
import { fetchAllSalesList } from "@/cin7/sales";
import { findSaleByExternalId } from "../sale-quote-write";

const entry = (id: string, OrderDate: string) => ({ SaleID: id, Customer: "Test Customer", OrderDate });
const many = Array.from({ length: 100 }, (_, i) => entry(`later-${i}`, "2026-03-09T00:00:00"));
const find = () => findSaleByExternalId({} as never, "Test Customer", "QUOTE-x", "2026-01-01T11:00:00.000Z", "2026-01-01");
const detail = vi.mocked(cin7Request);

beforeEach(() => {
  detail.mockReset();
  detail.mockImplementation((async (_c: unknown, _p: string, o: { query: { ID: string } }) => ({ ID: o.query.ID, ExternalID: o.query.ID === "mine" ? "QUOTE-x" : "other" })) as never);
});

describe("bounded recovery search", () => {
  it("checks sales dated nearest the attempt first", async () => {
    vi.mocked(fetchAllSalesList).mockResolvedValue([...many, entry("mine", "2026-01-01T00:00:00")] as never);
    expect(await find()).toMatchObject({ saleId: "mine" });
    expect(detail).toHaveBeenCalledTimes(1);
  });
  it("stops at its limit and reports incomplete, never 'not found'", async () => {
    vi.mocked(fetchAllSalesList).mockResolvedValue(many as never);
    expect(await find()).toBe("incomplete");
    expect(detail.mock.calls.length).toBeLessThanOrEqual(40);
  });
  it("reports not found only after checking every candidate", async () => {
    vi.mocked(fetchAllSalesList).mockResolvedValue(many.slice(0, 3) as never);
    expect(await find()).toBeNull();
    expect(detail).toHaveBeenCalledTimes(3);
  });
});

describe("search without a usable customer name", () => {
  it("checks any customer's sale around the attempt date, and nothing far from it", async () => {
    vi.mocked(fetchAllSalesList).mockResolvedValue([{ ...entry("mine", "2026-01-01T00:00:00"), Customer: "Renamed" }, ...many] as never);
    expect(await findSaleByExternalId({} as never, null, "QUOTE-x", "2026-01-01T11:00:00.000Z", "2026-01-01")).toMatchObject({ saleId: "mine" });
    vi.mocked(fetchAllSalesList).mockResolvedValue(many as never);
    detail.mockClear();
    expect(await findSaleByExternalId({} as never, null, "QUOTE-x", "2026-01-01T11:00:00.000Z", "2026-01-01")).toBeNull();
    expect(detail).not.toHaveBeenCalled();
  });
});
