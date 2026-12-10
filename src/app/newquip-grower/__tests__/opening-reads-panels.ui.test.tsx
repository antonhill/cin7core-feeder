// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../customer-actions", () => ({ getQuoteCustomerAction: vi.fn(), searchQuoteCustomersForQuoteAction: vi.fn(), selectQuoteCustomerAction: vi.fn(), chooseQuoteContactAction: vi.fn(), previewCustomerRefreshAction: vi.fn(), refreshQuoteCustomerAction: vi.fn(), clearQuoteCustomerAction: vi.fn(), setQuoteContactAction: vi.fn(), addQuoteContactAction: vi.fn() }));
vi.mock("../budget-actions", () => ({ getBudgetStatusAction: vi.fn(), completeBudgetPricingAction: vi.fn(), sendBudgetQuotationAction: vi.fn() }));
import * as ca from "../customer-actions";
import * as ba from "../budget-actions";
import { ConfirmationPanel } from "../[id]/ConfirmationPanel";
import { BudgetQuotationPanel } from "../[id]/BudgetQuotationPanel";

afterEach(cleanup);
const customerView = { available: true, snapshot: null, snapshotId: null, seq: null, issues: [], currency: null, selectedContactIndex: null, confirmationContact: null, addressRefreshable: false, lockedReason: null, changeReturnsToRep: false, confirmationRecorded: false, contactChangeWithdrawsConfirmation: false, history: [] } as never;
const budget = { canSend: false, blockedReason: "Not available.", testMode: true, draftHash: "h", draftRef: "R", complete: true, unpricedCount: 0, unpricedItems: [], provisionalCount: 0, testRecipient: null } as never;

describe("panels use the opening bundle's read instead of calling the server (once), and read for themselves when it is not offered", () => {
  it("ConfirmationPanel: a seeded customer read means no getQuoteCustomerAction call", async () => {
    const take = vi.fn(() => ({ ok: true, data: customerView }));
    render(createElement(ConfirmationPanel, { quoteId: "q1", takeOpening: take as never, amountLabel: "R 1", canAct: false, ready: true, loading: false, refreshKey: "a", recorded: false, onConfirm: () => undefined }));
    await waitFor(() => expect(take).toHaveBeenCalledWith("customer", "ConfirmationPanel"));
    expect(ca.getQuoteCustomerAction).not.toHaveBeenCalled();
  });
  it("ConfirmationPanel: no seed offered -> it reads for itself; a later refreshKey change also reads (the seed is for the first read only)", async () => {
    vi.mocked(ca.getQuoteCustomerAction).mockResolvedValue({ ok: true, data: customerView });
    const take = vi.fn(() => null);
    const props = { quoteId: "q1", takeOpening: take as never, amountLabel: "R 1", canAct: false, ready: true, loading: false, recorded: false, onConfirm: () => undefined };
    const { rerender } = render(createElement(ConfirmationPanel, { ...props, refreshKey: "a" }));
    await waitFor(() => expect(ca.getQuoteCustomerAction).toHaveBeenCalledTimes(1));
    rerender(createElement(ConfirmationPanel, { ...props, refreshKey: "b" }));
    await waitFor(() => expect(ca.getQuoteCustomerAction).toHaveBeenCalledTimes(2));
    expect(take).toHaveBeenCalledTimes(1);
  });
  it("BudgetQuotationPanel: a seeded status means no getBudgetStatusAction call on mount; a changed refreshKey reads fresh", async () => {
    vi.mocked(ba.getBudgetStatusAction).mockResolvedValue({ ok: true, data: budget });
    const take = vi.fn(() => ({ ok: true, data: budget }));
    const props = { quoteId: "q1", takeOpening: take as never, canAct: false, dirty: false };
    const { rerender } = render(createElement(BudgetQuotationPanel, { ...props, refreshKey: "a" }));
    await waitFor(() => expect(take).toHaveBeenCalledWith("budget", "BudgetQuotationPanel"));
    expect(ba.getBudgetStatusAction).not.toHaveBeenCalled();
    rerender(createElement(BudgetQuotationPanel, { ...props, refreshKey: "b" }));
    await waitFor(() => expect(ba.getBudgetStatusAction).toHaveBeenCalledTimes(1));
  });
});
