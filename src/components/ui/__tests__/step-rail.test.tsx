// @vitest-environment jsdom
import { cleanup, fireEvent, render, renderHook, screen, act } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StepPanel, StepRail } from "../StepRail";
import { groupCounts, nextIncompleteStepId, parseStepParam, type RailGroup, type RailStep } from "../step-rail-model";
import { useShowAllSteps } from "../use-show-all-steps";

const steps: RailStep[] = [
  { id: "a", label: "Alpha", status: "complete" },
  { id: "b", label: "Bravo", status: "attention", note: "Fix the thing" },
  { id: "c", label: "Charlie", status: "incomplete" },
  { id: "d", label: "Delta", status: "unavailable" },
];
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("step-rail-model (pure)", () => {
  it("nextIncompleteStepId skips complete, unavailable and the current step, and wraps to earlier ones", () => {
    expect(nextIncompleteStepId(steps, "a")).toBe("b");
    expect(nextIncompleteStepId(steps, "b")).toBe("c");
    expect(nextIncompleteStepId(steps, "c")).toBe("b"); // nothing later: back to the first earlier one
    expect(nextIncompleteStepId(steps.map((s) => ({ ...s, status: "complete" as const })), "a")).toBeNull();
  });
  it("parseStepParam clamps: only whole numbers 1..N are accepted, everything else is 1", () => {
    expect(parseStepParam("3", 5)).toBe(3);
    for (const bad of [null, undefined, "", "0", "6", "-1", "2.5", "abc", "1e1"]) expect(parseStepParam(bad as string | null, 5)).toBe(1);
  });
});

describe("StepRail a11y and behaviour", () => {
  it("the compact summary names how many steps need attention (only when any), and a Review step shows its text without a check", () => {
    render(<StepRail id="t" ariaLabel="S" steps={steps} currentId="a" onSelect={vi.fn()} />);
    expect(screen.getByTestId("step-rail-toggle").textContent).toContain("Step 1 of 4 · Alpha · 1 complete · 1 need attention");
    cleanup();
    const ok: RailStep[] = [{ id: "a", label: "Alpha", status: "complete" }, { id: "r", label: "Rho", status: "review" }];
    render(<StepRail id="t" ariaLabel="S" steps={ok} currentId="a" onSelect={vi.fn()} />);
    expect(screen.getByTestId("step-rail-toggle").textContent).not.toContain("attention");
    expect(screen.getByTestId("step-status-r").textContent).toBe("Review needed");
    expect(document.querySelector('[data-step="r"]')!.textContent).not.toContain("✓");
  });
  const view = (current = "b", onSelect = vi.fn()) => render(<StepRail id="t" ariaLabel="Test steps" steps={steps} currentId={current} onSelect={onSelect} />);
  it("is an ordered list of buttons with aria-current=step on the current one only, and status shown as text", () => {
    view();
    const list = screen.getByRole("navigation", { name: "Test steps" }).querySelector("ol")!;
    expect(list.tagName).toBe("OL");
    expect(list.querySelectorAll("li > button").length).toBe(4);
    expect(list.querySelectorAll('[aria-current="step"]').length).toBe(1);
    expect(list.querySelector('[aria-current="step"]')!.textContent).toContain("Bravo");
    expect(screen.getByTestId("step-status-a").textContent).toBe("Complete");
    expect(screen.getByTestId("step-status-b").textContent).toBe("Needs attention");
    expect(screen.getByTestId("step-status-c").textContent).toBe("Not complete");
    expect(screen.getByTestId("step-status-d").textContent).toBe("Not available");
    expect(list.textContent).toContain("Fix the thing");
  });
  it("shows the number on every step (a complete step is a filled circle and its status text says Complete)", () => {
    view();
    const icons = Array.from(document.querySelectorAll("li > button > span[aria-hidden]")).map((e) => e.textContent);
    expect(icons).toEqual(["1", "2", "3", "4"]);
  });
  it("selecting a step calls onSelect with its id (no completion required)", () => {
    const onSelect = vi.fn();
    view("a", onSelect);
    fireEvent.click(screen.getByRole("button", { name: /Charlie/ }));
    expect(onSelect).toHaveBeenCalledWith("c");
  });
  it("mobile disclosure: summary 'Step n of N · name · k complete', aria-expanded toggles, and choosing a step collapses it", () => {
    view("b");
    const toggle = screen.getByTestId("step-rail-toggle");
    expect(toggle.textContent).toContain("Step 2 of 4 · Bravo · 1 complete");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById("t-list")!.className).toContain("max-[700px]:hidden"); // closed hides only below 701px
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById("t-list")!.className).not.toContain("max-[700px]:hidden");
    fireEvent.click(screen.getByRole("button", { name: /Charlie/ }));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });
  it("has no duplicate live region (aria-current plus the focus move announce the step) and targets are at least 44px tall by class", () => {
    view("c");
    expect(screen.queryByTestId("step-rail-live")).toBeNull();
    expect(document.querySelector('[role="status"]')).toBeNull();
    expect(document.querySelector("li > button")!.className).toContain("min-h-11");
  });
});

