"use client";

import { pageContainerClass } from "@/app/PageContainer";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { ModuleHeader } from "@/app/ModuleHeader";
import { PROJECTS_MODULE } from "@/app/module-nav";
import { Alert } from "@/components/ui/Alert";
import { OP } from "@/components/ui/operation-labels";
import { LongRunningStatus } from "@/components/ui/LongRunningStatus";
import { ActionFeedback, useKeyedActions, type Reconciled } from "@/components/ui/action-feedback";
import { Status, statusText } from "@/components/ui/Status";
import type { BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Panel, PanelTitle } from "@/components/ui/Panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/Table";
import { claimActionPlan } from "@/lib/projects/claim-actions";
import { percentToBps } from "@/lib/projects/claim-engine";
import { previewKey, previewState } from "@/lib/projects/preview-staleness";
import { ClaimStepper, NothingClaimableHint } from "./ClaimStepper";
import { viewPostingsSignature } from "@/lib/projects/invoice-authorisation";
import { formatBps, formatCents, type ProjectView, type StageView } from "@/lib/projects/project-view";
import { VariationsPanel } from "./VariationsPanel";
import { OpeningCommitmentsPanel } from "./OpeningCommitmentsPanel";
import { DeliveryAllocationPanel } from "./DeliveryAllocationPanel";
import { ApprovalHistory } from "@/components/ApprovalHistory";
import { Cin7PostingPanel } from "./Cin7PostingPanel";
import { ClaimInvoiceStatus, ClaimNextStepText } from "./ClaimInvoiceStatus";
import { InvoiceVerificationProvider } from "./invoice-verification-context";
import { ProjectDetailsPanel } from "./ProjectDetailsPanel";
import { CommercialSummary } from "./CommercialSummary";
import { Cin7SaleCreationPanel } from "./Cin7SaleCreationPanel";
import { DisabledReason } from "./DisabledReason";
import { Block, WorkspaceSkeleton } from "./LoadingSkeletons";
import { getCommercialBootAction, type Cin7PostingStatus, type Cin7SaleCreationStatus } from "../cin7-actions";
import { Feedback, ProjectFeedbackProvider } from "./feedback-context";
import { PhysicalPanel } from "./PhysicalPanel";
import { ProcurementPanel } from "./ProcurementPanel";
import { ProfitabilityPanel } from "./ProfitabilityPanel";
import { ProjectOverview } from "./ProjectOverview";
import {
  approveClaimAction,
  cancelDraftClaimAction,
  createClaimDraftAction,
  getProjectAction,
  previewClaimAction,
  recalculateStaleDraftAction,
  recordProgressAction,
  submitClaimForApprovalAction,
  type ClaimPreviewResult,
} from "../actions";

type ViewerPermission = "loading" | "member" | "admin";
type Tab = "overview" | "stages" | "components" | "claims" | "variations" | "deliveries" | "physical" | "procurement" | "profitability";
const NEWQUIP_ONLY_TABS: Tab[] = ["variations", "deliveries", "physical", "procurement"];
/** The Claims list (/claims) links to `/projects/<id>?tab=claims`. Only that one value is honoured, and only on first render. */
const TABS: { value: Tab; label: string }[] = [
  { value: "overview", label: "Overview" },
  { value: "stages", label: "Stages" },
  { value: "components", label: "Components / scope" },
  { value: "claims", label: "Commercial / Claims" },
  { value: "variations", label: "Variations" },
  { value: "deliveries", label: "Deliveries" },
  { value: "physical", label: "Products & Stock" },
  { value: "procurement", label: "Procurement / Cost Targets" },
  { value: "profitability", label: "Profitability" },
];

const CLAIM_TONE: Record<string, BadgeTone> = {
  DRAFT: "neutral", READY_FOR_APPROVAL: "info", APPROVED: "primary", CIN7_PENDING: "warning", CIN7_CREATED: "primary",
  RECONCILED: "primary", FAILED_UNCERTAIN: "danger", FAILED_CONFIRMED_NO_WRITE: "neutral", CANCELLED_BEFORE_WRITE: "neutral",
};

/** Claim statuses that mean "approved, and possibly already posted": the claim has been through approval. */
const APPROVED_OR_LATER = ["APPROVED", "CIN7_PENDING", "CIN7_CREATED", "RECONCILED"];
/** A separation-of-duties / role refusal from the approval policy: the Project page cannot override, Approvals can. */
const SOD_REFUSAL = /override|role|prepared or originated|cannot approve/i;
/** The percentage as typed -> basis points, with the SAME conversion the server uses; null if it is not a valid percentage (the server would have refused it). */
const pctToBps = (pct: string): number | null => { try { return percentToBps(pct); } catch { return null; } };
const claimStatus = (v: ProjectView | null, claimId: string): string | undefined => v?.claims.find((c) => c.id === claimId)?.status;
const statusNote = (v: ProjectView | null, claimId: string): string => { const s = claimStatus(v, claimId); return s ? ` Status now: ${s.replace(/_/g, " ").toLowerCase()}.` : " Refresh to see the latest status."; };

type BarTone = "sky" | "indigo" | "emerald";
const BAR_FILL: Record<BarTone, string> = { sky: "bg-sky-500", indigo: "bg-indigo-500", emerald: "bg-emerald-500" };
const BAR_TEXT: Record<BarTone, string> = { sky: "text-sky-700", indigo: "text-indigo-700", emerald: "text-emerald-700" };

/** Display-only meter for a basis-point percentage (never used for money maths). */
function Meter({ bps, tone, className = "w-20" }: { bps: number; tone: BarTone; className?: string }) {
  const pct = Math.max(0, Math.min(100, bps / 100));
  return (
    <span className={`block h-1.5 overflow-hidden rounded-full bg-slate-200/80 ${className}`} aria-hidden>
      <span className={`block h-full rounded-full ${BAR_FILL[tone]}`} style={{ width: `${pct}%` }} />
    </span>
  );
}

function PctCell({ bps, tone }: { bps: number; tone: BarTone }) {
  return (
    <span className="flex items-center justify-end gap-2.5">
      <Meter bps={bps} tone={tone} className="w-14" />
      <span className={`w-11 text-right font-semibold tabular-nums ${BAR_TEXT[tone]}`}>{formatBps(bps)}</span>
    </span>
  );
}

function FigureGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">{title}</h3>
      <dl className="mt-2 grid grid-cols-1 gap-y-3 sm:grid-cols-3 sm:gap-x-4">{children}</dl>
    </div>
  );
}

/** One figure in a hero group: labels sit on one baseline and values align, with the primary (revised contract) figure set heavier rather than in a bigger tile. */
function Figure({ label, value, hint, primary = false }: { label: string; value: string; hint?: string; primary?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-600">{label}</dt>
      <dd className={`mt-1 whitespace-nowrap tabular-nums tracking-tight text-slate-900 ${primary ? "text-xl font-bold" : "text-lg font-semibold"}`}>{value}</dd>
      {hint && <dd className="mt-0.5 text-xs leading-snug text-slate-600">{hint}</dd>}
    </div>
  );
}

