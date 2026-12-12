"use client";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Section, NQ_TABLE } from "@/components/ui/Section";
import { Status } from "@/components/ui/Status";
import { APPROVAL_ACTION_LABEL } from "@/components/ApprovalTimeline";
import { formatSast } from "@/lib/approvals/time";
import { STATUS_LABEL, type ApprovalEventRow, type ApprovalRequestRow } from "@/lib/approvals/types";
import { getDocumentApprovalAction } from "@/app/approvals/actions";

// A single collapsed disclosure for technical audit information (hashes, document ids, rule-set versions, price provenance, testing tools). The content stays in the page (collapsed); it is not
// removed, and it is shown to exactly the viewers who could see it before.
export function AuditDetails({ children, testId = "audit-details", className = "mt-2 text-xs text-slate-600", label }: { children: ReactNode; testId?: string; className?: string; /** Distinguishes one row's disclosure from the next for assistive technology; must keep the words "Audit details" at the start. */ label?: string }) {
  return (
    <details className={className} data-testid={testId}>
      <summary aria-label={label} className="inline-flex min-h-11 cursor-pointer items-center font-medium text-slate-700">Audit details</summary>
      <div className="mt-1 space-y-2">{children}</div>
    </details>
  );
}

type History = { available: boolean; latest: ApprovalRequestRow | null; history: ApprovalEventRow[] };

// ONE section for the quotation's audit trail: the approval history as a compact table (loaded when opened, like the other approval history disclosures) and, below it, the existing collapsed "Audit details".
// `children` is exactly what used to go inside <AuditDetails testId="audit-details">. Self-contained card (min-w-0) so the page can place it in a grid.
export function AuditAndApprovalHistory({ docId, children, docType = "QUOTE", className = "" }: { docId: string; children: ReactNode; docType?: "QUOTE"; className?: string }) {
  const [state, setState] = useState<History | "loading" | string | null>(null);
  const load = () => {
    setState("loading");
    getDocumentApprovalAction(docType, docId).then((r) => setState(r.ok && r.data ? r.data : (r.error ?? "Could not load the approval history."))).catch(() => setState("Could not load the approval history. Close and reopen this section to try again."));
  };
  const h = state && typeof state === "object" ? state : null;
  return (
    <Section title="Audit and approval history" testId="audit-approval-history" className={className}>
      <details className="text-sm" data-testid="approval-history" onToggle={(e) => { if ((e.target as HTMLDetailsElement).open && (state === null || (typeof state === "string" && state !== "loading"))) load(); }}>
        <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium text-primary">Show the approval history</summary>
        <div className="mt-1">
          {state === "loading" && <p role="status" className="text-slate-700">Loading the approval history…</p>}
          {typeof state === "string" && state !== "loading" && <p role="alert" className="text-red-700">{state}</p>}
          {h && !h.available && <p className="text-slate-700">Approval history is not available yet (database migration pending).</p>}
          {h && h.available && (
            <>
              {h.latest ? (
                <p className="mb-2 flex flex-wrap items-center gap-2">
                  <Status tone={h.latest.status === "APPROVED" ? "success" : h.latest.status === "PENDING" || h.latest.status === "RETURNED" ? "warning" : h.latest.status === "REJECTED" ? "danger" : "neutral"}>{STATUS_LABEL[h.latest.status]}</Status>
                  <span>revision {h.latest.revision}, submitted {formatSast(h.latest.submitted_at)} by {h.latest.prepared_by_email}</span>
                  {h.latest.status === "PENDING" && <span>· with {h.latest.assigned_to_email ?? "any manager"}</span>}
                  <Link className="underline" href={`/approvals/${h.latest.id}`}>Open in Approvals</Link>
                </p>
              ) : <p className="mb-2 text-slate-700">Not submitted for approval yet.</p>}
              {h.history.length === 0 ? <p className="text-slate-700">No approval activity yet.</p> : (
                <div className={NQ_TABLE.wrap} role="region" aria-label="Approval history" tabIndex={0}>
                  <table className={NQ_TABLE.table} data-testid="approval-history-table">
                    <thead><tr className={NQ_TABLE.head}><th scope="col" className={NQ_TABLE.th}>Date &amp; time</th><th scope="col" className={NQ_TABLE.th}>Action</th><th scope="col" className={NQ_TABLE.th}>By</th><th scope="col" className={NQ_TABLE.th}>Notes</th></tr></thead>
                    <tbody>
                      {h.history.map((e) => (
                        <tr key={e.id} className={NQ_TABLE.row}>
                          <td className={`${NQ_TABLE.td} whitespace-nowrap tabular-nums`}>{formatSast(e.created_at)}</td>
                          <td className={NQ_TABLE.td}>{APPROVAL_ACTION_LABEL[e.action] ?? e.action}</td>
                          <td className={NQ_TABLE.td}>{e.actor_name ?? e.actor_email}</td>
                          <td className={`${NQ_TABLE.td} text-slate-800`}>{[`Revision ${e.revision}`, e.stage ? (e.stage === "ESTIMATOR" ? "estimator stage" : "manager stage") : null, e.destination ? `returned to ${e.destination === "ESTIMATOR" ? "the estimator" : "the preparer"}` : null].filter(Boolean).join(" · ")}{e.reason && e.action !== "VIEWED" ? ` · ${e.reason}` : ""}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </details>
      <AuditDetails testId="audit-details" className="mt-2 text-xs text-slate-600">{children}</AuditDetails>
    </Section>
  );
}