describe("optional steps", () => {
  it("an optional step that is not complete reads 'Optional'; a complete one still reads 'Complete'", () => {
    render(<StepRail id="o" ariaLabel="o" currentId="a" onSelect={() => {}} steps={[{ id: "a", label: "A", status: "incomplete", optional: true }, { id: "b", label: "B", status: "complete", optional: true }]} />);
    expect(screen.getByTestId("step-status-a").textContent).toBe("Optional");
    expect(screen.getByTestId("step-status-b").textContent).toBe("Complete");
  });
});

describe("StepPanel", () => {
  it("keeps non-current steps MOUNTED but hidden and inert; show-all reveals every step", () => {
    const { rerender } = render(<><StepPanel railId="t" stepId="a" number={1} title="Alpha" current showAll={false}><input aria-label="in-a" /></StepPanel><StepPanel railId="t" stepId="b" number={2} title="Bravo" current={false} showAll={false}><input aria-label="in-b" /></StepPanel></>);
    const b = document.querySelector('[data-step-panel="b"]')!;
    expect(screen.getByLabelText("in-b")).toBeTruthy(); // still mounted
    expect(b.hasAttribute("hidden")).toBe(true);
    expect(b.hasAttribute("inert")).toBe(true);
    expect(document.querySelector('[data-step-panel="a"]')!.hasAttribute("hidden")).toBe(false);
    rerender(<><StepPanel railId="t" stepId="a" number={1} title="Alpha" current showAll><input aria-label="in-a" /></StepPanel><StepPanel railId="t" stepId="b" number={2} title="Bravo" current={false} showAll><input aria-label="in-b" /></StepPanel></>);
    expect(b.hasAttribute("hidden")).toBe(false);
    expect(b.hasAttribute("inert")).toBe(false);
  });
  it("moves focus to the step heading when the step becomes current, and not on first render", () => {
    const panels = (cur: string) => <><StepPanel railId="t" stepId="a" number={1} title="Alpha" current={cur === "a"} showAll={false}>x</StepPanel><StepPanel railId="t" stepId="b" number={2} title="Bravo" current={cur === "b"} showAll={false}>y</StepPanel></>;
    const { rerender } = render(panels("a"));
    expect(document.activeElement).toBe(document.body);
    rerender(panels("b"));
    expect(document.activeElement).toBe(document.getElementById("t-b-heading"));
    expect(document.getElementById("t-b-heading")!.textContent).toBe("Step 2 · Bravo");
  });
});

describe("a hidden step stays display:none even with a grid class", () => {
  it("the panel carries the hidden attribute AND a grid class, and the Tailwind preflight hides [hidden] with !important", () => {
    render(<StepPanel railId="t" stepId="a" number={1} title="Alpha" current={false} showAll={false} className="col-span-full grid xl:grid-cols-2">x</StepPanel>);
    const el = document.querySelector('[data-step-panel="a"]')!;
    expect(el.hasAttribute("hidden")).toBe(true);
    expect(el.className).toContain("grid");
    const css = readFileSync(`${process.cwd()}/node_modules/tailwindcss/preflight.css`, "utf8");
    expect(css).toMatch(/\[hidden\]:where\(:not\(\[hidden='until-found'\]\)\)\s*\{\s*display:\s*none\s*!important/);
  });
  it("show-all never hides a step, so a `contents` layout is never applied to a hidden one", () => {
    render(<StepPanel railId="t" stepId="a" number={1} title="Alpha" current={false} showAll className="contents">x</StepPanel>);
    expect(document.querySelector('[data-step-panel="a"]')!.hasAttribute("hidden")).toBe(false);
  });
});

describe("useShowAllSteps (per-viewer convenience)", () => {
  const store = (initial: Record<string, string> = {}) => {
    const data = { ...initial };
    vi.stubGlobal("localStorage", { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => { data[k] = v; } });
    return data;
  };
  it("defaults to the guided view, remembers the choice and restores it", () => {
    const data = store();
    const first = renderHook(() => useShowAllSteps("k"));
    expect(first.result.current[0]).toBe(false);
    act(() => first.result.current[1](true));
    expect(first.result.current[0]).toBe(true);
    expect(data.k).toBe("1");
    first.unmount();
    expect(renderHook(() => useShowAllSteps("k")).result.current[0]).toBe(true);
  });
  it("still works, in the guided default, when storage throws on read and write", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } });
    const h = renderHook(() => useShowAllSteps("k"));
    expect(h.result.current[0]).toBe(false);
    act(() => h.result.current[1](true));
    expect(h.result.current[0]).toBe(true);
  });
});

