"use client";

import { pageContainerClass } from "@/app/PageContainer";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { ModuleHeader } from "@/app/ModuleHeader";
import { SOLUTION_BUILDER_MODULE } from "@/app/module-nav";
import { Alert } from "@/components/ui/Alert";
import { Status } from "@/components/ui/Status";
import type { BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Panel, PanelTitle } from "@/components/ui/Panel";
import { stageLabelOf, waitingOn, type QuoteState } from "@/newquip/quote/workflow";
import { createGrowerQuoteAction, getGrowerViewerAction, listGrowerQuotesAction, pocDemonstrationAvailableAction } from "./actions";
import { QuoteListSkeleton } from "./QuoteSkeleton";
import { announceNavigation } from "@/app/navigation-events";
import { OP } from "@/components/ui/operation-labels";
import { PendingNotice } from "@/components/ui/action-feedback";
import { LongRunningStatus } from "@/components/ui/LongRunningStatus";
import { fmtCents } from "./fields";

// NewQuip Grower POC — quotes list. READ-ONLY with respect to Cin7 and Xero: quotes live in the Toolbox database only.

const STATE_TONE: Record<QuoteState, BadgeTone> = { REP_DRAFT: "neutral", ESTIMATOR_REVIEW: "info", MANAGER_APPROVED_FINAL: "success" };
// Each cell stacks into a labelled block under 640px; the label comes from data-label.
const cell = "px-3 py-2 text-slate-800 max-sm:block max-sm:px-0 max-sm:py-1 max-sm:before:block max-sm:before:text-xs max-sm:before:font-semibold max-sm:before:text-slate-600 max-sm:before:content-[attr(data-label)]";
type Row = NonNullable<Awaited<ReturnType<typeof listGrowerQuotesAction>>["data"]>[number];