/** Contract bar for the hero: share of the revised contract that is invoiced/committed, claimable now, and not yet approved for billing. */
function ContractBar({ contract, committed, claimable }: { contract: number; committed: number; claimable: number }) {
  const share = (n: number) => (contract > 0 ? Math.max(0, Math.min(100, (n / contract) * 100)) : 0);
  const committedPct = share(committed);
  const claimablePct = Math.min(share(claimable), 100 - committedPct);
  return (
    <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-200" role="img" aria-label="Contract value split into invoiced / committed, claimable now and not yet approved for billing">
      <div className="h-full bg-emerald-600" style={{ width: `${committedPct}%` }} />
      <div className="h-full bg-amber-500" style={{ width: `${claimablePct}%` }} />
    </div>
  );
}

/** The bar's key. A segment whose amount is already a labelled figure in the groups above (invoiced / committed, claimable now) is NOT repeated here: `value` is given only for the segment that appears nowhere else. */
function LegendDot({ className, label, value }: { className: string; label: string; value?: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className={`h-2.5 w-2.5 rounded-full ${className}`} aria-hidden />
      <span className="text-sm text-slate-700">{label}</span>
      {value !== undefined && <span className="text-sm font-semibold tabular-nums text-slate-900">{value}</span>}
    </div>
  );
}

/**
 * The whole project workspace. `embedded` renders a variation's internal billing scope INSIDE its original project's Variations tab (managers
 * operate its progress, claims, Cin7 Sale and invoices there, without navigating to the internal project): no page chrome, and no tabs that only
 * make sense on a top-level project. All permission checks still happen server-side in each action.
 */
/** UX-007: the operation's name when a caller does not give one - by the action's key, never a generic "Working…". */
function pendingFor(key: string): string {
  if (key === "sale:create") return OP.createSalesOrder;
  if (key === "sale:reconcile" || key.startsWith("post:")) return OP.readBackCin7;
  if (key === "claim:new") return "Creating the claim draft…";
  if (key.startsWith("claim:")) return "Updating the claim…";
  if (key === "details") return "Saving project details…";
  if (key === "deliveries") return "Saving the delivery…";
  if (key === "variations") return "Saving the variation…";
  return "Saving changes…";
}