describe("presentation/derivation modules import no server action or store", () => {
  const files = [
    "src/components/ui/StepRail.tsx", "src/components/ui/step-rail-model.ts", "src/components/ui/use-show-all-steps.ts", "src/newquip/quote/stage1-steps.ts", "src/newquip/quote/stage2-steps.ts", "src/newquip/quote/wizard-contract.ts", "src/app/newquip-grower/[id]/Stage1Review.tsx", "src/app/newquip-grower/[id]/RepConfigSections.tsx",
  ];
  it.each(files)("%s", (f) => {
    const src = readFileSync(`${process.cwd()}/${f}`, "utf8");
    const specs = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
    for (const s of specs) expect(s, `${f} imports ${s}`).not.toMatch(/actions|-store|supabase|server-only|\/lib\/newquip-quotes\/quote-store/);
    expect(src).not.toMatch(/^"use server"/m);
  });
  it("the directory listing is real (guards against a path typo making the loop vacuous)", () => { expect(readdirSync(`${process.cwd()}/src/components/ui`)).toContain("StepRail.tsx"); });
});

describe("StepRail card layout contract (equal heights, no clamping)", () => {
  it("rows stretch their cards: li is a flex box, the card fills it, status is pinned to the bottom, and no line-clamp is used", () => {
    render(<StepRail id="t" ariaLabel="Test steps" steps={steps} currentId="a" onSelect={vi.fn()} />);
    const ol = document.getElementById("t-list")!;
    expect(ol.className).not.toMatch(/items-(start|center|end)/); // default stretch keeps the row's cards equal height
    for (const li of ol.querySelectorAll("li")) expect(li.className).toContain("flex");
    for (const b of ol.querySelectorAll("li > button")) { expect(b.className).toContain("w-full"); expect(b.className).not.toMatch(/line-clamp|truncate|overflow-hidden/); }
    for (const st of ol.querySelectorAll('[data-testid^="step-status-"]')) expect(st.className).toContain("mt-auto");
  });
});

describe("model additions", () => {
  const gs: RailStep[] = [
    { id: "r1", label: "R1", status: "complete", group: "rep" }, { id: "r2", label: "R2", status: "incomplete", group: "rep" },
    { id: "e1", label: "E1", status: "attention", group: "est" }, { id: "e2", label: "E2", status: "incomplete", group: "est" },
  ];
  it("groupCounts counts only each group's own steps", () => {
    expect(groupCounts(gs, [{ id: "rep", label: "Rep" }, { id: "est", label: "Est" }])).toEqual([{ id: "rep", label: "Rep", done: 1, total: 2 }, { id: "est", label: "Est", done: 0, total: 2 }]);
  });
  it("nextIncompleteStepId can be restricted to steps the caller includes; with no predicate it is unchanged", () => {
    expect(nextIncompleteStepId(gs, "r1")).toBe("r2");
    expect(nextIncompleteStepId(gs, "r1", (s) => s.group === "est")).toBe("e1");
    expect(nextIncompleteStepId(gs, "r2", (s) => s.group === "rep")).toBeNull();
  });
});

