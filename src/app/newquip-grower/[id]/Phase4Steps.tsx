"use client";

import { Section } from "@/components/ui/Section";

// CUSTOMER QUOTATION · CUSTOMER ACCEPTANCE · PROJECT HANDOVER as status rows. A row is a plain status line until it has something to open for this person; only then is it a button. Nothing is
// styled as a tab that does nothing, and every locked row says what unlocks it. Presentation only: availability comes from facts the page already holds.
export interface Phase4Item { id: string; label: string; status: string; tone: "ok" | "open" | "wait"; unlock: string; available: boolean; current: boolean; onOpen: () => void }

export function Phase4Steps({ items }: { items: Phase4Item[] }) {
  return (
    <Section title="Quotation status" headingLevel={3} testId="phase4-substeps" bodyClassName="px-4 py-1">
      <ul aria-label="Customer and handover steps">
        {items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-slate-200 py-2 last:border-b-0" data-testid={`p4-${i.id}`} data-available={i.available ? "true" : "false"}>
            <div className="min-w-0 flex-[1_1_14rem]">
              {i.available
                ? <button type="button" aria-current={i.current ? "page" : undefined} onClick={i.onOpen} className="inline-flex min-h-11 items-center text-left text-sm font-semibold text-primary underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">{i.label}</button>
                : <p className="text-sm text-slate-900">{i.label}</p>}
              {!i.available && <p className="text-sm text-slate-700" data-testid={`p4-${i.id}-unlock`}>{i.unlock}</p>}
            </div>
            <p className={`rounded-md px-2 py-0.5 text-sm font-semibold ${i.tone === "ok" ? "bg-green-50 text-green-900" : i.tone === "open" ? "bg-amber-50 text-amber-900" : "bg-slate-100 text-slate-800"}`} data-testid={`p4-${i.id}-status`}>{i.status}</p>
          </li>
        ))}
      </ul>
    </Section>
  );
}
