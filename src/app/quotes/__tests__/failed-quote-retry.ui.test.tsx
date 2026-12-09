// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import QuotesPage from "../page";
import * as actions from "../actions";

vi.mock("@/hooks/useInstancePicker", () => ({ useInstancePicker: () => ({ selectableInstances: [], isLoading: false, error: null, instanceId: "i", setInstanceId: () => {}, isAutoSelected: true, reload: () => {} }) }));
vi.mock("@/app/InstancePicker", () => ({ InstancePicker: () => null }));
vi.mock("@/app/ModuleHeader", () => ({ ModuleHeader: () => null }));
vi.mock("../actions", () => ({
  listQuotesAction: vi.fn(), getQuoteAction: vi.fn(), saveQuoteAction: vi.fn(), submitQuoteAction: vi.fn(), deleteQuoteAction: vi.fn(), searchQuoteProductsAction: vi.fn(),
  getProductTierPricesAction: vi.fn(), searchQuoteCustomersAction: vi.fn(), resolveQuoteCustomerAction: vi.fn(), loadQuoteReferenceDataAction: vi.fn(async () => ({ ok: false })),
}));

afterEach(cleanup);

describe("a quote whose Cin7 outcome is unknown", () => {
  it("is not labelled submitted, and can be checked and retried without saving", async () => {
    vi.mocked(actions.listQuotesAction).mockResolvedValue({ ok: true, data: [{ id: "q1", customerName: "Test Customer", status: "failed", totalIncTax: 1, overallMarginPct: null, updatedAt: "2026-01-01" }] } as never);
    vi.mocked(actions.getQuoteAction).mockResolvedValue({ ok: true, data: { id: "q1", status: "failed", instanceId: "i", customerName: "Test Customer", lines: [] } } as never);
    vi.mocked(actions.submitQuoteAction).mockResolvedValue({ ok: true, data: { cin7SaleId: "s1", cin7QuoteNumber: "SO-1" } });
    render(<QuotesPage />);
    fireEvent.click(await screen.findByText("Test Customer"));
    const retry = await screen.findByRole("button", { name: "Check Cin7 & retry" });
    expect(screen.queryByText(/Submitted to Cin7 — read only/)).toBeNull();
    fireEvent.click(retry);
    await waitFor(() => expect(actions.submitQuoteAction).toHaveBeenCalledWith("q1", undefined));
    expect(actions.saveQuoteAction).not.toHaveBeenCalled();
    await screen.findByText(/Submitted to Cin7 as SO-1/);
  });
});