describe("StepRail groups", () => {
  const gs: RailStep[] = [
    { id: "r1", label: "Prepare", status: "complete", group: "rep" }, { id: "r2", label: "Submit", status: "complete", group: "rep" },
    { id: "e1", label: "Check lines", status: "attention", group: "est" }, { id: "e2", label: "Sign off", status: "incomplete", group: "est" },
  ];
  const groups: RailGroup[] = [{ id: "rep", label: "Rep preparation", owner: "Rep", statusText: "Submitted - awaiting the Estimator", tone: "complete" }, { id: "est", label: "Estimator review", owner: "Estimator", tone: "neutral" }];
  const view = () => render(<StepRail id="g" ariaLabel="Stage 2 steps" steps={gs} currentId="e1" onSelect={vi.fn()} groups={groups} />);
  it("renders each group as a labelled group with its own owner, count and status chip", () => {
    view();
    const rep = screen.getByRole("group", { name: "Rep preparation" });
    expect(rep.querySelectorAll("ol > li").length).toBe(2);
    expect(screen.getByTestId("step-group-count-rep").textContent).toBe("2 of 2 complete");
    expect(screen.getByTestId("step-group-count-est").textContent).toBe("0 of 2 complete");
    expect(screen.getByTestId("step-group-owner-rep").textContent).toBe("Rep");
    expect(screen.getByTestId("step-group-status-rep").textContent).toContain("Submitted - awaiting the Estimator");
    expect(screen.queryByTestId("step-group-status-est")).toBeNull();
    expect(screen.getByRole("group", { name: "Estimator review" }).querySelector("ol")!.getAttribute("aria-labelledby")).toBe("g-est-label");
  });
  it("numbers steps across groups and keeps one aria-current", () => {
    view();
    expect(document.querySelectorAll('[aria-current="step"]').length).toBe(1);
    expect(document.querySelector('[aria-current="step"]')!.textContent).toContain("Check lines");
    expect(Array.from(document.querySelectorAll("li > button > span[aria-hidden]")).map((e) => e.textContent)).toEqual(["1", "2", "3", "4"]);
  });
  it("mobile summary shows per-group counts and the attention count", () => {
    view();
    expect(screen.getByTestId("step-rail-toggle").textContent).toContain("Step 3 of 4 · Check lines · Rep preparation 2 of 2 complete · Estimator review 0 of 2 complete · 1 need attention");
  });
  it("a step with counted:true counts as done in the totals and is skipped by next-incomplete, but keeps its own status label and draws no check", () => {
    const ss: RailStep[] = [{ id: "a", label: "A", status: "review", counted: true, group: "g" }, { id: "b", label: "B", status: "incomplete", group: "g" }];
    render(<StepRail id="t" ariaLabel="x" steps={ss} currentId="b" onSelect={vi.fn()} groups={[{ id: "g", label: "G" }]} />);
    expect(screen.getByTestId("step-group-count-g").textContent).toBe("1 of 2 complete");
    expect(screen.getByTestId("step-status-a").textContent).toBe("Review needed");
    expect(document.querySelector('[data-step="a"]')!.textContent).not.toContain("✓");
    expect(nextIncompleteStepId(ss, "b")).toBeNull();
  });
  it("a step's statusLabel overrides the visible status text only; the status value and other steps are unchanged", () => {
    const ss: RailStep[] = [{ id: "a", label: "A", status: "review", counted: true, statusLabel: "Reviewed" }, { id: "b", label: "B", status: "review" }];
    render(<StepRail id="t" ariaLabel="x" steps={ss} currentId="a" onSelect={vi.fn()} />);
    expect(screen.getByTestId("step-status-a").textContent).toBe("Reviewed");
    expect(screen.getByTestId("step-status-b").textContent).toBe("Review needed");
  });
  it("without groups nothing changes: no group regions, and the summary keeps its old form", () => {
    render(<StepRail id="t" ariaLabel="x" steps={steps} currentId="b" onSelect={vi.fn()} />);
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.getByTestId("step-rail-toggle").textContent).toContain("Step 2 of 4 · Bravo · 1 complete · 1 need attention"); // UX-006b: the attention count is part of the compact summary
  });
});

