"use client";

import { Section } from "@/components/ui/Section";

// PHASE 4 · CUSTOMER & HANDOVER at a glance: four short statuses over the existing steps (issue and send, acceptance, project handover). It states only what the page already knows from the stored records and
// invents or activates nothing: Cin7 is reported as not sent, because that is what the application does today.
export interface OverviewTile { id: string; title: string; status: string; detail: string; tone: "ok" | "open" | "wait" }

export function acceptanceTile(f: { final: boolean; requires: boolean; accepted: boolean; status: string | null; evidenceNeeded?: boolean }): OverviewTile {
  const tile = (status: string, detail: string, tone: OverviewTile["tone"]): OverviewTile => ({ id: "acceptance", title: "Customer acceptance", status, detail, tone });
  if (!f.final) return tile("Not available yet", "Recorded against the issued quotation.", "wait");
  if (!f.requires) return tile("Not required", "Approved before acceptance was introduced.", "ok");
  if (f.accepted) return tile("Accepted", "Verified acceptance recorded.", "ok");
  if (f.evidenceNeeded) return tile("Evidence needed", "Attach the evidence of the acceptance first.", "open");
  if (f.status === "ACCEPTANCE_PENDING_VERIFICATION") return tile("Verification pending", "The customer accepted. A Rep or Manager must verify it.", "open");
  return tile("No response recorded yet", "Verify the customer's response when it arrives.", "open");
}

export function HandoverOverview({ tiles }: { tiles: OverviewTile[] }) {
  return (
    <Section title="Customer and handover status" className="mt-4" testId="handover-overview" bodyClassName="px-4 py-1">
      <ul>
        {tiles.map((t) => (
          <li key={t.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-b border-slate-200 py-2 last:border-b-0" data-testid={`overview-${t.id}`}>
            <div className="min-w-0 flex-[1_1_14rem]"><p className="text-sm text-slate-700">{t.title}</p><p className="text-sm text-slate-800">{t.detail}</p></div>
            <p className={`text-right text-sm font-bold ${t.tone === "open" ? "rounded-md bg-amber-50 px-2 py-0.5 text-amber-900" : "text-slate-900"}`}>{t.status}</p>
          </li>
        ))}
      </ul>
    </Section>
  );
}
