"use client";

import { pageContainerClass } from "@/app/PageContainer";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { ModuleHeader } from "@/app/ModuleHeader";
import { PROJECTS_MODULE } from "@/app/module-nav";
import { Alert } from "@/components/ui/Alert";
import { Status, statusText } from "@/components/ui/Status";
import { EmptyState } from "@/components/ui/EmptyState";
import { Panel } from "@/components/ui/Panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/Table";
import { formatBps, formatCents, type ProjectView } from "@/lib/projects/project-view";
import { P0ProjectPanel } from "./P0ProjectPanel";
import { listProjectsAction } from "./actions";

export default function ProjectsPage() {
  const [projects, setProjects] = useState<ProjectView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, startLoading] = useTransition();

  function load() {
    startLoading(async () => {
      const res = await listProjectsAction();
      if (!res.ok) return setError(res.error ?? "Unknown error");
      setError(null);
      setProjects(res.data ?? []);
    });
  }
  useEffect(load, []);
  return (
    <main className={pageContainerClass("data")}>
      <ModuleHeader variant="workspace" module={PROJECTS_MODULE}>
        Agreed contract values, billed by approved stage.
      </ModuleHeader>

      {error && (
        <div className="mt-6">
          <Alert tone="danger">{error}</Alert>
        </div>
      )}

      <P0ProjectPanel />

      <div className="mt-6 flex items-center justify-between">
        <p className="text-sm text-slate-600">{projects ? `${projects.length} project${projects.length === 1 ? "" : "s"}` : isLoading ? "Loading projects…" : ""}</p>
      </div>

      <div className="mt-3">
        {projects && projects.length === 0 && (
          <Panel>
            <EmptyState title="No projects yet" description="A project is created from an approved, customer-accepted quotation." />
          </Panel>
        )}
        {projects && projects.length > 0 && (
          <Table scrollLabel="Projects">
            <THead>
              <tr>
                <TH>Reference</TH>
                <TH>Customer</TH>
                <TH>Project</TH>
                <TH align="right">Contract (ex VAT)</TH>
                <TH align="right">Approved completion</TH>
                <TH align="right">Invoiced / committed</TH>
                <TH align="right">Currently claimable</TH>
                <TH align="right">Remaining to bill / commit</TH>
                <TH>Status</TH>
              </tr>
            </THead>
            <TBody>
              {projects.map((p) => (
                <TR key={p.project.id}>
                  <TD className="whitespace-nowrap">
                    <Link className="font-medium text-indigo-700 hover:underline" href={`/projects/${p.project.id}`}>
                      {p.project.project_reference}
                    </Link>
                  </TD>
                  <TD className="min-w-36">{p.project.customer_name}</TD>
                  <TD className="min-w-48">{p.project.name}</TD>
                  <TD align="right" className="tabular-nums whitespace-nowrap">{formatCents(p.commercial.revisedContractCents)}</TD>
                  <TD align="right" className="whitespace-nowrap tabular-nums">
                    <span className="flex items-center justify-end gap-2.5">
                      <span className="block h-1.5 w-20 overflow-hidden rounded-full bg-slate-200/80" aria-hidden>
                        <span className="block h-full rounded-full bg-indigo-500" style={{ width: `${Math.max(0, Math.min(100, p.commercial.approvedCompletionBps / 100))}%` }} />
                      </span>
                      <span className="w-14 text-right font-semibold text-indigo-700">{formatBps(p.commercial.approvedCompletionBps)}</span>
                    </span>
                  </TD>
                  <TD align="right" className="tabular-nums whitespace-nowrap">{formatCents(p.commercial.committedCents)}</TD>
                  <TD align="right" className="tabular-nums whitespace-nowrap font-semibold text-indigo-700">{formatCents(p.commercial.claimableCents)}</TD>
                  <TD align="right" className="tabular-nums whitespace-nowrap">{formatCents(p.commercial.remainingCents)}</TD>
                  <TD>
                    <Status tone={p.project.status === "ACTIVE" ? "success" : "neutral"}>{statusText(p.project.status)}</Status>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </div>
    </main>
  );
}