describe("StepRail responsive class contract (no clipping, hidden never wins above 701px)", () => {
  const gs: RailStep[] = [
    { id: "a", label: "A", status: "complete", group: "rep" }, { id: "b", label: "B", status: "incomplete", group: "rep" }, { id: "c", label: "C", status: "incomplete", group: "rep" },
    { id: "d", label: "D", status: "incomplete", group: "est" }, { id: "e", label: "E", status: "incomplete", group: "est" },
  ];
  const groups: RailGroup[] = [{ id: "rep", label: "Rep preparation" }, { id: "est", label: "Estimator review" }];
  it("the disclosure container and lists use only max-[700px]:hidden; no plain `hidden` and no `hidden`/`min-[701px]:flex` pairing", () => {
    render(<StepRail id="g" ariaLabel="x" steps={gs} currentId="a" onSelect={vi.fn()} groups={groups} />);
    const all = [document.getElementById("g-list")!, ...document.querySelectorAll("#g-list ol")];
    for (const el of all) for (const c of el.className.split(/\s+/)) expect(c).not.toBe("hidden");
    expect(document.getElementById("g-list")!.className).toContain("max-[700px]:hidden");
  });
  it("groups stack below 901px (grid layout starts at 901px) and their lists wrap instead of scrolling or clipping", () => {
    render(<StepRail id="g" ariaLabel="x" steps={gs} currentId="a" onSelect={vi.fn()} groups={groups} />);
    const box = document.getElementById("g-list")!.className;
    expect(box).toContain("min-[901px]:grid");
    expect(box).not.toMatch(/min-\[701px\]:(grid|flex-row)/);
    const ol = document.querySelector('[data-testid="step-group-rep"] ol')!.className;
    expect(ol).toContain("min-[701px]:grid");
    expect(ol).toContain("auto-fit");
    expect(ol).not.toContain("overflow-x-auto");
    for (const li of document.querySelectorAll('[data-testid="step-group-rep"] li')) expect(li.className).toContain("min-w-0");
  });
});

describe("plain rail never scrolls or clips", () => {
  it("is a wrapping grid of equal columns from 701px (auto-fit), with shrinkable cards and no overflow-x scrolling", () => {
    render(<StepRail id="t" ariaLabel="x" steps={steps} currentId="a" onSelect={vi.fn()} />);
    const ol = document.getElementById("t-list")!;
    expect(ol.className).toContain("min-[701px]:grid");
    expect(ol.className).toContain("auto-fit");
    expect(ol.className).not.toContain("overflow-x-auto");
    for (const li of ol.querySelectorAll("li")) expect(li.className).toContain("min-w-0");
  });
});

describe("grouped rail: each group is a clearly bordered panel (class contract)", () => {
  const gs: RailStep[] = [
    { id: "a", label: "A", status: "complete", group: "rep" }, { id: "b", label: "B", status: "incomplete", group: "rep" }, { id: "c", label: "C", status: "incomplete", group: "rep" },
    { id: "d", label: "D", status: "incomplete", group: "est" },
  ];
  const groups: RailGroup[] = [{ id: "rep", label: "Rep preparation" }, { id: "est", label: "Estimator review" }];
  it("both groups carry the same border, radius, background and padding, so the shared subgrid rows stay aligned", () => {
    render(<StepRail id="g" ariaLabel="x" steps={gs} currentId="a" onSelect={vi.fn()} groups={groups} />);
    const a = screen.getByTestId("step-group-rep").className, b = screen.getByTestId("step-group-est").className;
    expect(a).toBe(b);
    for (const c of ["rounded-xl", "border", "border-slate-300", "bg-slate-50/60", "p-3", "gap-3"]) expect(a.split(/\s+/)).toContain(c);
    expect(a).toContain("min-[901px]:grid-rows-subgrid");
    expect(screen.getByTestId("step-group-rep").getAttribute("role")).toBe("group");
  });
  it("cards inside stay white and bordered; groupCounts is unaffected by the panels; a plain rail has no panels", () => {
    render(<StepRail id="g" ariaLabel="x" steps={gs} currentId="d" onSelect={vi.fn()} groups={groups} />);
    expect(document.querySelector('[data-testid="step-group-rep"] li > button')!.className).toContain("bg-white");
    expect(groupCounts(gs, groups).map((c) => `${c.done}/${c.total}`)).toEqual(["1/3", "0/1"]);
    cleanup();
    render(<StepRail id="p" ariaLabel="x" steps={steps} currentId="a" onSelect={vi.fn()} />);
    expect(document.querySelector("[role=group]")).toBeNull();
    expect(document.getElementById("p-list")!.className).not.toContain("bg-slate-50");
  });
});

