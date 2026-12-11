// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

afterEach(() => cleanup());
import { handoverHeadline, readinessToBlockers } from "@/newquip/quote/handover-status";
import { HandoverStatusCard } from "../[id]/HandoverStatusCard";

const rows = (o: Partial<Record<"freight" | "fx" | "services" | "door" | "company", string>>) => (["freight", "fx", "services", "door", "company"] as const).map((key) => ({ key, status: (o[key] ?? "approved") as never, values: ["v"] }));

describe("readiness becomes actionable blockers (existing rules, one line each)", () => {
  it("a test company profile reads in plain words with the Manager as owner and the Company details page", () => {
    const { blockers } = readinessToBlockers({ rows: rows({ company: "test" }), demonstration: false, internalViewer: true });
    expect(blockers).toHaveLength(1);
    expect(blockers[0]).toMatchObject({ text: "The company details are still set to test values", owner: "Manager", where: { kind: "company" } });
    expect(blockers[0].next).toMatch(/Manager replaces them with the real company details/);
  });
  it("provisional delivery/installation/commissioning says what needs confirming and who can confirm it", () => {
    const [b] = readinessToBlockers({ rows: rows({ services: "provisional" }), demonstration: false, internalViewer: true }).blockers;
    expect(b.text).toMatch(/Delivery, installation or commissioning charges are provisional and need confirmation/);
    expect(b).toMatchObject({ owner: "Manager", where: { kind: "approve" } });
  });
  it("Approved and Not applicable rows never appear", () => {
    expect(readinessToBlockers({ rows: rows({ fx: "not_applicable" }), demonstration: false, internalViewer: true })).toEqual({ blockers: [], warnings: [] });
  });
  it("a provisional value on a demonstration quotation is a warning, not a blocker; Test and Missing still block", () => {
    const r = readinessToBlockers({ rows: rows({ services: "provisional", company: "missing" }), demonstration: true, internalViewer: true });
    expect(r.warnings.map((w) => w.id)).toEqual(["services"]);
    expect(r.blockers.map((w) => w.id)).toEqual(["company"]);
  });
  it("a Rep sees no freight, exchange-rate or door-allowance wording: one neutral line instead", () => {
    const { blockers } = readinessToBlockers({ rows: rows({ freight: "provisional", fx: "missing", door: "test" }), demonstration: false, internalViewer: false });
    expect(blockers).toHaveLength(1);
    expect(blockers[0].id).toBe("pricing-inputs");
    expect(JSON.stringify(blockers)).not.toMatch(/freight|exchange|door/i);
  });
});

describe("the headline leads with whether it can be generated or sent, per role", () => {
  const blocked = readinessToBlockers({ rows: rows({ company: "test" }), demonstration: false, internalViewer: true }).blockers;
  it("blocked: names who acts next; the Rep cannot resolve it and is told so", () => {
    const h = handoverHeadline({ hasDocument: false, emailSent: false, blockers: blocked, viewer: { rep: true, estimator: false, manager: false }, canSend: false });
    expect(h.text).toBe("The final quotation can't be generated yet: 1 item to resolve");
    expect(h.next).toMatch(/Waiting for the Manager/);
    expect(h.next).toMatch(/cannot send until it is/);
  });
  it("blocked: a Manager is told they can resolve it", () => {
    expect(handoverHeadline({ hasDocument: false, emailSent: false, blockers: blocked, viewer: { rep: false, estimator: false, manager: true }, canSend: false }).next).toMatch(/You can resolve all of these/);
  });
  it("clear: the Rep can send; others are told the Rep acts next", () => {
    expect(handoverHeadline({ hasDocument: true, emailSent: false, blockers: [], viewer: { rep: true, estimator: false, manager: false }, canSend: true }).next).toBe("You can send it to the customer now.");
    expect(handoverHeadline({ hasDocument: true, emailSent: false, blockers: [], viewer: { rep: false, estimator: true, manager: false }, canSend: false }).next).toBe("The Rep sends it to the customer.");
  });
});

describe("HandoverStatusCard", () => {
  const handover = { blockers: readinessToBlockers({ rows: rows({ company: "test", services: "provisional" }), demonstration: false, internalViewer: true }).blockers, warnings: [], approvable: [{ key: "services" as const, values: ["v"] }] };
  const props = { handover, plainBlockers: [], hasDocument: false, emailSent: false, canSend: false, busy: false };
  it("shows each blocker once with its owner; the Manager gets the approve and Company details actions", () => {
    const onApprove = vi.fn();
    render(<HandoverStatusCard {...props} viewer={{ rep: false, estimator: false, manager: true }} onApprove={onApprove} />);
    expect(screen.getByTestId("handover-status-headline").textContent).toMatch(/can't be generated yet: 2 items/);
    expect(screen.getAllByTestId("blocker-owner")).toHaveLength(2);
    expect(screen.getByText("The company details are still set to test values")).toBeTruthy();
    expect(screen.getByTestId("blocker-link-company")).toBeTruthy();
    fireEvent.click(screen.getByTestId("handover-approve-provisional"));
    expect(onApprove).toHaveBeenCalledTimes(1);
  });
  it("the Rep sees the same status and no approval or Company details action", () => {
    render(<HandoverStatusCard {...props} viewer={{ rep: true, estimator: false, manager: false }} />);
    expect(screen.getByTestId("handover-status-headline").textContent).toMatch(/2 items/);
    expect(screen.queryByTestId("handover-approve-provisional")).toBeNull();
    expect(screen.queryByTestId("blocker-link-company")).toBeNull();
  });
  it("with nothing blocking it says it can be generated", () => {
    render(<HandoverStatusCard {...props} handover={{ blockers: [], warnings: [], approvable: [] }} viewer={{ rep: true, estimator: false, manager: false }} />);
    expect(screen.getByTestId("handover-status-headline").textContent).toBe("The final quotation can be generated");
    expect(screen.queryByTestId("generate-blockers")).toBeNull();
  });
});