export function ProjectWorkspace({ id, embedded = false, initialTab }: { id: string; embedded?: boolean; initialTab?: "claims" }) {
  const uid = useId();
  const busyId = (claimId: string): string => `${uid}-claim-busy-${claimId}`; // ids are unique per mounted workspace: several can be on one page (embedded per variation, hidden-but-mounted)
  const router = useRouter();
  const [view, setView] = useState<ProjectView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(embedded ? "claims" : (initialTab ?? "overview"));
  const [preview, setPreview] = useState<ClaimPreviewResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  // Which billing stages the next claim covers. Empty by default: a claim never silently includes every claimable stage.
  const [chosen, setChosen] = useState<string[]>([]);
  const [previewedIds, setPreviewedIds] = useState<string[]>([]);
  // Optional partial amount (rands) per chosen stage; blank = the full claimable amount.
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [previewedAmounts, setPreviewedAmounts] = useState<Record<string, string>>({});
  const [previewShownKey, setPreviewShownKey] = useState<string | null>(null);
  // The id the create action returned for the draft this form last saved (drives the stepper only); cleared when a stage is ticked again.
  const [savedClaimId, setSavedClaimId] = useState<string | null>(null);
  const [isLoading, startLoading] = useTransition();
  const [isWorkingT, startWorking] = useTransition();
  const acts = useKeyedActions();
  const isWorking = isWorkingT || acts.anyPending;
  // A claim being assembled (stages ticked) is unsaved input until a draft is saved or the selection is cleared; saving resets the selection (see the Save button).
  // Guarded only while the Claims tab, which holds the form, is the active tab.
  useUnsavedGuard(tab === "claims" && chosen.length > 0);

  // Display only: every mutating action re-checks the owner/admin role on the server.
  // LOADING until known, so privileged controls (and the non-admin explanation) never flash; any failure => MEMBER (fail closed).
  const [perm, setPerm] = useState<ViewerPermission>("loading");
  const [canCommercial, setCanCommercial] = useState(false); // display only: the explicit Manager role (NewQuip) / owner-admin (elsewhere); recordProgressAction re-checks
  const [newquip, setNewquip] = useState(false); // NewQuip-only tabs (Variations, Products & Fulfilment); hidden until the server confirms
  function load() {
    startLoading(async () => {
      // The project and the viewer's DISPLAY permissions come back from one server round trip (they were two serial ones); the server still checks everything.
      let res: Awaited<ReturnType<typeof getProjectAction>>;
      try { res = await getProjectAction(id); } catch { setPerm("member"); return setError("The project could not be loaded."); }
      setPerm(res.ok && res.viewer?.canApprove ? "admin" : "member"); setCanCommercial(Boolean(res.ok && res.viewer?.canApproveCommercial)); setNewquip(Boolean(res.ok && res.viewer?.newquip)); // no answer => member / no NewQuip tabs (fail closed)
      // An internal variation billing scope is not for ordinary users: send them to the project it belongs to.
      if (!res.ok && res.redirectTo && !embedded) return router.replace(`/projects/${res.redirectTo}`);
      if (!res.ok) return setError(res.error ?? "Unknown error");
      setError(null);
      setView(res.data ?? null);
    });
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- load is re-created every render; it only needs to re-run when the project id changes
  useEffect(load, [id]);
  // On a phone the section strip scrolls sideways: keep the selected section in view (block "nearest" never moves the page vertically).
  const tabsRef = useRef<HTMLElement>(null);
  const hasView = view !== null;
  useEffect(() => { tabsRef.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" }); }, [tab, hasView]);

  // Commercial / Claims: the Sale-creation record and the invoice-posting state arrive together (ONE round trip instead of three) every time the tab is opened. It is
  // deliberately NOT kept while the user is on another tab: the panels change this state themselves (create a Sale, post an invoice) and a remounted panel must never
  // start from an older, more permissive picture. It is also tied to the project it was read for, so it can never be shown for another one.
  const [commercial, setCommercial] = useState<{ projectId: string; creation: Cin7SaleCreationStatus | null; posting: Cin7PostingStatus | null } | null>(null);
  // Claims awaiting THIS user's action (submit, approve here, recalculate) are marked and counted, never re-ordered: a card that moves when its own action
  // completes would carry the result message away from the button that was just pressed (UAT-025).
  const claimRows = (view?.claims ?? []).map((cl) => {
    const plan = claimActionPlan(cl, perm === "admin" ? "admin" : perm === "member" ? "member" : "none");
    return { cl, plan, needsYou: plan.submit || plan.approveHere || plan.recalculate };
  });
  const needsYouCount = claimRows.filter((r) => r.needsYou).length;
  const commercialNow = tab === "claims" && commercial?.projectId === id ? commercial : null;
  /** Every tab change goes through here so that leaving Commercial / Claims drops its cached state. */
  const goTab = (t: Tab) => { if (t !== "claims") setCommercial(null); setTab(t); };
  useEffect(() => {
    if (tab !== "claims" || commercialNow) return;
    let live = true;
    getCommercialBootAction(id)
      .then((b) => { if (live) setCommercial({ projectId: id, creation: b.ok && b.data ? b.data.creation : null, posting: b.ok && b.data ? b.data.posting : null }); })
      .catch(() => { if (live) setCommercial({ projectId: id, creation: null, posting: null }); });
    return () => { live = false; };
  }, [tab, id, commercialNow]);

  /** Re-reads the authoritative project state (not a transition: callers await it). A failed read keeps the view on screen. */
  async function reloadView(): Promise<ProjectView | null> {
    const res = await getProjectAction(id);
    if (!res.ok || !res.data) return null;
    setView(res.data);
    setError(null);
    return res.data;
  }

  /**
   * Runs one action under `key` and shows its progress, result or failure in the feedback region for that key (render <Feedback k=key/> beside the
   * control). A second click while it is in flight is ignored. Success re-reads the authoritative state, so the message can name the RESULTING
   * status. A thrown error or lost response re-reads the state first (`confirm` says whether it shows the action took effect) before any retry is
   * suggested. Unkeyed callers use "page": a floating region inside the viewport, never a banner above the fold.
   * Resolves true only when the action succeeded (forms use this to reset themselves; a failure keeps their input).
   */
  function run(
    fn: () => Promise<{ ok: boolean; error?: string; data?: unknown }>,
    done?: string,
    key = "page",
    opts: { pending?: string; success?: (view: ProjectView | null, res: { data?: unknown }) => string; confirm?: (view: ProjectView) => boolean; reconcile?: () => Promise<Reconciled>; doneAfterReconcile?: string; exclusive?: boolean; cin7?: boolean } = {},
  ): Promise<boolean> {
    return acts.run(key, async () => {
      const res = await fn();
      if (!res.ok) return { ...res, view: null as ProjectView | null };
      setPreview(null);
      const v = await reloadView();
      return { ...res, view: v };
    }, {
      pending: opts.pending ?? pendingFor(key),
      success: (r) => (opts.success ? opts.success(r.view, r) : done ?? "Done."),
      // A panel can supply its own re-read (its state is not in this view). Otherwise: re-read the project. A failed read is "unreadable"; a good read
      // that has no way to tell whether this action took effect is "unknown" (the fresh state is on the page).
      reconcile: opts.reconcile ?? (async () => {
        const v = await reloadView();
        if (!v) return "unreadable";
        return opts.confirm ? (opts.confirm(v) ? "done" : "not_done") : "unknown";
      }),
      exclusive: opts.exclusive,
      cin7: opts.cin7,
      doneAfterReconcile: opts.doneAfterReconcile ?? (done ? `${done} (The response was lost, but the current status shows it was recorded.)` : undefined),
    });
  }

  function doPreview() {
    startWorking(async () => {
      const res = await previewClaimAction(id, chosen, amounts);
      if (!res.ok) {
        setPreview(null);
        return setPreviewError(res.error ?? "Unknown error");
      }
      setPreviewError(null);
      setPreview(res.data ?? null);
      setPreviewedIds(chosen);
      setPreviewedAmounts(amounts);
      setPreviewShownKey(view ? previewKey(view) : null);
    });
  }

  if (!view) {
    return embedded ? (
      <div className="mt-4">{error ? <Alert tone="danger">{error}</Alert> : <p className="text-sm text-slate-600">{isLoading ? "Loading the variation billing workspace…" : ""}</p>}</div>
    ) : (
      <main className={pageContainerClass("data")}>
        <ModuleHeader variant="workspace" module={PROJECTS_MODULE}>{isLoading ? "Loading project…" : "Project"}</ModuleHeader>
        {error ? <div className="mt-6"><Alert tone="danger">{error}</Alert></div> : <WorkspaceSkeleton />}
      </main>
    );
  }
  const { project, commercial: c } = view;
  const pvState = previewState(previewShownKey, previewKey(view));

  const Shell = embedded ? "div" : "main";
  return (
    <ProjectFeedbackProvider value={acts.stateOf}>
    <InvoiceVerificationProvider scope={id} signature={viewPostingsSignature(view.claims)} claimIds={view.claims.map((c) => c.id)} claimSigs={Object.fromEntries(view.claims.map((c) => [c.id, viewPostingsSignature([c])]))}>
    <Shell className={embedded ? "mt-2" : pageContainerClass("data")}>
      {!embedded && (
        <ModuleHeader variant="workspace" module={PROJECTS_MODULE}>
          <Link href="/projects" className="inline-flex min-h-6 items-center text-indigo-700 hover:underline">← All projects</Link>
          {" · "}
          {project.project_reference} — {project.name}
        </ModuleHeader>
      )}

      {error && <div className="mt-6"><Alert tone="danger">{error}</Alert></div>}
      {!embedded && view.project.billing_scope === "VARIATION" && view.project.parent_project_id && (
        <div className="mt-6"><Alert tone="info">This is the internal billing scope of a variation, not a separate project: its contract is part of the original project&apos;s revised contract. <Link className="underline" href={`/projects/${view.project.parent_project_id}`}>Open the project</Link>.</Alert></div>
      )}
      <ActionFeedback state={acts.stateOf("page")} floating />
      <LongRunningStatus label={acts.currentLabel} />
      {c.uncertainClaimBlocking && (
        <div className="mt-6">
          <Alert tone="warning">A claim has an uncertain Cin7 outcome. Its value stays reserved and billing of its stages is blocked until it is reconciled.</Alert>{tab !== "claims" && <button type="button" className="mt-1 inline-flex min-h-11 items-center text-sm font-medium text-indigo-700 underline" onClick={() => goTab("claims")}>Open the Commercial / Claims tab</button>}
        </div>
      )}
      {!c.scheduleBalanced && (
        <div className="mt-6"><Alert tone="danger">Stage values do not reconcile to the contract value — claiming is blocked.</Alert>{tab !== "stages" && <button type="button" className="mt-1 inline-flex min-h-11 items-center text-sm font-medium text-indigo-700 underline" onClick={() => goTab("stages")}>Open the Stages tab</button>}</div>
      )}

      <nav ref={tabsRef} className="mt-5 inline-flex max-w-full gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1" aria-label="Project sections">
        {TABS.filter((t) => !(embedded && (t.value === "variations" || t.value === "deliveries" || t.value === "physical" || t.value === "procurement" || t.value === "profitability" || t.value === "components")) && (t.value !== "profitability" || perm === "admin") && (!NEWQUIP_ONLY_TABS.includes(t.value) || newquip)).map((t) => {
          const count = t.value === "stages" ? view.stages.length : t.value === "claims" ? view.claims.length : t.value === "variations" ? view.variations.length : null;
          return (
            <button
              key={t.value}
              onClick={() => goTab(t.value)}
              aria-current={tab === t.value ? "page" : undefined}
              className={`flex min-h-10 items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-medium transition-colors ${
                tab === t.value ? "bg-indigo-700 text-white" : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
              }`}
            >
              {t.label}
              {count !== null && (
                <span className={`rounded-full px-1.5 text-xs tabular-nums ${tab === t.value ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"}`}>{count}</span>
              )}
            </button>
          );
        })}
      </nav>

      {tab === "overview" && (
        <div className="mt-6 space-y-6">
          <section aria-label="Project and financial summary" className="rounded-xl border border-slate-200 bg-white p-5 md:p-6">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700">{project.project_reference}</span>
              <Status tone={project.status === "ACTIVE" ? "success" : "neutral"}>{statusText(project.status)}</Status>
            </div>
            <h2 className="mt-3 text-2xl font-semibold tracking-tight text-slate-900">{project.name}</h2>
            <p className="mt-1 text-slate-700">{project.customer_name}</p>

            <div className="mt-6 grid gap-x-10 gap-y-6 border-t border-slate-200 pt-5 xl:grid-cols-2">
              <FigureGroup title="Contract (ex VAT)">
                <Figure label="Original contract" value={formatCents(c.originalContractCents)} />
                <Figure label="Approved variations" value={formatCents(c.approvedVariationsCents)} />
                <Figure label="Revised contract value" value={formatCents(c.revisedContractCents)} primary />
              </FigureGroup>
              {/* The scope is stated in the title: the executive summary below reports billing across the original project AND its variations. */}
              <FigureGroup title="Billing on this project's own claims (ex VAT)">
                <Figure label="Invoiced / committed" value={formatCents(c.committedCents)} />
                <Figure label="Claimable now" value={formatCents(c.claimableCents)} hint="Earned − invoiced / committed" />
                <Figure label="Remaining to bill / commit" value={formatCents(c.remainingCents)} hint="Contract value − invoiced / committed (not − earned)" />
              </FigureGroup>
            </div>

            <div className="mt-6">
              <ContractBar contract={c.revisedContractCents} committed={c.committedCents} claimable={c.claimableCents} />
              <div className="mt-3 flex flex-wrap gap-x-8 gap-y-2">
                <LegendDot className="bg-emerald-600" label="Invoiced / committed" />
                <LegendDot className="bg-amber-500" label="Claimable now" />
                <LegendDot className="bg-slate-300" label="Not yet approved for billing" value={formatCents(Math.max(0, c.revisedContractCents - c.committedCents - c.claimableCents))} />
              </div>
              <p className="mt-3 text-xs text-slate-600">Approved completion {formatBps(c.approvedCompletionBps)} · Earned to date {formatCents(c.earnedCents)} (stage value × approved completion).</p>
            </div>
          </section>

          {!embedded && newquip && view.project.billing_scope !== "VARIATION" && <ProjectOverview contractShownAbove projectId={id} refreshKey={previewKey(view)} onOpenTab={(t) => { goTab(t); window.scrollTo({ top: 0, behavior: "smooth" }); }} />}

          <ProjectDetailsPanel view={view} isAdmin={perm === "admin"} run={run} working={isWorking} editable={!embedded && view.project.billing_scope !== "VARIATION"} />
        </div>
      )}

      {tab === "stages" && (
        <div className="mt-6 space-y-6">
          <section aria-label="What the three progress measures mean" className="grid gap-3 md:grid-cols-3">
            {[
              { tone: "sky" as const, title: "Physical progress", text: "What the team reports on site. Informational only." },
              { tone: "indigo" as const, title: "Commercial approval", text: "What a manager has approved for billing. Only this drives a claim." },
              { tone: "emerald" as const, title: "Billed / committed", text: "What claims already hold, including approved and uncertain claims." },
            ].map((x) => (
              <div key={x.title} className="flex gap-3 rounded-xl border border-slate-200 bg-white p-4">
                <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${BAR_FILL[x.tone]}`} aria-hidden />
                <div>
                  <p className={`text-sm font-semibold ${BAR_TEXT[x.tone]}`}>{x.title}</p>
                  <p className="mt-0.5 text-xs leading-snug text-slate-600">{x.text}</p>
                </div>
              </div>
            ))}
          </section>
          <p className="sr-only">
            Three different things, deliberately not one &ldquo;% complete&rdquo;. Only commercial approval drives a claim.
          </p>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_14px_30px_-20px_rgba(15,23,42,0.3)]">
            <table className="w-full min-w-[1180px] border-separate border-spacing-0 text-sm">
              <thead>
                <tr className="text-xs font-semibold uppercase tracking-wider">
                  <th scope="col" className="sticky left-0 z-10 bg-white" />
                  <th scope="col" colSpan={2} className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-right text-slate-600">Contract</th>
                  <th scope="col" className="border-b border-sky-100 bg-sky-50 px-3 py-2 text-right text-sky-700">Physical</th>
                  <th scope="col" colSpan={2} className="border-b border-indigo-100 bg-indigo-50 px-3 py-2 text-right text-indigo-700">Commercial</th>
                  <th scope="col" colSpan={2} className="border-b border-emerald-100 bg-emerald-50 px-3 py-2 text-right text-emerald-700">Billed</th>
                  <th scope="col" colSpan={2} className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-right text-slate-600">Position</th>
                </tr>
                <tr className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                  <th scope="col" className="sticky left-0 z-10 border-b-2 border-slate-300 bg-white px-3 py-3 text-left">Stage</th>
                  <th scope="col" className="leading-tight border-b-2 border-slate-300 bg-slate-50 px-3 py-3 text-right">Value</th>
                  <th scope="col" className="leading-tight border-b-2 border-slate-300 bg-slate-50 px-3 py-3 text-right">% of contract</th>
                  <th scope="col" className="leading-tight border-b-2 border-sky-200 bg-sky-50 px-3 py-3 text-right text-sky-800">Physical (reported)</th>
                  <th scope="col" className="leading-tight border-b-2 border-indigo-200 bg-indigo-50 px-3 py-3 text-right text-indigo-800">Commercial approval</th>
                  <th scope="col" className="leading-tight border-b-2 border-indigo-200 bg-indigo-50 px-3 py-3 text-right text-indigo-800">Earned to date</th>
                  <th scope="col" className="leading-tight border-b-2 border-emerald-200 bg-emerald-50 px-3 py-3 text-right text-emerald-800">Billed / committed</th>
                  <th scope="col" className="leading-tight border-b-2 border-emerald-200 bg-emerald-50 px-3 py-3 text-right text-emerald-800">Billed % of stage</th>
                  <th scope="col" className="leading-tight border-b-2 border-slate-300 bg-slate-50 px-3 py-3 text-right">Currently claimable</th>
                  <th scope="col" className="leading-tight border-b-2 border-slate-300 bg-slate-50 px-3 py-3 text-right">Remaining to bill / commit</th>
                </tr>
              </thead>
              <tbody>
                {view.stages.map((s) => (
                  <tr key={s.id} className="group transition-colors hover:bg-indigo-50/40">
                    <td className="sticky left-0 z-10 min-w-[190px] border-b border-slate-100 bg-white px-3 py-3.5 font-medium text-slate-900 group-hover:bg-indigo-50/40">
                      {s.name}
                      {s.belowCommitted && <span className="ml-2 align-middle"><Status tone="warning">approval below billed</Status></span>}
                    </td>
                    <td className="whitespace-nowrap border-b border-slate-100 px-3 py-3.5 text-right tabular-nums">{formatCents(s.valueCents)}</td>
                    <td className="whitespace-nowrap border-b border-slate-100 px-3 py-3.5 text-right tabular-nums text-slate-600">{formatBps(s.shareBps)}</td>
                    <td className="whitespace-nowrap border-b border-slate-100 bg-sky-50/30 px-3 py-3.5"><PctCell bps={s.reportedBps} tone="sky" /></td>
                    <td className="whitespace-nowrap border-b border-slate-100 bg-indigo-50/30 px-3 py-3.5"><PctCell bps={s.approvedBps} tone="indigo" /></td>
                    <td className="whitespace-nowrap border-b border-slate-100 bg-indigo-50/30 px-3 py-3.5 text-right tabular-nums">{formatCents(s.earnedCents)}</td>
                    <td className="whitespace-nowrap border-b border-slate-100 bg-emerald-50/30 px-3 py-3.5 text-right tabular-nums">{formatCents(s.committedCents)}</td>
                    <td className="whitespace-nowrap border-b border-slate-100 bg-emerald-50/30 px-3 py-3.5"><PctCell bps={s.committedBps} tone="emerald" /></td>
                    <td className="whitespace-nowrap border-b border-slate-100 px-3 py-3.5 text-right">
                      {s.claimableCents > 0 ? (
                        <span className="inline-block rounded-lg bg-indigo-600 px-2.5 py-1 text-sm font-semibold tabular-nums text-white">{formatCents(s.claimableCents)}</span>
                      ) : (
                        <span className="tabular-nums text-slate-600">{formatCents(s.claimableCents)}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap border-b border-slate-100 px-3 py-3.5 text-right tabular-nums">{formatCents(s.remainingCents)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-semibold text-slate-900">
                  <td className="sticky left-0 z-10 bg-slate-50 px-3 py-3.5">Project total</td>
                  <td className="whitespace-nowrap bg-slate-50 px-3 py-3.5 text-right tabular-nums">{formatCents(c.originalContractCents)}</td>
                  <td className="bg-slate-50 px-3 py-3.5" />
                  <td className="bg-slate-50 px-3 py-3.5" />
                  <td className="whitespace-nowrap bg-slate-50 px-3 py-3.5 text-right tabular-nums text-indigo-700">{formatBps(c.approvedCompletionBps)}</td>
                  <td className="whitespace-nowrap bg-slate-50 px-3 py-3.5 text-right tabular-nums">{formatCents(c.earnedCents)}</td>
                  <td className="whitespace-nowrap bg-slate-50 px-3 py-3.5 text-right tabular-nums">{formatCents(c.committedCents)}</td>
                  <td className="bg-slate-50 px-3 py-3.5" />
                  <td className="whitespace-nowrap bg-slate-50 px-3 py-3.5 text-right tabular-nums text-indigo-700">{formatCents(c.claimableCents)}</td>
                  <td className="whitespace-nowrap bg-slate-50 px-3 py-3.5 text-right tabular-nums">{formatCents(c.remainingCents)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="text-xs text-slate-600">Scroll the table sideways on narrow screens — the stage name stays in view.</p>

          <h2 className="text-sm font-semibold text-slate-700">Update progress by stage</h2>
          <div className="grid gap-4 xl:grid-cols-2">
            {view.stages.map((s, i) => (
              <ProgressForm
                key={s.id}
                index={i + 1}
                stage={s}
                disabled={isWorking}
                perm={perm}
                canCommercial={canCommercial}
                onPhysical={(reported, comment) => run(() => recordProgressAction(id, s.id, reported, null, comment), `Physical progress recorded for ${s.name}. Commercial approval and claims are unchanged.`, `stage:${s.id}`, { confirm: (v) => v.stages.find((x) => x.id === s.id)?.reportedBps === pctToBps(reported) && pctToBps(reported) !== null })}
                onCommercial={(approved, comment) => run(() => recordProgressAction(id, s.id, (s.reportedBps / 100).toString(), approved, comment), `Commercial approval recorded for ${s.name}. Nothing was claimed or sent to Cin7.`, `stage:${s.id}`, { confirm: (v) => v.stages.find((x) => x.id === s.id)?.approvedBps === pctToBps(approved) && pctToBps(approved) !== null })}
              />
            ))}
          </div>
        </div>
      )}

      {tab === "components" && (
        <div className="mt-6 space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-sky-200 bg-sky-50/70 p-4">
            <span className="mt-0.5 h-2 w-2 shrink-0 rounded-full bg-sky-500" aria-hidden />
            <p className="text-sm text-sky-900">
              <span className="font-semibold">Scope allocation is for visibility and later cost control.</span> It never determines the amount of a progress claim — the Schedule of Values does.
            </p>
          </div>
          <div className="flex items-baseline justify-between">
            <h2 className="text-base font-semibold text-slate-900">Components / scope</h2>
            <p className="text-xs text-slate-600">{view.allocations.length} line{view.allocations.length === 1 ? "" : "s"}</p>
          </div>
          <Table>
            <THead><tr><TH>SKU / description</TH><TH align="right">Qty</TH><TH align="right">Sales value</TH><TH align="right">Estimated cost</TH><TH>Allocated stage</TH></tr></THead>
            <TBody>
              {view.allocations.length === 0 && <TR><TD>No scope lines.</TD></TR>}
              {view.allocations.map((a) => {
                const stageName = view.stages.find((s) => s.id === a.stage_id)?.name;
                return (
                  <TR key={a.id}>
                    <TD>
                      {a.sku ? <span className="mr-2 rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700">{a.sku}</span> : null}
                      <span className="font-medium text-slate-900">{a.description}</span>
                    </TD>
                    <TD align="right" className="tabular-nums whitespace-nowrap">{a.quantity}</TD>
                    <TD align="right" className="tabular-nums whitespace-nowrap font-medium">{formatCents(a.sales_value_cents)}</TD>
                    <TD align="right" className="tabular-nums whitespace-nowrap text-slate-600">{a.estimated_cost_cents === null ? "—" : formatCents(a.estimated_cost_cents)}</TD>
                    <TD className="whitespace-nowrap">
                      {stageName ? <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700">{stageName}</span> : <span className="text-slate-600">Unallocated</span>}
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </div>
      )}

      {tab === "deliveries" && newquip && (
        <div>
          <Alert live={false} tone="info">Deliveries are a logistics plan. Planning a delivery does not move stock in Cin7 and does not decide what can be invoiced; invoicing is controlled on the Commercial / Claims tab.</Alert>
          <DeliveryAllocationPanel view={view} section="deliveries" />
        </div>
      )}
      {tab === "physical" && newquip && <PhysicalPanel view={view} />}
      {tab === "procurement" && newquip && <ProcurementPanel view={view} />}
      {tab === "profitability" && perm === "admin" && <ProfitabilityPanel view={view} />}

      {tab === "variations" && newquip && <VariationsPanel view={view} isAdmin={perm === "admin"} run={run} working={isWorking} />}

      {tab === "claims" && (
        <div className="mt-6 space-y-5">
          <CommercialSummary view={view} />
          <div>
            <div className="mb-2 flex items-baseline justify-between">
              <h2 className="text-base font-semibold text-slate-900">Claims and invoices</h2>
              <p className="flex items-center gap-3 text-xs text-slate-600">{needsYouCount > 0 && <span className="font-semibold text-indigo-800">{needsYouCount} need{needsYouCount === 1 ? "s" : ""} your action</span>}{view.claims.length} claim{view.claims.length === 1 ? "" : "s"}<a href={`#new-claim-${id}`} className="inline-flex min-h-6 items-center font-medium text-indigo-700 hover:underline">Create a progress claim</a></p>
            </div>
            {view.claims.length === 0 && <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-600">No claims yet.</p>}
            {view.claims.length > 0 && <div className="hidden grid-cols-[minmax(8rem,1fr)_16.5rem_11rem_minmax(14rem,1.3fr)] gap-x-4 px-4 pb-1 text-xs font-semibold uppercase tracking-wider text-slate-600 lg:grid" aria-hidden>
              <span>Claim</span><span className="text-right">Amount</span><span>Approval</span><span>Cin7 invoice</span>
            </div>}
            <div className="space-y-2">
              {claimRows.map(({ cl, plan, needsYou }) => {
                const claimKey = `claim:${cl.id}`;
                return (
                  <article key={cl.id} className={`rounded-xl border bg-white px-4 py-3 ${needsYou ? "border-indigo-300 border-l-4 border-l-indigo-600" : "border-slate-200"}`} data-needs-action={needsYou || undefined}>
                    <div className="grid gap-x-4 gap-y-2 lg:grid-cols-[minmax(8rem,1fr)_16.5rem_11rem_minmax(14rem,1.3fr)] lg:items-start">
                      <div>
                        <h3 className="text-base font-semibold text-slate-900">{cl.claim_number}</h3>
                        {needsYou && <p className="text-xs font-semibold text-indigo-800">Needs your action</p>}
                        <p className="text-xs text-slate-600">{cl.claim_date}{cl.supersedes_claim_id ? ` · supersedes ${view.claims.find((x) => x.id === cl.supersedes_claim_id)?.claim_number ?? "an earlier draft"}` : ""}</p>
                      </div>
                      <div className="lg:text-right">
                        <span className="sr-only">Amount: </span><span aria-hidden className="mb-0.5 block text-xs font-semibold uppercase tracking-wider text-slate-600 lg:hidden">Amount</span>
                        <p className="whitespace-nowrap text-lg font-bold tabular-nums text-slate-900">{formatCents(cl.total_cents)}</p>
                        <p className="whitespace-nowrap text-xs tabular-nums text-slate-600">{formatCents(cl.subtotal_cents)} ex VAT + {formatCents(cl.tax_cents)} VAT</p>
                      </div>
                      <div>
                        <span className="sr-only">Approval: </span><span aria-hidden className="mb-0.5 block text-xs font-semibold uppercase tracking-wider text-slate-600 lg:hidden">Approval</span>
                        <Status tone={CLAIM_TONE[cl.status] ?? "neutral"}>{statusText(cl.status)}</Status>
                        {cl.reserves && <p className="mt-1 text-xs font-medium text-indigo-800">{cl.status === "FAILED_UNCERTAIN" ? "Stays reserved (outcome uncertain)" : "Reserves value"}</p>}
                      </div>
                      <div>
                        <span className="sr-only">Cin7 invoice: </span><span aria-hidden className="mb-0.5 block text-xs font-semibold uppercase tracking-wider text-slate-600 lg:hidden">Cin7 invoice</span>
                        <ClaimInvoiceStatus claimId={cl.id} cin7Status={cl.cin7Status} />
                      </div>
                    </div>
                    <p className="mt-2 border-t border-slate-100 pt-2 text-sm text-slate-700"><span className="font-medium text-slate-900">Next: </span><ClaimNextStepText claimId={cl.id} cin7Status={cl.cin7Status} status={cl.status} stageRole={cl.approval?.stageRole} canApproveHere={plan.approveHere} canAct={perm !== "loading"} /></p>
                    {cl.cin7Status.detail && !["DRAFT_CREATED", "AUTHORISED"].includes(cl.cin7Status.kind) && <p className="mt-2 text-xs text-slate-600">{cl.cin7Status.detail}</p>}
                    <div className="mt-2">
                      {/* Every disabled claim button below is disabled for ONE reason that can be seen from here: another action is running. (Approval by another role has its own text, plan.waitingText.) */}
                      <div className="flex flex-wrap items-center gap-1">
                            {plan.submit && <Button size="sm" variant="secondary" onClick={() => run(() => submitClaimForApprovalAction(id, cl.id), "Claim submitted for approval.", claimKey, { pending: "Submitting claim for approval…", success: (v) => `${cl.claim_number} submitted for approval.${statusNote(v, cl.id)}`, confirm: (v) => ["READY_FOR_APPROVAL", ...APPROVED_OR_LATER].includes(claimStatus(v, cl.id) ?? "") })} loading={acts.isPending(claimKey)} disabled={isWorking} aria-describedby={isWorking ? busyId(cl.id) : undefined}>Submit</Button>}
                            {plan.openInApprovals && cl.approval && <Link href={`/approvals/${cl.approval.requestId}`} className="inline-flex h-8 items-center rounded-md border border-indigo-200 bg-indigo-50 px-3 text-xs font-medium text-indigo-800 hover:bg-indigo-100">Open in Approvals</Link>}
                            {plan.approveHere && <Button size="sm" onClick={() => run(() => approveClaimAction(id, cl.id), "Claim approved — value reserved. Nothing was sent to Cin7.", claimKey, { pending: "Approving claim…", success: (v) => `${cl.claim_number} approved — value reserved. Nothing was sent to Cin7.${statusNote(v, cl.id)}`, confirm: (v) => APPROVED_OR_LATER.includes(claimStatus(v, cl.id) ?? ""), exclusive: true })} loading={acts.isPending(claimKey)} disabled={isWorking} aria-describedby={isWorking ? busyId(cl.id) : undefined}>Approve</Button>}
                            {plan.waitingText && <span className="self-center text-xs text-slate-600" data-testid="claim-waiting">{plan.waitingText}</span>}
                            {plan.recalculate && <Button size="sm" variant="secondary" onClick={() => run(() => recalculateStaleDraftAction(id, cl.id), "Recalculated: a new draft was created and the old one superseded.", claimKey, { pending: "Recalculating claim draft…", confirm: (v) => v.claims.some((x) => x.supersedes_claim_id === cl.id) })} disabled={isWorking} aria-describedby={isWorking ? busyId(cl.id) : undefined}>Recalculate</Button>}
                            {plan.cancel && <Button size="sm" variant="ghost" onClick={() => run(() => cancelDraftClaimAction(id, cl.id), cl.status === "READY_FOR_APPROVAL" ? "Claim withdrawn." : "Claim cancelled.", claimKey, { pending: "Withdrawing claim…", confirm: (v) => claimStatus(v, cl.id) === "CANCELLED_BEFORE_WRITE", exclusive: true })} disabled={isWorking} aria-describedby={isWorking ? busyId(cl.id) : undefined}>{plan.cancelLabel}</Button>}
                          </div>
                      {isWorking && (plan.submit || plan.approveHere || plan.recalculate || plan.cancel) && <DisabledReason id={busyId(cl.id)} className="mt-1">These buttons are disabled because another action is in progress. They come back when it finishes.</DisabledReason>}
                      <Feedback k={claimKey} errorAction={cl.approval && SOD_REFUSAL.test(acts.stateOf(claimKey).kind === "error" ? (acts.stateOf(claimKey) as { message: string }).message : "") ? <Link href={`/approvals/${cl.approval.requestId}`} className="font-medium underline">Open this claim in Approvals to decide it with a written override</Link> : undefined} />
                    </div>
                    <details className="mt-2 text-xs">
                      <summary className="cursor-pointer py-1.5 text-slate-600">Approval history</summary>
                      <div className="mt-1"><ApprovalHistory docType="CLAIM" docId={cl.id} label="Approval history" /></div>
                    </details>
                  </article>
                );
              })}
            </div>
          </div>
          {commercialNow ? (
            <>
              <Cin7SaleCreationPanel key={commercialNow.projectId} view={view} run={run} working={isWorking} boot={commercialNow.creation} />
              <Cin7PostingPanel key={commercialNow.projectId} view={view} run={run} working={isWorking} boot={commercialNow.posting} />
            </>
          ) : (
            <div role="status" aria-live="polite" aria-busy="true" data-testid="commercial-loading" className="min-h-40 rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-sm text-slate-600">Loading the Cin7 Sale and invoice status…</p>
              <Block className="mt-4 h-24 w-full" />
            </div>
          )}
          <div id={`new-claim-${id}`} className="scroll-mt-4">
          <Panel>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <PanelTitle>Create progress claim</PanelTitle>
                <p className="mt-1 text-sm text-slate-600">Creating a claim saves a local draft only; nothing in Cin7.</p>
              </div>
              <span className="whitespace-nowrap rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-600">Not sent to Cin7</span>
            </div>
            <ClaimStepper chosenCount={chosen.length} preview={preview ? pvState : "NONE"} savedClaimStatus={chosen.length === 0 && !preview && savedClaimId ? (view.claims.find((x) => x.id === savedClaimId)?.status ?? null) : null} canSubmit={(() => { const sc = view.claims.find((x) => x.id === savedClaimId); return sc ? claimActionPlan(sc, perm === "admin" ? "admin" : perm === "member" ? "member" : "none").submit : true; })()} />
            <NothingClaimableHint stages={view.stages} scheduleBalanced={c.scheduleBalanced} uncertainClaimBlocking={c.uncertainClaimBlocking} isAdmin={perm === "admin"} bannersShown onOpenTab={(t) => { goTab(t); window.scrollTo({ top: 0, behavior: "smooth" }); }} />
            <fieldset className="mt-4 rounded-lg border border-slate-200 p-3">
              <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-slate-600">Billing stages to include</legend>
              <div className="space-y-1">
                {view.stages.map((s) => {
                  const ok = s.claimableCents > 0;
                  return (
                    <label key={s.id} className={`flex items-center gap-3 text-sm ${ok ? "text-slate-800" : "text-slate-600"}`}>
                      <input type="checkbox" disabled={!ok} checked={chosen.includes(s.id)} onChange={(e) => { setSavedClaimId(null); setChosen((cur) => (e.target.checked ? [...cur, s.id] : cur.filter((x) => x !== s.id))); if (!e.target.checked) setAmounts((m) => { const n = { ...m }; delete n[s.id]; return n; }); setPreview(null); setPreviewError(null); }} />
                      <span className="flex-1">{s.name}</span>
                      {ok && chosen.includes(s.id) && (
                        <input aria-label={`Amount to claim for ${s.name} (rands, blank = all)`} placeholder="all" inputMode="decimal" className="h-7 w-28 rounded border border-slate-300 px-2 text-right tabular-nums text-slate-900"
                          value={amounts[s.id] ?? ""} onChange={(e) => { setAmounts((m) => ({ ...m, [s.id]: e.target.value })); setPreview(null); setPreviewError(null); }} />
                      )}
                      <span className="tabular-nums">{ok ? `${formatCents(s.claimableCents)} claimable` : s.remainingCents === 0 ? "fully committed" : "nothing claimable yet"}</span>
                    </label>
                  );
                })}
              </div>
              {chosen.length === 0 && <p className="mt-2 text-xs text-slate-600">Tick the stage(s) this claim covers, for example only the deposit. To claim less than the full amount, enter it beside the stage; leave it blank to claim everything claimable.</p>}
            </fieldset>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={doPreview} loading={isWorking} disabled={chosen.length === 0 || (!!preview && pvState === "CURRENT")} aria-describedby={chosen.length === 0 || isWorking || (preview && pvState === "CURRENT") ? `${uid}-preview-reason` : undefined}>{!preview ? "Preview claim" : pvState === "STALE" ? "Refresh preview" : "Preview is up to date"}</Button>
              <Button size="sm" onClick={async () => { const claimsBefore = view.claims.length; let newId: string | null = null; const saved = await run(() => createClaimDraftAction(id, previewedIds, previewedAmounts).then((r) => { if (r.ok && r.data) newId = r.data.claimId; return r; }), "Draft claim saved locally.", "claim:new", { confirm: (v) => v.claims.length > claimsBefore }); if (saved) { setSavedClaimId(newId); setChosen([]); setAmounts({}); setPreview(null); setPreviewedIds([]); setPreviewedAmounts({}); } }} loading={acts.isPending("claim:new")} disabled={!preview || isWorking || pvState === "STALE"} aria-describedby={!preview || pvState === "STALE" || isWorking ? `${uid}-save-draft-reason` : undefined}>Save as draft claim</Button>
            </div>
            {/* Why each of the two buttons above is (or is not) available - always visible, and wired to the buttons with aria-describedby. */}
            {(chosen.length === 0 || isWorking || (preview && pvState === "CURRENT")) && <DisabledReason id={`${uid}-preview-reason`} className="mt-2">{chosen.length === 0 ? "Preview claim is disabled until you tick at least one billing stage above." : isWorking ? "Preview claim is disabled while another action is in progress." : "The preview is up to date. Change the stages or amounts to preview again."}</DisabledReason>}
            {(!preview || pvState === "STALE" || isWorking) && <DisabledReason id={`${uid}-save-draft-reason`} className="mt-1">{!preview ? "Save as draft claim is disabled until you have previewed the claim." : pvState === "STALE" ? "Save as draft claim is disabled because the preview is out of date. Refresh the preview first." : "Save as draft claim is disabled while another action is in progress."}</DisabledReason>}
            <Feedback k="claim:new" />
            {previewError && <div className="mt-3"><Alert tone="warning">{previewError}</Alert></div>}
            {preview && pvState === "STALE" && <div className="mt-3"><Alert tone="warning">This preview is out of date: the project changed after it was calculated. Refresh the preview before saving a draft.</Alert></div>}
            {preview && (
              <div className="mt-5 space-y-4">
                <p className="text-sm font-medium text-slate-700">Claim {preview.claimNumber} <span className="font-normal text-slate-600">· preview only, nothing saved yet</span></p>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-indigo-200 bg-gradient-to-br from-indigo-50 to-white p-5">
                    <p className="text-xs font-semibold uppercase tracking-wider text-indigo-700">Currently claimable (ex VAT)</p>
                    <p className="mt-2 whitespace-nowrap text-3xl font-bold tabular-nums tracking-tight text-indigo-900">{formatCents(preview.calc.subtotalCents)}</p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-white p-5">
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-600">VAT ({formatBps(preview.taxRateBps)})</p>
                    <p className="mt-2 whitespace-nowrap text-2xl font-bold tabular-nums tracking-tight text-slate-900">{formatCents(preview.calc.taxCents)}</p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-white p-5">
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-600">Total (inc VAT)</p>
                    <p className="mt-2 whitespace-nowrap text-2xl font-bold tabular-nums tracking-tight text-slate-900">{formatCents(preview.calc.totalCents)}</p>
                  </div>
                </div>
                <Table>
                  <THead><tr><TH>Stage</TH><TH align="right">Stage value</TH><TH align="right">Approved %</TH><TH align="right">Earned to date</TH><TH align="right">Previously billed / committed</TH><TH align="right">This claim</TH></tr></THead>
                  <TBody>
                    {preview.calc.lines.map((l) => (
                      <TR key={l.stageId}>
                        <TD className="font-medium text-slate-900">{l.stageName}</TD>
                        <TD align="right" className="tabular-nums whitespace-nowrap">{formatCents(l.stageValueCents)}</TD>
                        <TD align="right" className="tabular-nums whitespace-nowrap font-semibold text-indigo-700">{formatBps(l.approvedBps)}</TD>
                        <TD align="right" className="tabular-nums whitespace-nowrap">{formatCents(l.earnedToDateCents)}</TD>
                        <TD align="right" className="tabular-nums whitespace-nowrap text-slate-600">{formatCents(l.previouslyBilledCents)} ({formatBps(l.previouslyBilledBps)})</TD>
                        <TD align="right" className="tabular-nums whitespace-nowrap bg-indigo-50/60 font-bold text-indigo-900">{formatCents(l.currentClaimCents)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </div>
            )}
          </Panel>
          </div>
          <OpeningCommitmentsPanel key={`${view.openingCommitments.length}-${view.claims.length}`} view={view} isAdmin={perm === "admin"} run={run} working={isWorking} />
          {newquip && !embedded && (
            <div>
              <Alert tone="info">Milestone confirmation records contractual evidence that a billing milestone was met. It is independent of physical delivery: a deposit or an authorised early invoice never needs goods to have moved.</Alert>
              <DeliveryAllocationPanel view={view} section="milestones" />
            </div>
          )}
        </div>
      )}
    </Shell>
    </InvoiceVerificationProvider>
    </ProjectFeedbackProvider>
  );
}

function ProgressForm({
  index,
  stage,
  disabled,
  perm,
  canCommercial,
  onPhysical,
  onCommercial,
}: {
  index: number;
  stage: StageView;
  disabled: boolean;
  perm: ViewerPermission;
  /** May record Approve commercial progress (decided by the server; see canApproveCommercialProgress). */
  canCommercial: boolean;
  /** Resolve true on success: the form then clears its comment and collapses. A failure leaves everything as typed. */
  onPhysical: (reported: string, comment: string) => Promise<boolean>;
  onCommercial: (approved: string, comment: string) => Promise<boolean>;
}) {
  const currentReported = (stage.reportedBps / 100).toString();
  const currentApproved = (stage.approvedBps / 100).toString();
  const [reported, setReported] = useState(currentReported);
  const [approved, setApproved] = useState(currentApproved);
  const [comment, setComment] = useState("");
  // Validation shown BESIDE the field that needs fixing (and keeping everything typed so far).
  const [fieldErr, setFieldErr] = useState<{ approved?: string; comment?: string }>({});
  const [open, setOpen] = useState(false);
  // The saved values the form was opened with: "changed" is measured against these, so someone else updating the stage never makes an untouched form look dirty.
  const [opened, setOpened] = useState({ reported: currentReported, approved: currentApproved });
  // Unsaved-work guard: dirty = the open form holds a typed comment or a percentage the user changed. A successful save closes the form and releases it.
  useUnsavedGuard(open && (comment.trim() !== "" || reported !== opened.reported || approved !== opened.approved));

  // Inputs restart from the latest saved values every time the form is opened (after a save, or if someone else changed the stage).
  function toggle() {
    if (!open) {
      setReported(currentReported);
      setApproved(currentApproved);
      setOpened({ reported: currentReported, approved: currentApproved });
    }
    setOpen(!open);
  }

  async function finish(save: Promise<boolean>) {
    if (await save) {
      setComment("");
      setFieldErr({});
      setOpen(false);
    }
  }

  function submitCommercial() {
    const e: { approved?: string; comment?: string } = {};
    if (approved === currentApproved) e.approved = "Enter a different approved percentage to record an approval.";
    if (!comment.trim()) e.comment = "A reason is required when approved commercial completion changes.";
    if (e.approved || e.comment) return setFieldErr(e);
    setFieldErr({});
    void finish(onCommercial(approved, comment));
  }

  return (
    <Panel>
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-xs font-bold text-indigo-700">{index}</span>
          <p className="truncate text-sm font-semibold text-slate-900">{stage.name}</p>
        </div>
        <Button size="sm" variant={open ? "ghost" : "secondary"} onClick={toggle}>{open ? "Hide" : "Update progress"}</Button>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-4">
        {([
          ["Physical", stage.reportedBps, "sky"],
          ["Commercial approval", stage.approvedBps, "indigo"],
          ["Billed / committed", stage.committedBps, "emerald"],
        ] as const).map(([label, bps, tone]) => (
          <div key={label}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-xs font-medium uppercase tracking-wide text-slate-600">{label}</span>
              <span className={`text-sm font-semibold tabular-nums ${BAR_TEXT[tone]}`}>{formatBps(bps)}</span>
            </div>
            <Meter bps={bps} tone={tone} className="mt-1.5 w-full" />
          </div>
        ))}
      </div>
      {open && (
        <div className="mt-3 space-y-4">
          <Input label="Comment / reason" value={comment} onChange={(e) => { setComment(e.target.value); setFieldErr((f) => ({ ...f, comment: undefined })); }} error={fieldErr.comment} helperText="Optional for physical progress; required for a commercial approval." />
          <div className="space-y-2 rounded-md border border-sky-200 bg-sky-50/40 p-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-sky-800">Report physical progress</p>
            <Input label={`Physical completion (%) — now ${formatBps(stage.reportedBps)}`} value={reported} onChange={(e) => setReported(e.target.value)} inputMode="decimal" />
            <p className="text-xs text-slate-600">Informational. Does not change commercial approval and never creates or changes a claim.</p>
            <Button size="sm" variant="secondary" disabled={disabled || reported === currentReported} onClick={() => { setFieldErr({}); void finish(onPhysical(reported, comment)); }}>Record physical progress</Button>
          </div>
          {canCommercial ? (
            <div className="space-y-2 rounded-md border border-indigo-200 bg-indigo-50/40 p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-indigo-800">Approve commercial progress (Manager)</p>
              <Input label={`Approved commercial completion (%) — now ${formatBps(stage.approvedBps)}, physical ${formatBps(stage.reportedBps)}`} value={approved} onChange={(e) => { setApproved(e.target.value); setFieldErr((f) => ({ ...f, approved: undefined })); }} error={fieldErr.approved} inputMode="decimal" />
              <p className="text-xs text-slate-600">This is the only completion that drives a claim. Recording it creates no claim and sends nothing to Cin7.</p>
              <Button size="sm" disabled={disabled} onClick={submitCommercial}>Approve commercial progress</Button>
            </div>
          ) : perm !== "loading" ? (
            <p className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">Commercial approval is recorded by a Manager.</p>
          ) : null}
        </div>
      )}
      <Feedback k={`stage:${stage.id}`} />
      {stage.history.length > 0 && (
        <details className="mt-3 text-xs text-slate-600">
          <summary className="cursor-pointer py-1.5">Progress history ({stage.history.length})</summary>
          <ul className="mt-2 space-y-1">
            {stage.history.map((h) => (
              <li key={h.id}>
                {h.created_at.slice(0, 16).replace("T", " ")} · {h.recorded_by_email} · physical {formatBps(h.previous_reported_bps ?? 0)}→{formatBps(h.reported_bps)} · approved {formatBps(h.previous_approved_bps ?? 0)}→{formatBps(h.approved_bps)}{h.comment ? ` — ${h.comment}` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Panel>
  );
}