// UX-006i1 (additive): locked steps from the wizard contract.
describe("locked steps (wizard contract)", () => {
  const locked: RailStep[] = [
    { id: "a", label: "Alpha", status: "complete" },
    { id: "b", label: "Bravo", status: "incomplete", locked: true, blockedBy: ["Rep: finish Alpha first."] },
    { id: "c", label: "Charlie", status: "incomplete" },
  ];
  it("a locked step is not selectable, stays focusable (aria-disabled), shows its reason as visible text and via aria-describedby, and keeps a 44px target", () => {
    const onSelect = vi.fn();
    render(<StepRail id="t" ariaLabel="Test steps" steps={locked} currentId="a" onSelect={onSelect} />);
    const b = document.querySelector('[data-step="b"]') as HTMLButtonElement;
    expect(b.getAttribute("aria-disabled")).toBe("true");
    expect(b.disabled).toBe(false); // focusable so a screen-reader user reaches the reason
    expect(b.className).toContain("min-h-11");
    fireEvent.click(b);
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByTestId("step-blocked-b").textContent).toBe("Rep: finish Alpha first.");
    expect(document.getElementById(b.getAttribute("aria-describedby")!)?.textContent).toBe("Rep: finish Alpha first.");
    expect(screen.getByTestId("step-status-b").textContent).toBe("Locked");
    fireEvent.click(document.querySelector('[data-step="c"]') as HTMLButtonElement);
    expect(onSelect).toHaveBeenCalledWith("c");
  });
  it("existing fields are unchanged for steps that are not locked, and nextIncompleteStepId skips locked steps", () => {
    render(<StepRail id="t" ariaLabel="Test steps" steps={locked} currentId="a" onSelect={vi.fn()} />);
    expect(screen.getByTestId("step-status-c").textContent).toBe("Not complete");
    expect(document.querySelector('[data-step="c"]')!.getAttribute("aria-disabled")).toBeNull();
    expect(nextIncompleteStepId(locked, "a")).toBe("c");
  });
  it("a locked StepPanel keeps its content mounted but hidden; show-all shows only the heading and the reason", () => {
    const { rerender } = render(<StepPanel railId="t" stepId="b" number={2} title="Bravo" current={false} showAll={false} locked={["Rep: finish Alpha first."]}><input aria-label="inner" /></StepPanel>);
    const sec = document.querySelector('[data-step-panel="b"]') as HTMLElement;
    expect(sec.hasAttribute("hidden")).toBe(true);
    expect(screen.getByLabelText("inner", { selector: "input" })).toBeTruthy(); // mounted
    rerender(<StepPanel railId="t" stepId="b" number={2} title="Bravo" current={false} showAll locked={["Rep: finish Alpha first."]}><input aria-label="inner" /></StepPanel>);
    expect(sec.hasAttribute("hidden")).toBe(false);
    expect(screen.getByTestId("panel-blocked-b").textContent).toContain("Rep: finish Alpha first.");
    expect(screen.getByLabelText("inner").closest("[hidden]")).not.toBeNull();
    expect(screen.getByLabelText("inner").closest("[inert]")).not.toBeNull();
  });
});

describe("StepRail nested variant (the in-card stepper)", () => {
  it("shows the card title and 'Step n of N', 44px circle buttons with the current step marked, a check once complete, and the same data-step / aria-current / locked contract", () => {
    const onSelect = vi.fn();
    render(<StepRail variant="nested" title="Configure & Submit" id="n" ariaLabel="Steps" steps={[...steps.slice(0, 3), { id: "d", label: "Delta", status: "unavailable", locked: true, blockedBy: ["Rep: finish Charlie."] }]} currentId="c" onSelect={onSelect} />);
    expect(screen.getByRole("heading", { name: "Configure & Submit" })).toBeTruthy();
    expect(screen.getByTestId("step-rail-position").textContent).toBe("Step 3 of 4");
    expect(screen.queryByTestId("step-rail-toggle")).toBeNull();
    const cur = document.querySelector('[data-step="c"]') as HTMLElement;
    expect(cur.getAttribute("aria-current")).toBe("step");
    expect(cur.className).toContain("size-11");
    expect(document.querySelector('[data-step="a"] svg')).not.toBeNull(); // complete = check icon
    fireEvent.click(document.querySelector('[data-step="b"]')!);
    expect(onSelect).toHaveBeenCalledWith("b");
    const locked = document.querySelector('[data-step="d"]') as HTMLElement;
    expect(locked.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(locked);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("step-blocked-d").textContent).toBe("Rep: finish Charlie.");
    expect(screen.getByTestId("step-status-a").textContent).toBe("Complete");
  });
});