export default function NewquipGrowerPage() {
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isWorking, start] = useTransition();
  const creating = useRef(false); // a ref, not state: a same-tick double click must not create two quotations

  useEffect(() => {
    listGrowerQuotesAction().then((r) => (r.ok ? (setRows(r.data ?? []), setError(null)) : setError(r.error ?? "The quotations could not be loaded."))).catch(() => setError("The quotations could not be loaded. Reload the page to try again."));
  }, []);

  const [canSeeSettings, setCanSeeSettings] = useState(false); // Manager or Estimator only (the page and its actions re-check on the server)
  useEffect(() => { getGrowerViewerAction().then((r) => setCanSeeSettings(r.ok && !!r.data && (r.data.roles.includes("manager") || r.data.roles.includes("estimator")))).catch(() => setCanSeeSettings(false)); }, []);
  const [demoAvailable, setDemoAvailable] = useState(false);
  useEffect(() => { pocDemonstrationAvailableAction().then((r) => setDemoAvailable(r.ok && r.data === true)).catch(() => setDemoAvailable(false)); }, []);

  function create(demonstration = false) {
    if (creating.current) return;
    creating.current = true;
    setError(null);
    start(async () => {
      let r: Awaited<ReturnType<typeof createGrowerQuoteAction>>;
      try { r = await createGrowerQuoteAction(undefined, demonstration ? { demonstration: true } : undefined); } catch { creating.current = false; return setError("The quotation was not created: the request did not complete. It is safe to try again, but check the list below first."); }
      if (!r.ok || !r.data) { creating.current = false; return setError(r.error ?? "The quotation was not created. Nothing was changed; you can try again."); }
      announceNavigation();
      router.push(`/newquip-grower/${r.data.id}`);
    });
  }

  return (
    <main className={pageContainerClass("data")}>
      <ModuleHeader variant="workspace" module={SOLUTION_BUILDER_MODULE}>NewQuip Agri Supplies — Grower House quotes</ModuleHeader>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-3xl text-sm text-slate-600">
          Configure, cost, approve, send and hand over. Nothing here posts to Cin7 or Xero.
        </p>
        <div className="flex flex-wrap gap-2">
          <Link href="/newquip-grower/project-templates" className="inline-flex min-h-11 items-center rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50">Project templates</Link>
          <Link href="/newquip-grower/company-profile" className="inline-flex min-h-11 items-center rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50">Company details</Link>
          {canSeeSettings && <Link href="/newquip-grower/commercial-settings" className="inline-flex min-h-11 items-center rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50">Commercial settings</Link>}
          <Link href="/newquip-grower/template" className="inline-flex min-h-11 items-center rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50">Template detail</Link>
          <Button className="min-h-11" onClick={() => create()} loading={isWorking}>{isWorking ? OP.createQuotation : "New Grower quote"}</Button>
          {demoAvailable && <Button className="min-h-11" variant="secondary" onClick={() => create(true)} disabled={isWorking} title="Internal presentation only: pre-filled illustrative Estimator inputs, not for real quotations">Start demonstration quotation</Button>}
        </div>
      </div>
      {isWorking && <PendingNotice label={OP.createQuotation} className="mt-4" />}
      <LongRunningStatus label={isWorking ? OP.createQuotation : null} />
      {error && <div className="mt-6"><Alert tone="danger">{error}</Alert></div>}
      <Panel className="mt-6">
        <PanelTitle>Quotes</PanelTitle>
        {rows === null ? (
          <QuoteListSkeleton what="Loading quotations…" />
        ) : rows.length === 0 ? (
          <p className="mt-4 text-sm text-slate-600">No quotes yet. Start a Grower quote to walk the whole flow.</p>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200 bg-white max-sm:overflow-visible max-sm:border-0">
            <table className="w-full table-fixed border-collapse text-left text-sm max-sm:block sm:min-w-[64rem]" aria-label="Quotes">
              <colgroup className="max-sm:hidden"><col style={{ width: "9rem" }} /><col /><col style={{ width: "10rem" }} /><col style={{ width: "10rem" }} /><col style={{ width: "13rem" }} /><col style={{ width: "10rem" }} /><col style={{ width: "7rem" }} /></colgroup>
              <thead className="bg-slate-100 text-xs font-semibold text-slate-800 max-sm:sr-only">
                <tr><th scope="col" className="px-3 py-2">Quote</th><th scope="col" className="px-3 py-2">Customer</th><th scope="col" className="px-3 py-2">Site</th><th scope="col" className="px-3 py-2">Stage</th><th scope="col" className="px-3 py-2">Waiting on / next</th><th scope="col" className="border-l border-slate-200 px-3 py-2 text-right">Contract (ex VAT)</th><th scope="col" className="px-3 py-2">Project</th></tr>
              </thead>
              <tbody className="max-sm:block">
                {rows.map((q) => (
                  <tr key={q.id} className="border-b border-slate-200 align-top hover:bg-slate-50 max-sm:mb-3 max-sm:block max-sm:rounded-md max-sm:border max-sm:bg-white max-sm:px-3 max-sm:py-2">
                    <td data-label="Quote" className={`${cell} whitespace-nowrap`}><Link className="inline-flex min-h-11 items-center font-medium text-primary hover:underline" href={`/newquip-grower/${q.id}`}>{q.quote_ref}</Link> <span className="text-xs text-slate-600">rev {q.revision}</span></td>
                    <td data-label="Customer" className={cell}>{q.customer_name || "—"}</td>
                    <td data-label="Site" className={cell}>{q.site_name || "—"}</td>
                    <td data-label="Stage" className={cell}><Status tone={STATE_TONE[q.state]}>{stageLabelOf(q)}</Status></td>
                    <td data-label="Waiting on / next" className={`${cell} text-slate-800`} data-testid="waiting-on">{waitingOn(q)}</td>
                    <td data-label="Contract (ex VAT)" className={`${cell} whitespace-nowrap border-l border-slate-200 tabular-nums sm:text-right max-sm:border-l-0`}>{fmtCents(q.contract_cents)}</td>
                    <td data-label="Project" className={cell}>{q.project_id ? <Link className="inline-flex min-h-11 items-center text-primary hover:underline" href={`/projects/${q.project_id}`}>Open project</Link> : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </main>
  );
}
