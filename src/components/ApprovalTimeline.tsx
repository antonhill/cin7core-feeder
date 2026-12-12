"use client";

import { Status } from "@/components/ui/Status";
import type { BadgeTone } from "@/components/ui/Badge";
import { formatSast } from "@/lib/approvals/time";
import type { ApprovalEventRow } from "@/lib/approvals/types";
import { isDemoActorName } from "@/lib/demo-mode/config";

// The append-only approval history as a readable timeline. Every time is the exact SAST timestamp; nothing here can edit history.
export const APPROVAL_ACTION_LABEL: Record<string, string> = {
  SUBMITTED: "Submitted", RESUBMITTED: "Resubmitted", ASSIGNED: "Assigned", REASSIGNED: "Reassigned", VIEWED: "First viewed by the approver", APPROVED: "Approved", OVERRIDE_APPROVED: "Approved (administrator override)",
  RETURNED: "Returned for changes", REJECTED: "Rejected", WITHDRAWN: "Withdrawn", SUPERSEDED: "Superseded by a newer revision", REMINDER_SENT: "Reminder sent",
};
const TONE: Record<string, BadgeTone> = { APPROVED: "success", OVERRIDE_APPROVED: "warning", RETURNED: "warning", REJECTED: "danger", WITHDRAWN: "neutral", SUPERSEDED: "neutral" };

export function ApprovalTimeline({ events, empty = "No approval activity yet." }: { events: ApprovalEventRow[]; empty?: string }) {
  if (events.length === 0) return <p className="text-sm text-slate-700">{empty}</p>;
  return (
    <ol className="space-y-2 border-l border-slate-200 pl-4">
      {events.map((e) => (
        <li key={e.id} className="text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium tabular-nums text-slate-900">{formatSast(e.created_at)}</span>
            <Status tone={TONE[e.action] ?? "neutral"}>{APPROVAL_ACTION_LABEL[e.action] ?? e.action}</Status>
            {isDemoActorName(e.actor_name) && <Status tone="danger">DEMO / IMPERSONATED</Status>}
            <span className="text-xs text-slate-700">revision {e.revision}{e.stage ? ` · ${e.stage === "ESTIMATOR" ? "estimator stage" : "manager stage"}` : ""}{e.destination ? ` · returned to ${e.destination === "ESTIMATOR" ? "the estimator" : "the preparer"}` : ""} · {e.actor_name ?? e.actor_email}</span>
          </div>
          {e.reason && e.action !== "VIEWED" && <p className="mt-1 max-w-3xl border-l-2 border-slate-300 pl-3 text-slate-800"><span className="text-xs font-semibold text-slate-700">Reason: </span>{e.reason}</p>}
        </li>
      ))}
    </ol>
  );
}
