"use client";

import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { Status } from "@/components/ui/Status";
import type { BadgeTone } from "@/components/ui/Badge";
import { handoverHeadline, type HandoverBlocker, type HandoverView } from "@/newquip/quote/handover-status";

// THE LEAD of Customer & Handover: can the final quotation be generated or sent, and if not, each real blocker once with its owner and where it is resolved. Presentation only: the blockers
// and the demonstration rule come from the server's existing readiness view; the approve action is the existing Manager action (the server re-checks it).
const OWNER_TONE: Record<string, BadgeTone> = { Manager: "info", Estimator: "neutral", Rep: "neutral" };

export function HandoverStatusCard({ handover, plainBlockers, hasDocument, emailSent, accepted, expired, canSend, viewer, busy, onGoPhase, onApprove, onRefreshAddress }: {
  handover: HandoverView | undefined;
  /** The existing blocker strings, shown only when no structured item exists (an older server answer). */
  plainBlockers: readonly string[];
  hasDocument: boolean; emailSent: boolean; accepted?: boolean; expired?: boolean; canSend: boolean;
  viewer: { rep: boolean; estimator: boolean; manager: boolean };
  busy: boolean;
  onGoPhase?: (phase: 1 | 2 | 3) => void;
  /** Manager only: approve exactly the provisional values the server listed (the existing action). */
  onApprove?: () => void;
  onRefreshAddress?: () => void;
}) {
  const done = emailSent || !!accepted; // once sent or accepted, the readiness items only matter for a re-issue: they stay in Supporting details
  const blockers: HandoverBlocker[] = done ? [] : handover && handover.blockers.length > 0 ? handover.blockers : plainBlockers.map((t) => ({ id: t, severity: "blocker" as const, text: t, owner: "Manager" as const, next: "Resolve this before continuing.", where: null }));
  const warnings = handover?.warnings ?? [];
  const head = handoverHeadline({ hasDocument, emailSent, accepted, expired, blockers, viewer, canSend });
  const canApprove = !!onApprove && (handover?.approvable.length ?? 0) > 0 && blockers.some((b) => b.where?.kind === "approve");
  return (
    <section aria-label="Can the final quotation be generated or sent" data-testid="handover-status" className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xl font-bold text-slate-900" data-testid="handover-status-headline">{head.text}</h3>
        <Status tone={head.tone === "success" ? "success" : head.tone === "warning" ? "warning" : "neutral"}>{blockers.length > 0 ? "Blocked" : head.tone === "success" ? "OK" : "Check"}</Status>
      </div>
      <p className="mt-1 text-sm text-slate-800" role="status" data-testid="handover-status-next">{head.next}</p>
      {blockers.length > 0 && (
        <ul className="mt-3 divide-y divide-slate-200 rounded-lg border border-slate-200" data-testid="generate-blockers">
          {blockers.map((b) => (
            <li key={b.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 p-3 text-sm" data-testid={`blocker-${b.id.split(":")[0]}`}>
              <div className="min-w-0 flex-[1_1_20rem]">
                <p className="font-semibold text-slate-900">{b.text}</p>
                <p className="mt-0.5 text-slate-800">{b.next}</p>
                {b.detail && <p className="mt-0.5 text-xs text-slate-700">{b.detail}</p>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span data-testid="blocker-owner"><Status tone={OWNER_TONE[b.owner]}>Owner: {b.owner}</Status></span>
                {b.where?.kind === "company" && viewer.manager && <Link href="/newquip-grower/company-profile" className="inline-flex min-h-11 items-center rounded-lg border-[1.5px] border-slate-700 bg-white px-4 text-sm font-semibold text-slate-900" data-testid="blocker-link-company">Open Company details</Link>}
                {b.where?.kind === "phase" && onGoPhase && (viewer.estimator || viewer.manager || b.where.phase === 1) && <Button type="button" variant="secondary" className="min-h-11" onClick={() => onGoPhase(b.where!.kind === "phase" ? b.where!.phase : 1)}>{b.where.label}</Button>}
                {/no billing address/i.test(b.text) && onRefreshAddress && <Button type="button" variant="secondary" className="min-h-11" data-testid="refresh-billing-address" disabled={busy} onClick={onRefreshAddress}>Check Cin7 for the billing address</Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {canApprove && <div className="mt-3"><Button type="button" className="min-h-11" disabled={busy} onClick={onApprove} data-testid="handover-approve-provisional">Approve {handover!.approvable.length} provisional {handover!.approvable.length === 1 ? "item" : "items"}</Button></div>}
      {warnings.length > 0 && (
        <ul className="mt-3 list-disc pl-5 text-sm text-slate-800" data-testid="handover-warnings">
          {warnings.map((w) => <li key={w.id}><strong>Warning:</strong> {w.text}. {w.next}</li>)}
        </ul>
      )}
    </section>
  );
}
