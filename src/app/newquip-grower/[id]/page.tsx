"use client";

import { DOOR_SIZES, type DoorSize } from "@/newquip/grower/door-sizes";
import { pageContainerClass } from "@/app/PageContainer";
import { incompleteCostingMessage } from "@/newquip/quote/workflow";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useId, useLayoutEffect } from "react";
import { ActionFeedback, useKeyedActions, type FeedbackState } from "@/components/ui/action-feedback";
import { QuoteSkeleton } from "../QuoteSkeleton";
import { announceNavigation } from "@/app/navigation-events";
import { OP } from "@/components/ui/operation-labels";
import { LongRunningStatus } from "@/components/ui/LongRunningStatus";
import { ModuleHeader } from "@/app/ModuleHeader";
import { SOLUTION_BUILDER_MODULE } from "@/app/module-nav";
import { Alert } from "@/components/ui/Alert";
import { BudgetQuotationPanel } from "./BudgetQuotationPanel";
import { displayLabel } from "@/newquip/display-label";
import { PricingStatusSummary } from "./PricingStatusSummary";
import { DEMO_PRESET_QUANTITY_NOTICE, demoPresetQuantityKeys } from "@/newquip/grower/demo-defaults";
import { incompleteEstimateOf } from "@/newquip/grower/incomplete-estimate";
import { Status } from "@/components/ui/Status";
import { PackageOwnConfirmation } from "./PackageOwnConfirmation";
import type { BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Panel, PanelTitle } from "@/components/ui/Panel";
import { CCM_FEEDER_CAPACITY_PIGS } from "@/newquip/grower/rules";
import { buildCustomerSummary } from "@/newquip/grower/customer-summary";
import { handoffFigureNote } from "@/newquip/grower/budget-pricing";
import { READINESS_LABEL, type ReadinessCategory, type ReadinessState } from "@/newquip/grower/readiness";
import { expectedSkuFor } from "@/newquip/grower/quote-bridge";
import { alternativesFor, isCatalogueDefaultItem, bulkConfirmablePackageKeys, packageAutoConfirmable, packageFor, manualSelectionSkusFor, templateRevisionOf, TEMPLATE_REVISION_LEGACY } from "@/newquip/grower/commercial";
import { ROOMS_HELP, VENTILATION_SCOPE_STATUS } from "@/newquip/grower/open-items";
import { QUOTE_TYPE_LABEL, QUOTE_TYPE_NEUTRAL, neutralPriceText, type QuoteType } from "@/newquip/grower/pricing-source";
import { DEMO_DEFAULTS_SOURCE, RECOMMENDED_CONFIG_FILLS, SAMPLE_MEASUREMENTS_FILLS, applyDemoDefaults, applyMeasurementsSample, applyRecommendedConfiguration, hasEntries, hasEquipmentEntries, hasMeasurementEntries } from "@/newquip/grower/demo-defaults";
import type { QuoteDraft } from "@/newquip/grower/draft";
import type { QuoteEvaluation } from "@/newquip/grower/evaluate";
import type { GrowerItemKey, OptionalItemKey, PenningPigSize } from "@/newquip/grower/types";
import {
  approveGrowerQuoteAction, createProjectFromGrowerQuoteAction, getGrowerQuoteAction, getQuotePageBundleAction, previewGrowerDraftAction, returnGrowerQuoteToEstimatorAction, returnGrowerQuoteToRepAction,
  saveGrowerDraftAction, sendGrowerQuoteToEstimatorAction, sendGrowerQuoteUnpricedToEstimatorAction, signOffGrowerQuoteAction, type QuoteView,
} from "../actions";
import { formatSast } from "@/lib/approvals/time";
import { isOptionalItemKey } from "@/newquip/grower/types";
import { blankExclusions, createRecalcLoop } from "@/newquip/grower/preview-draft";
import { buildMarginSheet, previewCostOverrides } from "@/newquip/quote/margin";
import { fmtCents, fmtZar, NumField, TextField } from "../fields";
import { ChargesSection, CollapsibleSection, ExclusionsSection, LineDecisionsTable } from "./RepConfigSections";
import { formatZar } from "@/lib/format-money";
import { MarginPanel } from "./MarginPanel";
import { BuildStamp } from "@/components/BuildStamp";
import { ScheduleChooser } from "./ScheduleChooser";
import { CostPanel } from "./CostPanel";
import { EstimatorPricingPanel } from "./EstimatorPricingPanel";
import { ActivationPanel } from "./ActivationPanel";
import { CostStartPanel, EstimatorPricedList } from "./CostStartPanel";
import { SignoffBlockers, type BlockerItem } from "./SignoffBlockers";
import { EstimatorWorkspace } from "./EstimatorWorkspace";
import { CostVerifyBanner, LegacyCostingDisclosure } from "./CostVerifyBanner";
import { approvalBlockers, buildPricingWorkspace, nextCostVerifyAction, phase2CostNote, phase2CostStatus, phase2CostingReason, selectRuleVersion } from "@/newquip/pricing/estimator";
import { AuditAndApprovalHistory } from "./AuditDetails";
import { BaselineExceptionBlock, BaselineExceptionNote, BaselineExceptionsSummary, UnmappedTypedPriceNote } from "./BaselineExceptionBlock";
import { CustomerPanel } from "./CustomerPanel";
import { Stage1Review } from "./Stage1Review";
import { StepRail, StepPanel } from "@/components/ui/StepRail";
import { useShowAllSteps } from "@/components/ui/use-show-all-steps";
import { nextIncompleteStepId, parseStepParam } from "@/components/ui/step-rail-model";
import { CUSTOMER_FACTS_WAIT_MS, ESTIMATOR_LINE_STATUSES, customerFactsSettled, deriveStage1Steps, fieldErrors, ownedWork, STEP_FIELD_KEYS, NO_CUSTOMER_FACTS, STAGE1_STEP_IDS, STAGE1_STEP_LABEL, type Stage1CustomerFacts, type Stage1StepId } from "@/newquip/quote/stage1-steps";
import { currentStepId, deriveWizard, isPermitted, resolveEntryStep, toRailSteps } from "@/newquip/quote/wizard-contract";
import { costAckKey, deriveStage2Steps, type Stage2Input } from "@/newquip/quote/stage2-steps";
import { commercialReadiness, confirmedAmountChange, deriveFinalReviewChecklist, deriveStage2Wizard, deriveStage3Wizard, estimatorWork, finalReviewBlockText, STAGE2_WIZARD_IDS, STAGE2_WIZARD_LABEL, type Stage2WizardId } from "@/newquip/quote/stage23-wizard";
import { Disclosure, EstimatorResult, FinalReviewChecklist, OwnerTag, RepSubmittedSummary } from "./Stage23Panels";
import { PricingFeedbackNote } from "./PricingFeedbackNote";
import { pricingFeedback } from "@/newquip/pricing/pricing-feedback";
import { IndicativeComparisonPanel } from "./IndicativeComparisonPanel";
import { ManualEvidencePanel } from "./ManualEvidencePanel";
import { EstimatorReturnNotice, RepChangesPanel, returnNoticeText } from "./ReturnNotice";
import { ConfirmationPanel } from "./ConfirmationPanel";
import { UnpricedHandoffPanel } from "./UnpricedHandoffPanel";
import { DeliveryPanel } from "./DeliveryPanel";
import { gateOf, type DeliveryGate } from "./delivery-gate";
import { ApprovalChecklist, AcceptanceStatusBanner, HandoverChecklist } from "./Stage36Guidance";
import { costingAcceptedIncompleteText, deriveApprovalChecklist } from "@/newquip/quote/stage3-approval";
import { deriveStage4Steps, STAGE4_STEP_IDS } from "@/newquip/quote/stage4-steps";
import { deriveAcceptanceBanner } from "@/newquip/quote/stage5-banner";
import { deriveHandoverReadiness } from "@/newquip/quote/stage6-handover";
import { StageNav } from "./StageNav";
import { PhaseStepper } from "./PhaseStepper";
import { PhaseHeader, InlineNext } from "./PhaseHeader";
import { RoleStatusBar } from "./RoleStatusBar";
import { Phase4Steps, type Phase4Item } from "./Phase4Steps";
import { roleWorkflow } from "@/newquip/quote/role-workflow";
import { managerVerifyCounts, managerVerifyText } from "@/newquip/quote/verify-wording";
import { firstCommercialBlocker } from "@/newquip/quote/handover-status";
import { distinctDecisionBlockers } from "@/newquip/quote/decision-blockers";
import type { HandoverView } from "@/newquip/quote/handover-status";
import { phaseWorkflow } from "@/newquip/quote/phase-workflow";
import { activationPreview } from "@/newquip/quote/estimator-workspace";
import { nextActionText, phase1State, phase3State, phaseBadge, supportingDetailLabel, totalCaption } from "./phase-ux-model";
import { navPresentation } from "@/newquip/quote/stage-nav-model";
import { phaseOfStage, phaseViews } from "@/newquip/quote/phases";
import { ReadOnlyPhase1 } from "./ReadOnlyPhase1";
import { ManagerDecision, SupportingDetail } from "./ManagerDecision";
import { acceptanceTile } from "./HandoverOverview";
import { EstimatorSection } from "./EstimatorSection";
import { rand, randCents } from "./phase-ux-format";
import { OPTIONAL_NAMES } from "./Stage23Panels";
import { HandoverResult } from "./HandoverResult";
import { demoSwitchAvailableAction, selectDemoIdentityAction } from "@/app/demo-mode/actions";
import { describeAmountChanges, type AmountChange } from "@/newquip/quote/handover";
import { AcceptancePanel } from "./AcceptancePanel";
import { HandoverNotReady } from "./HandoverSections";
import { handoverReadiness as firstUnmetPrerequisite } from "@/newquip/quote/handover-readiness";
import { CommercialReadinessPanel } from "./CommercialReadinessPanel";
import { computeStages, currentStage, parseStage, type CommercialState, type StageId } from "@/newquip/quote/stages";
import { getQuoteDeliveryAction, type DeliveryView } from "../delivery-actions";
import { gateKeyOf, seedFresh, seedIfBound, seedKeyOf, takeOpeningRead, type BundleSeed, type OpeningReads, type TakeOpeningRead } from "./bundle-seed";
import { ScopePanel } from "./ScopePanel";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { ApprovalHistory } from "@/components/ApprovalHistory";
import { getDocumentApprovalAction } from "@/app/approvals/actions";
import { DisabledReason } from "@/components/ApprovalDisabledReason";
import { PenningScopePanel } from "./PenningScopePanel";
import { TemplateRevisionPanel } from "./TemplateRevisionPanel";
import { penningScope } from "@/newquip/grower/penning";
import { resolveScheduleChoice, type ScheduleChoice } from "@/newquip/quote/billing-schedule";

// NewQuip Grower quote editor, in six stages: 1 Configuration → 2 Costing & Estimator Review → 3 Manager Approval → 4 Customer Quotation → 5 Customer Acceptance → 6 Project Handover.
// The stage is a PRESENTATION derived from the quotation's existing state and immutable records (see src/newquip/quote/stages.ts); every action is still authorised on the server.
// (Original note:) The browser holds only the
// editable DRAFT; every number shown comes from the server's evaluateDraft(), and approval re-evaluates on the server again.

const READY_TONE: Record<ReadinessState, BadgeTone> = { DRAFT: "neutral", BLOCKED: "danger", READY: "success" };
const CAT_LABEL: Record<ReadinessCategory, string> = {
  autoCalculated: "Auto-calculated", suggestedDefault: "Suggested / default", estimatorInputs: "Estimator inputs", overrides: "Overrides",
  warnings: "Warnings", missingMappings: "Missing product mappings", supplierQuoteRequired: "Supplier quote required", pricingExceptions: "Pricing exceptions",
};
const CAT_TONE: Record<ReadinessCategory, BadgeTone> = {
  autoCalculated: "success", suggestedDefault: "info", estimatorInputs: "neutral", overrides: "warning", warnings: "warning",
  missingMappings: "danger", supplierQuoteRequired: "danger", pricingExceptions: "warning",
};
const PIG_SIZE_LABEL: Record<PenningPigSize, string> = { SMALL: `Small — ${formatZar(1300)} / rm`, MEDIUM: `Medium — ${formatZar(1500)} / rm`, LARGE: `Large — ${formatZar(2200)} / rm` };
const OPTIONAL_LABELS: Record<OptionalItemKey, string> = {
  controller: "Thomas-CL1 controller", silo_weighing: "Silo weighing", control_panel: "Control panel", emergency_windows: "Emergency windows",
  pad_cooling: "Pad cooling", cone_fans: "Cone fans", manure_plug: "Manure plugs",
};
const PRODUCT_CHANGE_REFUSED = "This change needs an Estimator to confirm the new product. Ask the Estimator to open this quotation (Stage 2, step 1) - they can confirm it for you - or undo the change.";
// The full message is shown ONCE (at the control); everywhere else only this short reference, so the screen never repeats it.
/** JSON with sorted keys, so two drafts that differ only in key order compare equal. */
const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const PRODUCT_CHANGE_SHORT = "1 change needs an Estimator - see Equipment (step 3).";
const PRODUCT_CHANGE_NOTE = "Changing this needs an Estimator to confirm the product afterwards.";

/** The existing replace-confirmation pattern for the contextual samples: says what is replaced and that nothing is saved. */
function SampleConfirm({ what, onYes, onNo }: { what: string; onYes: () => void; onNo: () => void }) {
  return (
    <div role="alert" className="mt-3 flex max-w-4xl flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="sample-confirm">
      <span>This replaces {what} you have already entered in this draft. Nothing is saved until you press Save draft.</span>
      <Button size="sm" className="min-h-11" onClick={onYes}>Replace values</Button>
      <Button size="sm" variant="secondary" className="min-h-11" onClick={onNo}>Cancel</Button>
    </div>
  );
}

export default function QuoteEditorPage() {
  const { id } = useParams<{ id: string }>();
  const [view, setView] = useState<QuoteView | null>(null);
  const [draft, setDraft] = useState<QuoteDraft | null>(null);
  const [ev, setEv] = useState<QuoteEvaluation | null>(null);
  const [dirty, setDirty] = useState(false);
  const [cardSlot, setCardSlot] = useState<HTMLElement | null>(null); // where the handover readiness card is shown: directly under the header
  const [readinessTick, setReadinessTick] = useState(0); // bumped when Commercial readiness is approved: the handover panel re-reads its blockers
  useUnsavedGuard(dirty); // the editor already tracks unsaved edits; saving or reloading from the server clears it
  // The Estimator workspace's editors hold their own typed values until a save succeeds. This is deliberately NOT `dirty` (that would make the workspace's own draft saves refuse); it guards the page's other buttons and links.
  const [wsDirty, setWsDirty] = useState(false);
  useUnsavedGuard(wsDirty, "You have unsaved changes in the Estimator workspace editor. If you leave now they are lost.");
  useEffect(() => {
    if (!wsDirty) return;
    const onBtn = (e: MouseEvent) => { // a BUTTON outside the workspace (sign-off, return, stage navigation): links are already covered by the guard above
      const el = e.target instanceof Element ? e.target.closest("button") : null;
      if (!el || e.defaultPrevented || (el.closest('[data-testid="estimator-workspace"]') && !el.closest('[data-testid="phase-stepper"], [data-testid="stage-nav"]')) || el.closest('[data-testid="cost-form-panel"], [data-testid="cost-queue"]')) return; // the first-cost form and queue guard themselves (Save is not "leaving") // the phase navigation now sits in the workspace header but still LEAVES the stage
      if (!window.confirm("You have unsaved changes in the Estimator workspace editor. If you leave now they are lost.")) { e.preventDefault(); e.stopPropagation(); }
    };
    document.addEventListener("click", onBtn, true);
    return () => document.removeEventListener("click", onBtn, true);
  }, [wsDirty]);
  // The draft the displayed figures were last calculated for, and the draft a failed recalculation belongs to: no synchronous state juggling in the effect.
  const [previewedFor, setPreviewedFor] = useState<QuoteDraft | null>(null);
  const [failedFor, setFailedFor] = useState<{ draft: QuoteDraft; message: string } | null>(null);
  const recalculating = dirty && !!draft && previewedFor !== draft && failedFor?.draft !== draft;
  const previewFailure = dirty && failedFor && failedFor.draft === draft ? failedFor.message : null;
  const blankExclusionKeys = draft ? blankExclusions(draft) : [];
  const incompleteOverrides = draft ? Object.keys(previewCostOverrides(draft.estimator.costOverrides).errors).length > 0 : false;
  const [scheduleChoice, setScheduleChoice] = useState<ScheduleChoice | undefined>(undefined);
  const [gate, setGate] = useState<DeliveryGate>({ requires: false, accepted: false, status: null, hasDocument: false });
  const search = useSearchParams();
  const uid = useId();
  // The commercial status is read in a second request. Until it has been read once the stages that depend on it show "Loading" (never a guess from the empty defaults above).
  const [gateReady, setGateReady] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);
  const [gateTry, setGateTry] = useState(0);
  const [picked, setPicked] = useState<StageId | null>(() => parseStage(search.get("stage")));
  // Where the user landed. The viewed stage is `picked ?? landing ?? here`: once the quote has loaded the view stays where the user is, so recalculating readiness (Load Demo
  // Defaults, any edit that makes the quote READY) can never move it. Only an authoritative workflow change (state, revision, project link, delivery status) clears it.
  const [landing, setLanding] = useState<StageId | null>(null);
  const gateSig = useRef<string | null>(null);
  // The commercial status as the panels and the delivery read report it. A CHANGED signature (issued / sent / answered / verified) is a real workflow transition: the view follows
  // the quotation to its new current stage. The first read never moves it. Stable identity: the panels list `onGate` in their effect dependencies.
  const noteGateSig = useCallback((sig: string) => {
    if (gateSig.current !== null && gateSig.current !== sig) { setPicked(null); setLanding(null); }
    gateSig.current = sig;
  }, []);
  const applyGate = useCallback((g: DeliveryGate) => { noteGateSig(`${g.status}|${g.hasDocument}|${g.linkState}`); setGate((prev) => ({ ...g, blocked: g.blocked ?? prev.blocked })); }, [noteGateSig]);
  // Stage 1 steps: navigation and guidance only (completion is derived from data, never from a visit). The customer facts are lifted from the CustomerPanel that already loads them.
  // The wizard (wizard-contract.ts) decides which Stage 1 step is open. `reqStep` is what the viewer asked for (the address bar's ?step= at load, then their own navigation); the ENTRY step is resolved ONCE,
  // after the customer facts have settled, and latched (`entry`) so nothing moves the viewer afterwards. A requested step that is not permitted (locked) is clamped.
  const [reqStep, setReqStep] = useState<Stage1StepId | null>(() => { const st = parseStage(search.get("stage")); const raw = search.get("step"); return st === 2 || st === 4 || raw == null ? null : STAGE1_STEP_IDS[parseStepParam(raw, STAGE1_STEP_IDS.length) - 1]; });
  const [entry, setEntry] = useState<Stage1StepId | null>(null);
  const [urlSync, setUrlSync] = useState<Stage1StepId | null>(null);
  // Safety net: if the customer details never report (a hung request), the wizard stops waiting after 10 s instead of showing its loading shell forever.
  const [factsGiveUp, setFactsGiveUp] = useState(false);
  // The waits start when the quotation has LOADED (that is when the customer details are first asked for), not at mount: a slow quotation read must not use up the wait before the customer panel even exists.
  const quoteLoaded = view !== null;
  useEffect(() => { if (!quoteLoaded) return; const t = setTimeout(() => setFactsGiveUp(true), CUSTOMER_FACTS_WAIT_MS); return () => clearTimeout(t); }, [quoteLoaded]);
  // A step chosen because the wait ran out (the customer details had NOT reported) is provisional: the Customer step then looks incomplete only because nothing is known yet. The first time the details do report,
  // and only if the viewer has not chosen a step or started an edit, the step is worked out again once, so a slow read never leaves a returned quotation stuck on Customer.
  const [entryProvisional, setEntryProvisional] = useState(false);
  // Keyboard: when the wizard has opened (entry resolved) and nothing has focus yet (e.g. arriving from "New quote"), move focus to the step heading instead of leaving it on <body>.
  useEffect(() => { if (!entry) return; if (document.activeElement && document.activeElement !== document.body) return; document.querySelector<HTMLElement>("[data-step-panel]:not([hidden]) h2")?.focus({ preventScroll: true }); }, /* focus without scrolling: the header and the status strip stay in the first screen */ [entry]);
  useEffect(() => { if (!urlSync) return; try { const u = new URL(window.location.href); u.searchParams.set("step", String(STAGE1_STEP_IDS.indexOf(urlSync) + 1)); window.history.replaceState(null, "", u.toString()); } catch { /* the address bar is a convenience */ } }, [urlSync]);
  // A RETURNED quotation (Rep draft, revision > 1): read the existing approval history ONCE, lazily and without blocking anything, to show the latest return reason inline. Unavailable or slow = the
  // banner keeps its fixed text. (No new action; the same read the Approval history disclosure makes.)
  const [bundleVerifyCounts, setBundleVerifyCounts] = useState<{ required: number; optional: number } | null>(null); // the Manager's required-verification sentence from the opening bundle, so every stage says the same thing as the Cost & Verify screen
  const [bundleHandover, setBundleHandover] = useState<HandoverView | undefined>(undefined); // the opening bundle's blockers: the status strip reads them at any stage until the delivery panel reports its own
  const [returnInfo, setReturnInfo] = useState<{ by: string; at: string; reason: string } | null>(null);
  // "none" = the history was read and holds no RETURN with a reason (the request was withdrawn / superseded instead, e.g. an Estimator price edit changed the total); "unavailable" = it could not be read.
  const [returnRead, setReturnRead] = useState<"pending" | "none" | "unavailable">("pending");
  const returnedLoaded = view?.quote.state === "REP_DRAFT" && (view?.quote.revision ?? 1) > 1;
  // Server QuoteView.returnInfo (D5), a return TO THE REP: shown directly and the lazy history read below is skipped. A return to the Estimator is not the Rep's banner.
  const serverReturn = view?.returnInfo && view.returnInfo.destination === "REP" ? view.returnInfo : null;
  const persistedReturn = serverReturn ? { by: serverReturn.byEmail ?? "the Estimator/Manager", at: serverReturn.at, reason: serverReturn.reason } : null;
  useEffect(() => {
    if (!returnedLoaded || persistedReturn) return;
    let live = true;
    void getDocumentApprovalAction("QUOTE", id).then((r) => {
      if (!live) return;
      if (!r.ok || !r.data?.available) { setReturnRead("unavailable"); return; }
      const ev1 = [...r.data.history].reverse().find((e) => (e.action === "RETURN" || e.to_status === "RETURNED") && !!e.reason?.trim());
      if (ev1) setReturnInfo({ by: ev1.actor_name ?? ev1.actor_email, at: ev1.created_at, reason: ev1.reason!.trim() }); else setReturnRead("none");
    }).catch(() => { if (live) setReturnRead("unavailable"); });
    return () => { live = false; };
  }, [id, returnedLoaded, persistedReturn]);
  // Stage 2 (the Estimator's wizard) SHARES the "Show all steps" preference (one setting for the builder, one storage key). `req2No` is what the viewer asked for: the address bar's ?step= at load (a 1-based
  // number among the steps THIS viewer has), then their own navigation. The entry step is resolved ONCE (`entry2`) and latched, as for Stage 1.
  const [req2No, setReq2No] = useState<number | null>(() => (parseStage(search.get("stage")) === 2 && search.get("step") != null ? parseStepParam(search.get("step"), 99) : null));
  const [entry2, setEntry2] = useState<Stage2WizardId | null>(null);
  // Stage 4 (Customer Quotation) has two steps, with the same shared preference.
  const [step4No] = useState<number>(() => (parseStage(search.get("stage")) === 4 ? parseStepParam(search.get("step"), STAGE4_STEP_IDS.length) : 1));
  // "Mark reviewed & continue" on Cost & margin: a CLIENT-LOCAL acknowledgement, never stored and never a sign-off. It holds a key built from the version it was given on; any change makes it stale.
  const [costAck, setCostAck] = useState<string | null>(null);
  const [ackFor, setAckFor] = useState<string | null>(null); // which acknowledgement may be announced; cleared after a few seconds and when the step changes
  useEffect(() => { if (!ackFor) return; const t = setTimeout(() => setAckFor(null), 6000); return () => clearTimeout(t); }, [ackFor]);
  const [showAllPref, setShowAllPref] = useShowAllSteps("nq-builder-show-all");
  const [legacyOpen, setLegacyOpen] = useState(false); // the explicit, explained way to the older Estimator costing panel (never the default)
  const [factsGiveUpLong, setFactsGiveUpLong] = useState(false);
  useEffect(() => { if (!quoteLoaded) return; const t = setTimeout(() => setFactsGiveUpLong(true), 3 * CUSTOMER_FACTS_WAIT_MS); return () => clearTimeout(t); }, [quoteLoaded]);
  const [allOverride, setAllOverride] = useState(false); // a returned Rep quotation opens on the active step even if Show all steps is remembered; this per-visit choice can still open them all
  // The sticky Stage 2 step bar must never hide the element a focus move scrolls to.
  useEffect(() => { const el = document.documentElement; const prev = el.style.scrollPaddingBottom; el.style.scrollPaddingBottom = "7rem"; return () => { el.style.scrollPaddingBottom = prev; }; }, []);
  const [customerFacts, setCustomerFacts] = useState<Stage1CustomerFacts>(NO_CUSTOMER_FACTS);
  const onCustomerFacts = (f: Stage1CustomerFacts) => setCustomerFacts((p) => (p.loaded === f.loaded && p.available === f.available && p.hasSnapshot === f.hasSnapshot && p.hasContact === f.hasContact && p.contactName === f.contactName && p.loadError === f.loadError ? p : f));
  const [error, setError] = useState<string | null>(null);
  const [confirmDemo, setConfirmDemo] = useState(false);
  const [demoLoaded, setDemoLoaded] = useState<string[] | null>(null);
  // Contextual samples (UX-006i1): which sample is waiting for the viewer to confirm replacing values, and the last one loaded (announced once).
  const [confirmSample, setConfirmSample] = useState<"measurements" | "recommended" | null>(null);
  const [sampleNote, setSampleNote] = useState<string | null>(null);
  // Inline validation is shown only for a field the viewer has touched (blurred) or whose step they have left: a fresh blank form does not shout.
  const [effectInfo, setEffectInfo] = useState<QuoteView["confirmationEffect"] | null>(null); // what the last save did to the customer's confirmation (S1b), when the server reported it
  // Set when a save by someone who is NOT the Rep changed a customer-facing amount and so returned the quotation to the Rep: the viewer then sees a result screen, never the Rep's own steps.
  const [handover, setHandover] = useState<{ previousCents: number | null; newCents: number | null; changes: AmountChange[] } | null>(null);
  // POC Presentation Mode: set when the Manager's one-click approval succeeded, so the presenter continues as the Rep (next responsible role) on the SAME quotation.
  const [pocContinue, setPocContinue] = useState(false);
  const [autoPending, setAutoPending] = useState<string[]>([]); // neutral "price pending" wording from the last save's automatic pricing (never a cost, rate, freight or margin)
  const [mapRefused, setMapRefused] = useState(false); // the last Save was refused because the Rep changed a product-affecting control
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const touch = (...keys: string[]) => setTouched((p) => (keys.every((k) => p.has(k)) ? p : new Set([...p, ...keys])));
  // UAT-025: every action reports beside its own control (never in a banner above a long page) and ignores a second click while it is in flight.
  const acts = useKeyedActions();
  const isWorking = acts.anyPending;
  const [returnReason, setReturnReason] = useState("");
  // ONE recalculation in flight at a time (server actions run serially and a round trip is slow): edits made meanwhile collapse into a single follow-up for the newest draft.
  const [loop] = useState(() => createRecalcLoop<QuoteDraft, Awaited<ReturnType<typeof previewGrowerDraftAction>>>((d) => previewGrowerDraftAction(d), {
    onResult: (d, r) => { if (r.ok && r.data) { setEv(r.data); setPreviewedFor(d); setFailedFor(null); } else setFailedFor({ draft: d, message: r.error ?? "The live recalculation failed." }); },
    onError: (d, e) => setFailedFor({ draft: d, message: e instanceof Error ? e.message : "The live recalculation failed." }),
  }));

  // A changed workflow state / revision / project link is a real transition: let the view follow the quotation to its new current stage. `workflow` = the result of a workflow
  // action (act()): a withdrawn Estimator sign-off (e.g. the Manager returning it to the Estimator, same state and revision) counts too. A draft or readiness change never does,
  // and neither does the user's own Save (workflow false).
  function followTransition(v: QuoteView, workflow: boolean) {
    if (!view) return;
    const signed = (x: QuoteView["quote"]) => !!x.estimator_signoff_hash && x.estimator_signoff_hash === x.draft_hash;
    if (v.quote.state !== view.quote.state || v.quote.revision !== view.quote.revision || v.quote.project_id !== view.quote.project_id || (workflow && signed(view.quote) && !signed(v.quote))) { setPicked(null); setLanding(null); }
  }
  function adopt(v: QuoteView, workflow = false) {
    followTransition(v, workflow);
    if (workflow && v.poc && view?.quote.state === "ESTIMATOR_REVIEW" && v.quote.state === "MANAGER_APPROVED_FINAL") setPocContinue(true); // POC: after the Manager's approval the presenter continues as the Rep
    if (view && v.confirmationEffect?.confirmationCleared && v.quote.state === "REP_DRAFT" && !v.viewer.roles.includes("rep")) {
      setHandover({ previousCents: v.confirmationEffect.previousCents ?? null, newCents: v.confirmationEffect.newCents ?? null, changes: describeAmountChanges(view.quote.draft, v.quote.draft) });
    }
    setEffectInfo(v.confirmationEffect ?? null);
    setAutoPending(v.autoPricing?.pending ?? []);
    setView(v);
    setDraft(v.quote.draft);
    setEv(v.evaluation);
    setDirty(false);
    loop.cancel(); setPreviewedFor(null); setFailedFor(null); // the server's figures replace any preview still on its way
  }
  useEffect(() => {
    if (!pocContinue) return;
    void (async () => {
      if (!(await demoSwitchAvailableAction().catch(() => false))) return;
      const r = await selectDemoIdentityAction("rep");
      if (r.ok) { announceNavigation(); window.location.replace(window.location.pathname); } // same path (same quotation); opens at the Rep's next stage (customer quotation)
    })();
  }, [pocContinue]);
  // ONE call reads the quotation and, once approved, its delivery status and issued documents (server actions queue one after another and each pays the authorisation chain, so the
  // separate reads added up to ~20 s). The delivery / documents parts seed the gate below and the Stage 4 / 5 panels; a part that failed is simply not seeded, so it is read the old way.
  const bundleSeed = useRef<BundleSeed | null>(null); // read only by the gate effect below
  const [panelSeed, setPanelSeed] = useState<BundleSeed | null>(null); // handed to the Stage 4 / 5 panels (they report back when they have used it)
  const dropPanelSeed = useCallback(() => setPanelSeed(null), []);
  const openingReads = useRef<OpeningReads | null>(null); // the customer and Budget reads of the opening bundle: each panel takes its own, once (see takeOpeningRead)
  const currentSeedKey = useRef("");
  const takeOpening: TakeOpeningRead = useCallback((part, consumer) => takeOpeningRead(openingReads.current, currentSeedKey.current, part, consumer), []);
  useEffect(() => {
    const requestedAt = Date.now(); // input from here on (not only after the answer arrives) ends the opening reads: a change made while the bundle was in flight must never be answered by it
    getQuotePageBundleAction(id).then((r) => {
      if (!(r.ok && r.data)) { setError(r.error ?? "Unknown error"); return; }
      const b = r.data, qq = b.quote.quote;
      if (b.delivery || b.documents) { const seed: BundleSeed = { key: seedKeyOf(qq, b.quote.viewer), at: Date.now(), readAt: b.readAt, delivery: b.delivery, documents: b.documents, gateUsed: false }; bundleSeed.current = seed; setPanelSeed(seed); }
      if (b.customer || b.budget || b.readiness || b.pricing) openingReads.current = { key: seedKeyOf(qq, b.quote.viewer), at: requestedAt, readAt: b.readAt, customer: b.customer, budget: b.budget, readiness: b.readiness, pricing: b.pricing };
      setBundleVerifyCounts(b.pricing?.ok && b.pricing.data ? managerVerifyCounts(b.pricing.data.verification.canReview, b.pricing.data.verification.verifiableSkus, b.pricing.data.view.rows) : null);
      setBundleHandover(b.documents?.ok ? b.documents.data?.handover : undefined);
      adopt(b.quote); setError(null);
    }).catch(() => setError("Unknown error"));
  }, [id]);

  // The commercial status (documents / sends / customer responses) feeds the stage navigation, wherever the user is looking.
  const finalNow = view?.quote.state === "MANAGER_APPROVED_FINAL";
  const gateKey = view ? gateKeyOf(view.quote) : "::";
  const seedKey = view ? seedKeyOf(view.quote, view.viewer) : ""; // the quotation version AND viewer a seed must have been read for
  useLayoutEffect(() => { currentSeedKey.current = seedKey; }); // layout effects of this page run BEFORE its children's effects, so a panel mounting in this commit sees the key of what it is rendered for
  useEffect(() => {
    if (!finalNow) return;
    let live = true;
    const settle = (r: { ok: boolean; error?: string; data?: DeliveryView }) => {
      if (!live) return;
      if (!r.ok) { setGateError(r.error ?? "The quotation's delivery status could not be loaded."); return; }
      setGateError(null);
      if (r.data?.available) applyGate(gateOf(r.data));
      else noteGateSig("unavailable");
      setGateReady(true); // read (an unavailable feature before migration 0115 is a legitimate, settled answer)
    };
    // The opening bundle already read this exact version of the quotation: use its delivery part once (never after a retry, a change, or a minute; a part that failed is read again, the old way).
    const seed = seedIfBound(bundleSeed.current, seedKey);
    if (seed && seed.delivery?.ok && !seed.gateUsed && gateTry === 0 && seedFresh(seed)) { seed.gateUsed = true; settle(seed.delivery); return () => { live = false; }; }
    void getQuoteDeliveryAction(id).then(settle).catch(() => { if (live) setGateError("The quotation's delivery status could not be loaded."); });
    return () => { live = false; };
  }, [id, finalNow, gateKey, seedKey, gateTry, applyGate, noteGateSig]);

  // Live recalculation (writes nothing): the same server engine as Save, on the unsaved draft, after a short pause in typing.
  useEffect(() => {
    if (!draft || !dirty) return;
    const t = setTimeout(() => loop.request(draft), 300);
    return () => clearTimeout(t);
  }, [draft, dirty, loop]);

  // A ?step= beyond this viewer's steps (a viewer without cost visibility has two) is shown as the entry step and dropped from the address bar once the viewer is known.
  const viewerCommercials = view?.viewer.canViewCommercials;
  useEffect(() => {
    if (viewerCommercials === undefined || req2No === null) return;
    const count = viewerCommercials ? STAGE2_WIZARD_IDS.length : 2;
    if (req2No >= 1 && req2No <= count) return;
    try { const u = new URL(window.location.href); if (u.searchParams.get("stage") === "2" && u.searchParams.has("step")) { u.search = new URLSearchParams([...u.searchParams].filter(([k]) => k !== "step")).toString(); window.history.replaceState(null, "", u.toString()); } } catch { /* the address bar is a convenience */ }
  }, [viewerCommercials, req2No]);

  if (!view || !draft || !ev) {
    return (
      <main className={pageContainerClass("data")}>
        <ModuleHeader variant="workspace" module={SOLUTION_BUILDER_MODULE}>Grower quote</ModuleHeader>
        {error ? <div className="mt-6"><Alert tone="danger">{error}</Alert></div> : <QuoteSkeleton />}
      </main>
    );
  }

  const q = view.quote;
  const roles = new Set(view.viewer.roles);
  const final = q.state === "MANAGER_APPROVED_FINAL";
  const editable = !final && (roles.has("rep") || roles.has("estimator"));
  const budget = ev.budget;
  const rd = ev.readiness;
  // Why each important button is disabled, in words (presentation only; the server re-checks every action).
  const saveWhy = isWorking ? "Another action is in progress. Please wait."
    : !editable ? (final ? "The accepted quote is read-only." : "Only a Rep or Estimator can edit and save this quotation.")
    : blankExclusionKeys.length > 0 ? "Give every excluded item a reason or remove it before saving."
    : incompleteOverrides ? "Finish or remove the incomplete cost override before saving."
    : !dirty ? "Nothing to save: there are no unsaved changes." : undefined;
  const signoffWhy = isWorking ? "Another action is in progress. Please wait." : !roles.has("estimator") ? "Only an Estimator can sign off this quote." : rd.state !== "READY" ? "The quote must be READY (no outstanding readiness items) before it can be signed off." : undefined;
  // ONE margin story for a viewer with cost visibility, from data already held (the same sheet the Margin panel shows): when the project cost is incomplete the margin number is an INDICATIVE price-list-basis figure and says so.
  const marginInfo = (() => {
    if (!view.viewer.canViewCommercials || !budget) return null;
    try {
      const sheet = final ? q.accepted_baseline?.internalMargin : buildMarginSheet(budget, previewCostOverrides(draft.estimator.costOverrides).usable);
      if (!sheet) return null;
      // Lines the Estimator prices by design (M75, penning, a resolved manual price) have no supplier cost and are exempt from the costing gate: they keep the margin INDICATIVE but are not "missing cost".
      const byDesign = new Set(budget.lines.filter((b) => b.pricedBy === "estimator_input" || b.pricedBy === "penning_rate" || b.pricedBy === "estimator_resolution" || b.pricedBy === "budget_rate").map((b) => b.label));
      const gaps = sheet.project.missingCostLines;
      return { incomplete: sheet.project.incomplete, projectCostCents: sheet.project.costCents, projectMarginPct: sheet.project.marginPct, missing: gaps.filter((l) => !byDesign.has(l)).length, exempt: gaps.filter((l) => byDesign.has(l)) };
    } catch { return null; }
  })();
  const marginIncomplete = !!marginInfo?.incomplete;
  // ONE margin measure on the summary, Totals and Manager approval: the margin sheet's costed-scope margin (it includes the audited cost overrides and leaves out services that carry no cost). The line-level price-list pool in budget.totals is kept only as the fallback when no sheet is available.
  const shownMargin = marginInfo && !marginInfo.incomplete && marginInfo.projectCostCents != null && marginInfo.projectMarginPct != null ? { cost: marginInfo.projectCostCents / 100, pct: marginInfo.projectMarginPct, sheet: true } : budget ? { cost: budget.totals.estimatedCost, pct: budget.totals.overallMarginPct, sheet: false } : null;
  const fmtPctShown = shownMargin?.pct == null ? "N/A" : `${shownMargin.sheet ? shownMargin.pct.toFixed(2) : shownMargin.pct.toFixed(1)}%`;
  const marginLabel = marginIncomplete ? "Indicative margin (price-list basis)" : "Margin (costed scope)";
  // The SERVER's costing verdict (QuoteView.costing; cost-entitled callers only). Falls back to the margin sheet's count when the server did not send it.
  const costingSrv = view.costing ?? null;
  const poc = view.poc === true; // POC Presentation Mode quotation: no cost / mapping diagnostics or exception forms (the server records the POC exceptions itself)
  // NQ-008B Phase 2: when supplier pricing is ON for this quotation, the costing story is told from ITS state (derived from data already loaded; no server call). The legacy Cin7 cost capture, cost overrides and
  // price-list margin sheet are not what prices it, so their "no supplier cost selected" wording must not describe it. A quotation without Phase 2 pricing is untouched (p2Status is null).
  const p2Roles = (() => { const sel = selectRuleVersion(draft.estimator.pricing?.ruleVersionId ?? null); return sel.ok ? [...sel.rules.costReview.reviewerRoles] : ["manager"]; })();
  const p2Status = (() => {
    if (poc || !view.viewer.canViewCommercials || !draft.estimator.pricing?.enabled) return null;
    try { return phase2CostStatus(buildPricingWorkspace({ quoteType: draft.quoteType, pricing: draft.estimator.pricing, budget, originalTotalCents: null, originalCapturedAt: null }), p2Roles); } catch { return null; }
  })();
  const costingIncomplete = poc ? false : costingSrv ? !costingSrv.complete : p2Status ? !p2Status.complete : (marginInfo?.missing ?? 0) > 0;
  const costingReason = p2Status && costingIncomplete ? phase2CostingReason(p2Status, costingSrv?.reason) : (costingSrv?.reason ?? null);
  const costPanelRoles = { estimator: roles.has("estimator") && !final, manager: roles.has("manager") && !final }; // the legacy CostPanel offers each control only to the role the server accepts
  const costMissingShown = p2Status ? 0 : (marginInfo?.missing ?? 0); // the legacy margin sheet's per-line "no cost" count describes the Cin7 capture, not Phase 2 supplier pricing
  const marginNote = marginIncomplete ? (marginInfo!.missing > 0 ? `project margin not available: ${marginInfo!.missing} line${marginInfo!.missing === 1 ? " has" : "s have"} no cost` : marginInfo!.exempt.length > 0 ? `margin is indicative: ${marginInfo!.exempt.length} line${marginInfo!.exempt.length === 1 ? " is" : "s are"} Estimator-priced (no supplier cost by design)` : "margin is indicative (price-list basis)") : null;
  // "Approve" is described by whichever of the existing messages currently applies (each is already on the page, so nothing is duplicated). Role/process wording only.
  const approveSignoffMissing = q?.state === "ESTIMATOR_REVIEW" && !q.estimator_signoff_hash;
  const approveCostingOpen = q.state === "ESTIMATOR_REVIEW" && costingSrv != null && !costingSrv.complete;
  const approveNotReady = q.state === "ESTIMATOR_REVIEW" && (rd.state !== "READY" || approveCostingOpen);
  const approveSignoffStale = q?.state === "ESTIMATOR_REVIEW" && !!q.estimator_signoff_hash && q.estimator_signoff_hash !== q.draft_hash;
  const approveDescribedBy = [isWorking && `${uid}-approve-busy`, !roles.has("manager") && `${uid}-approve-role`, approveNotReady && `${uid}-approve-notready`, approveSignoffMissing && `${uid}-approve-signoff`, approveSignoffStale && `${uid}-approve-stale`, dirty && `${uid}-approve-dirty`].filter(Boolean).join(" ") || undefined;
  const bxRequired = !!view?.baselineException?.baselineExceptionRequired;
  const bxBlocking = view?.baselineException?.blocking ?? []; // D-19: unmapped products no exception can cover
  // ONE list of what blocks the Manager's plain Approve (the button below is disabled from it and so is the Cost & Verify banner): they can never disagree.
  const approveBlockers = approvalBlockers({ signoff: !q.estimator_signoff_hash ? "none" : q.estimator_signoff_hash === q.draft_hash ? "current" : "stale", dirty, notReadyReasons: rd.state !== "READY" ? rd.reasons : null, costingOpen: approveCostingOpen && costingSrv != null, costingReason: costingSrv?.reason ?? null,
    baselineExceptionRequired: bxRequired, baselineExceptionItems: (view?.baselineException?.items ?? []).map((x) => x.label), blockingLabels: bxBlocking.map((b) => b.label) });
  const returnWhy = isWorking ? "Another action is in progress. Please wait." : !returnReason.trim() ? "Enter the reason for returning it to enable this." : undefined;
  // The same rounding the server uses for the saved total (quote-store totalCents), so the Stage 3 checklist compares like with like; unsaved edits are covered by its own row.
  // UX-006 S1a: the amount the Rep confirms is the SERVER's indicative total (subtotalExTax, the same figure quote-store's indicativeTotalCents uses) even while Estimator-owned lines are still open.
  const totalCents = budget ? Math.round(budget.totals.subtotalExTax * 100) : null;
  // REP_CONFIGURATION_READY (readiness-concepts.ts, derived from the server's repReasons): everything only a Rep can supply is complete. Estimator-owned items never make the Rep wait.
  const repReady = rd.repReasons.length === 0;
  const awaitingLines = (budget?.lines ?? []).filter((b) => ESTIMATOR_LINE_STATUSES.has(b.status)).length;
  const awaitingPrices = (budget?.lines ?? []).filter((b) => b.status === "not_in_price_source" || b.status === "supplier_quote_required").length;
  const awaiting = { choices: awaitingLines - awaitingPrices, prices: awaitingPrices, lines: awaitingLines };
  const totalIndicative = awaitingLines > 0 || !!budget?.incomplete;

  // One-click demonstration quotation: replaces the inputs of THIS editable draft only (not saved, nothing created, approved or sent).
  function loadDemo() {
    const r = applyDemoDefaults(draft!);
    r.draft = { ...r.draft, quoteType: draft!.quoteType }; // the demonstration never changes a quotation's pricing basis: new quotations are Project priced, saved ones keep theirs
    setDraft(r.draft); setDirty(true); setConfirmDemo(false); setDemoLoaded(r.replaced); setError(null);
  }
  // Contextual samples fill ONE step of this draft (unsaved) and never call a server action but the page's own live preview. The active step is untouched (nothing here changes `reqStep`).
  function runSample(kind: "measurements" | "recommended") {
    const r = kind === "measurements" ? applyMeasurementsSample(draft!) : applyRecommendedConfiguration(draft!);
    setDraft(r.draft); setDirty(true); setConfirmSample(null); setError(null);
    setSampleNote(kind === "measurements" ? (r.replaced ? "Sample measurements loaded into this draft." : "The measurements already matched the sample; nothing changed.") : (r.replaced ? "Recommended configuration loaded: selections, optional equipment, quantities and overrides were replaced and exclusions cleared; measurements, charges, product choices and prices were kept." : "The configuration already matched the recommendation; nothing changed."));
  }
  const askSample = (kind: "measurements" | "recommended") => ((kind === "measurements" ? hasMeasurementEntries(draft!) : hasEquipmentEntries(draft!)) ? setConfirmSample(kind) : runSample(kind));
  // The server already rewrote the customer name (and, from estimator review, returned the quotation to the Rep). Reload the quotation; unsaved local edits are kept.
  const onCustomerChanged = (name: string) => {
    void getGrowerQuoteAction(id).then((r) => {
      if (!r.ok || !r.data) return;
      if (dirty) { followTransition(r.data, false); setView(r.data); edit((d) => { d.customerName = name; }); } else adopt(r.data);
    });
  };
  const edit = (fn: (d: QuoteDraft) => void) => { setDraft((p) => { const n = structuredClone(p!); fn(n); return n; }); setDirty(true); };
  const num = (v: number | null) => v ?? 0;

  /**
   * Runs one quotation action (saving unsaved edits first) under `key`. `confirm` says, from a fresh read, whether the action took effect: after a lost
   * response the page checks that BEFORE suggesting a retry (and adopts the server's state if it did).
   */
  /** The feedback to show for a slot shared by several actions: the one that is pending, else the one that last reported. */
  function firstActive(...keys: string[]): FeedbackState {
    const all = keys.map((k) => acts.stateOf(k));
    return all.find((x) => x.kind === "pending") ?? all.find((x) => x.kind !== "idle") ?? { kind: "idle" };
  }
  function act(fn: () => Promise<{ ok: boolean; error?: string; data?: QuoteView }>, done: string, key = "page", confirm?: (v: QuoteView) => boolean, pin?: StageId, pending: string = OP.saveQuotation) {
    void acts.run(key, async () => {
      if (dirty && !final) {
        const s = await saveGrowerDraftAction(id, draft!);
        if (!s.ok) return { ok: false, error: s.error ?? "Could not save" } as { ok: boolean; error?: string; data?: QuoteView };
      }
      const r = await fn();
      if (r.ok && r.data) { adopt(r.data, true); if (pin) setPicked(pin); }
      return r;
    }, {
      pending,
      success: done,
      reconcile: async () => {
        const v = await getGrowerQuoteAction(id);
        if (!v.ok || !v.data || !confirm) return "unknown";
        if (confirm(v.data)) { adopt(v.data, true); if (pin) setPicked(pin); return "done"; }
        return "not_done";
      },
    });
  }
  function save() {
    const hadSignoff = !!view!.quote.estimator_signoff_hash; // only then did the save withdraw anything
    setSampleNote(null);
    void acts.run("save", async () => {
      const r = await saveGrowerDraftAction(id, draft!);
      if (!r.ok || !r.data) {
        // The server's rule stays (only an Estimator or Manager may change a product mapping). Say what it means for the Rep, at the control and here, instead of the raw line.
        if (/can map a product/i.test(r.error ?? "")) { setMapRefused(true); return { ok: false, error: PRODUCT_CHANGE_SHORT }; }
        return { ok: false, error: r.error ?? "Could not save" };
      }
      setError(null); setMapRefused(false);
      adopt(r.data);
      return r;
    }, { pending: "Saving the draft…", success: hadSignoff ? "Draft saved. The Estimator sign-off made on earlier content no longer applies." : "Draft saved." });
  }

  const cfg = draft.config;
  const lineByKey = new Map(ev.calc.lines.map((l) => [l.itemKey, l]));
  const summary = budget ? buildCustomerSummary(budget) : null;
  const stages = computeStages({
    state: q.state, revision: q.revision, ready: repReady, customerSelected: customerFacts.available && customerFacts.loaded ? customerFacts.hasSnapshot : !!draft.customerName.trim(), confirmed: q.customer_confirmed_cents != null,
    signedOff: !!q.estimator_signoff_hash && q.estimator_signoff_hash === q.draft_hash, commercial: final ? ((gate.status as CommercialState | null) ?? null) : "NOT_APPROVED",
    hasDocument: gate.hasDocument, linkState: gate.linkState, requiresAcceptance: q.requires_customer_acceptance === true, projectLinked: !!q.project_id, evidenceNeeded: gate.evidenceNeeded, loading: final && !gateReady,
  });
  const loadingStages = final && !gateReady;
  // The real workflow facts behind the shared phase rail wording (phase-workflow.ts): identical for every login.
  const phaseFlow = { state: q.state, revision: q.revision, signedOff: !!q.estimator_signoff_hash && q.estimator_signoff_hash === q.draft_hash, hasDocument: gate.hasDocument, commercial: final ? ((gate.status as CommercialState | null) ?? null) : ("NOT_APPROVED" as CommercialState), projectLinked: !!q.project_id, evidenceNeeded: gate.evidenceNeeded };
  // While the commercial status is unread, stages 4-5 (and 6 without a Project link) show a loading placeholder instead of their panels.
  const hold = (n: StageId) => loadingStages && (n === 4 || n === 5 || (n === 6 && !q.project_id));
  const staleCue = previewFailure ? "(out of date)" : recalculating ? "Recalculating…" : null;
  const handoffFacts = (
    <dl className="mt-3 grid gap-x-8 gap-y-2 text-sm md:grid-cols-2 xl:grid-cols-4">
      {[
        ["Pre-approval amount confirmed", q.customer_confirmed_cents ? `${fmtCents(q.customer_confirmed_cents)} · ${q.customer_confirmed_by ?? ""}` : "—"],
        ["Sent to estimator by", q.handoff_by_email ?? "—"],
        ["Estimator sign-off", q.estimator_signoff_hash ? (q.estimator_signoff_hash === q.draft_hash ? `${q.estimator_signoff_by_email} · current` : "stale") : "—"],
        ["Manager approval", q.approved_by_email ? `${q.approved_by_email}` : "—"],
      ].map(([k, v]) => <div key={k}><dt className="text-xs text-slate-700">{k}</dt><dd className="mt-0.5 font-medium text-slate-900">{v}</dd></div>)}
    </dl>
  );
  // computeStages marks Stage 1 COMPLETE once the quote is READY, but for the REP the next action is still Stage 1 step 5 (Submit). So the LANDING stage is role-aware (presentation only; computeStages
  // is untouched): a Rep on a Rep draft lands on Stage 1; an Estimator-only viewer lands on Stage 2 when the Rep's draft is waiting on Estimator-owned mapping; everyone else as before.
  const workFacts = { lines: ev.calc.lines, budgetLines: budget?.lines ?? null, charges: budget?.charges ?? null, blankExclusionCount: blankExclusionKeys.length, blankPriceReasonCount: Object.values(draft.estimator.priceResolutions).filter((r) => r && !r.reason.trim()).length };
  const owned = ownedWork(workFacts);
  const stageNow = currentStage(stages);
  // A returned (revision > 1) Phase 2 quotation waits on the Rep's reconfirmation: an Estimator-only viewer lands on the read-only Cost & Verify workspace, never in the Rep's configuration form.
  const awaitingRepReconfirm = q.state === "REP_DRAFT" && q.revision > 1 && roles.has("estimator") && !roles.has("rep") && !!p2Status && !final;
  // A Manager who is not also the Estimator lands on the decision screen while the quotation is in review: it leads with who has it and what blocks the decision (the cost work is one link away).
  const managerOnlyReview = !poc && draft.quoteType === "project" && roles.has("manager") && !roles.has("estimator") && !roles.has("rep") && q.state === "ESTIMATOR_REVIEW";
  // A Rep whose project quotation is with the Estimator or Manager opens on the read-only submitted summary (revision, total, owner, what brings it back), never on the Phase 2 stub.
  const repWithReviewer = !poc && draft.quoteType === "project" && roles.has("rep") && !roles.has("estimator") && !roles.has("manager") && q.state === "ESTIMATOR_REVIEW";
  const here: StageId = managerOnlyReview || repWithReviewer ? (managerOnlyReview ? 3 : 1) : q.state === "REP_DRAFT" && roles.has("rep") ? 1 : awaitingRepReconfirm || (q.state === "REP_DRAFT" && roles.has("estimator") && !roles.has("rep") && owned.estimator.length > 0) ? 2 : stageNow;
  if (landing === null && !loadingStages) setLanding(here); // once, when the current stage is first known (React's render-phase initialisation)
  const stage: StageId = picked ?? landing ?? here;
  const goStage = (n: StageId) => { setPicked(n); try { const u = new URL(window.location.href); const at = n === 1 ? stepNo : n === 2 ? step2Cur : n === 4 ? step4No : 1; const sp = new URLSearchParams([...u.searchParams].filter(([k]) => k !== "step" && k !== "stage")); sp.set("stage", String(n)); if (at > 1) sp.set("step", String(at)); u.search = sp.toString(); window.history.replaceState(null, "", u.toString()); } catch { /* the address bar is a convenience */ } };

  // ── Stage 1: the Rep's wizard. The page only feeds data in; wizard-contract.ts decides statuses, locks, who owns what and where the wizard opens. ──
  // A Rep who changes the feeder variant drops the saved feeder mapping, which only an Estimator/Manager may change: the Save would be refused (server rule, held decision D1). Say so up front.
  const canMap = roles.has("estimator") || roles.has("manager");
  const savedCfg = q.draft.config;
  const productChangePending = !canMap && roles.has("rep") && q.state === "REP_DRAFT" && !!q.draft.estimator.confirmedMappings.feeder && draft.config.feederVariant !== savedCfg.feederVariant;
  const undoProductChange = () => {
    // Restore the saved values of the control (client-side only), clear the refusal, and recompute "unsaved" against the saved draft: if nothing else differs the draft is clean again.
    setMapRefused(false); acts.clear("save");
    const next = structuredClone(draft!);
    next.config.feederVariant = savedCfg.feederVariant;
    if (q.draft.estimator.confirmedMappings.feeder) next.estimator.confirmedMappings.feeder = q.draft.estimator.confirmedMappings.feeder;
    setDraft(next); setDirty(stable(next) !== stable(q.draft));
  };
  const stage1 = deriveStage1Steps({ customerName: draft.customerName, siteName: draft.siteName, penningPigSize: cfg.penningPigSize, calcIssues: ev.calc.issues, readinessReasons: rd.reasons, customer: customerFacts, roomValues: { lengthM: cfg.lengthM, widthM: cfg.widthM, rooms: cfg.rooms, totalPens: cfg.totalPens, pigsPerRoom: cfg.pigsPerRoom },
    work: workFacts, productChangePending });
  // The Rep's Stage 1 card and next-action line say what the REP does next (never "Complete" before the submission). Presentation only: computeStages and every gate are unchanged.
  const repWaiting = q.state === "REP_DRAFT" && roles.has("rep");
  const repItems = stage1.open.filter((o) => o.owner === "Rep");
  const estItems = stage1.open.filter((o) => o.owner === "Estimator");
  const stagesView = stages.map((x) => {
    if (!repWaiting || x.id !== 1 || x.status === "RETURNED" || x.status === "LOADING") return x;
    if (productChangePending) return { ...x, statusLabel: "Waiting on the Estimator", summary: "Waiting on the Estimator for 1 product choice. Ask the Estimator to confirm the new product (Stage 2, step 1), or undo the change in step 3.", next: null };
    if (repItems.length > 0) return { ...x, summary: `Still to do: ${repItems.slice(0, 3).map((o) => o.message).join("; ")}${repItems.length > 3 ? ` (+${repItems.length - 3} more - see Review, step 4)` : ""}.`, next: null };
    if (repReady) return { ...x, ...(estItems.length > 0 ? { statusLabel: "Ready to submit" } : {}), summary: `Everything you can do is complete.${estItems.length > 0 ? ` ${awaitingLines || estItems.length} item${(awaitingLines || estItems.length) === 1 ? "" : "s"} will be resolved by the Estimator after you submit.` : ""}`, next: "Rep: submit to the Estimator (Stage 1, step 5)." };
    return x;
  });
  // The up-front Estimator note stays until the Estimator-owned work is known to be done: hidden only once the quotation has been calculated and nothing is waiting on the Estimator.
  const estimatorWorkOpen = !(ev.calc.valid && budget && estItems.length === 0);
  // One-line status chips for the collapsible sections of step 3 (counts from the same facts as the step status).
  const qtyOpen = (budget?.lines ?? []).filter((b) => b.status === "no_quantity").length + ev.calc.lines.filter((l) => l.basis !== "not_selected" && l.overrideState === "manual_override" && !l.overrideReason).length;
  const chargeOpen = (budget?.charges ?? []).filter((c) => c.status === "required").length + (budget?.lines ?? []).filter((b) => b.status === "estimator_price_required").length;
  const estChoices = estItems.filter((o) => o.message.startsWith("Estimator product choice needed:") || o.message.startsWith("Estimator pricing needed:")).length;
  const qtyChip = `${qtyOpen > 0 ? `${qtyOpen} to enter - needs attention` : "Complete"}${estChoices > 0 ? ` · Waiting on the Estimator: ${estChoices}` : ""}`;
  const chargeChip = chargeOpen > 0 ? `${chargeOpen} to enter - needs attention` : "Complete";
  const exclCount = Object.keys(cfg.exclusions ?? {}).length;
  const exclChip = blankExclusionKeys.length > 0 ? "a reason is needed - needs attention" : exclCount > 0 ? `${exclCount} excluded - complete` : "None excluded";
  const fe = fieldErrors({ siteName: draft.siteName, penningPigSize: cfg.penningPigSize, calcIssues: ev.calc.issues });
  const err = (k: string) => (touched.has(k) ? fe[k] : undefined);
  // No indicative price yet, but the Rep's part is complete, a chargeable product is included and what is unpriced is the Estimator's: the Rep may submit with an explicit acknowledgement (never an amount). The server decides again.
  const unpricedHandoffAvailable = (totalCents == null || totalCents <= 0) && repReady && rd.estimatorReasons.length > 0 && ev.calc.lines.some((l) => l.basis !== "not_selected" && (l.projectQuantity ?? 0) > 0);
  const wizard = deriveWizard({ state: q.state as "REP_DRAFT" | "ESTIMATOR_REVIEW" | "MANAGER_APPROVED_FINAL", revision: q.revision, stage1Status: stages[0].status, roles: { rep: roles.has("rep"), estimator: roles.has("estimator"), manager: roles.has("manager") }, canViewCommercials: view.viewer.canViewCommercials, stage1, customer: customerFacts, repReady, estimatorOpen: estItems.length, totalAvailable: totalCents != null && totalCents > 0, unpricedHandoffAvailable });
  // Resolve the entry step ONCE, after the customer facts have settled (read, failed or unavailable), and latch it: no later change of the facts can move the viewer (React's render-phase initialisation, as for `landing`).
  const phaseUx = !poc && draft.quoteType === "project";
  const repSubmitted = roles.has("rep") && !roles.has("estimator") && !roles.has("manager") && q.state !== "REP_DRAFT"; // after submission the Rep reads a summary: the quotation is with someone else
  const readOnlyP1 = phaseUx && stage === 1 && (!roles.has("rep") || repSubmitted);
  // A Rep opens every project quotation on the ONE active step: a remembered "Show all steps" never applies on arrival (the per-visit checkbox can still open them all), and a returned quotation waits behind a stable
  // loading state, for longer than an ordinary one, until the active step is known instead of showing Customer first.
  const repFocus = phaseUx && stage === 1 && roles.has("rep");
  const returnedFocus = repFocus && wizard.returned;
  const showAllSteps = repFocus ? allOverride : showAllPref;
  const setShowAllSteps = (v: boolean) => (repFocus ? setAllOverride(v) : setShowAllPref(v));
  const factsSettled = customerFactsSettled(customerFacts) || (returnedFocus ? factsGiveUpLong : factsGiveUp);
  if (stage === 1 && factsSettled && entry === null) { setEntry(resolveEntryStep(wizard, reqStep)); setEntryProvisional(!customerFactsSettled(customerFacts)); }
  if (stage === 1 && entry !== null && entryProvisional && customerFactsSettled(customerFacts)) {
    setEntryProvisional(false);
    if (reqStep === null && !dirty) { const again = resolveEntryStep(wizard, null); if (again !== entry) setEntry(again); }
  }
  const stepId = currentStepId(wizard.steps, (reqStep ?? entry ?? wizard.entryStepId));
  const stepNo = STAGE1_STEP_IDS.indexOf(stepId) + 1;
  const stage1Edit = wizard.steps.find((x) => x.id === stepId)?.access === "edit" || (q.state === "REP_DRAFT" && roles.has("rep"));
  const stepAccess = (id: Stage1StepId) => wizard.steps.find((x) => x.id === id)!;
  const lockedFor = (id: Stage1StepId): string[] | undefined => (stepAccess(id).access === "locked" ? stepAccess(id).blockedBy : undefined);
  const writeStepParam = (id: Stage1StepId) => { try { const u = new URL(window.location.href); u.searchParams.set("step", String(STAGE1_STEP_IDS.indexOf(id) + 1)); window.history.replaceState(null, "", u.toString()); } catch { /* the address bar is a convenience */ } };
  // A requested step that is not permitted (a locked step in ?step=, or one that locked after an edit upstream) is clamped to the permitted step; the address bar follows (see urlSync). The viewer
  // is never moved to a LATER step by this: the request is replaced by where they actually are.
  // (Not while the customer details are still unknown: every later step looks locked then, and clamping would overwrite a legitimate request with Customer for good. The request is kept and applies once they report.)
  if (stage === 1 && entry !== null && reqStep !== null && reqStep !== stepId && customerFactsSettled(customerFacts)) { setReqStep(stepId); setUrlSync(stepId); }
  const goStepId = (id: Stage1StepId) => {
    if (!isPermitted(stepAccess(id))) return; // a locked step is not selectable (the rail also refuses it)
    setSampleNote(null);
    if (id !== stepId && (stepId === "site" || stepId === "equipment")) touch(...STEP_FIELD_KEYS[stepId]); // leaving a step is "trying to proceed": its problems now show at the field
    setReqStep(id); writeStepParam(id);
  };
  const goStep = (id: string) => goStepId(id as Stage1StepId);
  const railSteps1 = toRailSteps(wizard.steps);
  const nextOpen = nextIncompleteStepId(railSteps1, stepId, (x) => stepAccess(x.id as Stage1StepId).access === "edit");
  const nextStep1 = STAGE1_STEP_IDS[stepNo] ?? null; // the step after this one (null on the last)
  const nextStep1Locked = nextStep1 ? stepAccess(nextStep1) : null;
  const stepPanelCls = "col-span-full grid min-w-0 items-start gap-3 [&>*]:min-w-0";
  const gated1 = stage === 1 && !readOnlyP1 && !factsSettled && !(!poc && draft.quoteType === "project" && !roles.has("rep")); // the small loading shell shows meanwhile; the panels stay mounted (hidden) so the customer facts can load

  // ── Stage 2: the Estimator's wizard. Statuses come from data already loaded here (the readiness result, the budget, the draft's own validation and the quotation's own records); stage23-wizard.ts decides
  // the owner, access, locks and entry step. The Rep's submitted information is a read-only summary above the steps. ──
  const canCommercials = view.viewer.canViewCommercials;
  const isEstimator = roles.has("estimator");
  const s2Edit = isEstimator && !final; // the ONLY Stage 2 editor (the server re-checks every action)
  // The Estimator workspace replaces the stacked Stage 2 forms ONLY for a quotation whose supplier pricing is ON, for an Estimator or Manager who may see costs, and while it is in review or back with the Rep.
  // Everything else (supplier pricing off, POC, the Rep, an approved quotation) renders exactly as before.
  const workspaceMode = !!p2Status && !poc && canCommercials && !final && !!budget && (q.state === "ESTIMATOR_REVIEW" || q.state === "REP_DRAFT") && (isEstimator || roles.has("manager"));
  /** Stage 2 in workspace mode: ONE compact workspace header replaces the stack of full-width strips above it (their content is behind its Details disclosure). */
  const wsStage2 = workspaceMode && stage === 2;
  // FOUR-PHASE UX (project quotations): one header and one phase navigation on every phase; a phase owned by another role is a concise read-only summary, never that role's editable form. Day-to-day and POC
  // quotations keep the existing screens.
  const repPhase2 = phaseUx && stage === 2 && !workspaceMode && !isEstimator && !canCommercials;
  // SUPPLIER PRICING OFF on a submitted project quotation: the Estimator gets the same professional layout with ONE first task (start supplier costing), not the old four-step wizard. The transition itself is the
  // existing ActivationPanel: it shows the financial impact first and uses the existing authorised pricing action on the first cost save.
  const startMode = phaseUx && stage === 2 && !workspaceMode && !p2Status && isEstimator && canCommercials && !final && !!budget && draft.quoteType === "project" && !draft.estimator.pricing?.enabled && (q.state === "ESTIMATOR_REVIEW" || q.state === "REP_DRAFT");
  const startUx = startMode && !legacyOpen;
  const startPreview = startMode && budget ? activationPreview(budget) : null;
  const uxChrome = wsStage2 || phaseUx || repPhase2 || startUx;
  // Supplier pricing is OFF but could be switched on from the new experience: a project quotation, an Estimator who may see costs, in review or back with the Rep. (Day-to-day, POC and approved quotations never offer it.)
  const activationEligible = !workspaceMode && !p2Status && !poc && canCommercials && isEstimator && !final && !!budget && draft.quoteType === "project" && !draft.estimator.pricing?.enabled && (q.state === "ESTIMATOR_REVIEW" || q.state === "REP_DRAFT");
  const reloadQuote = (): Promise<void> => getGrowerQuoteAction(id).then((r) => { if (r.ok && r.data) adopt(r.data, true); });
  const wsSaveDraft = async (mut: (d: QuoteDraft) => void): Promise<{ ok: boolean; errors?: string[] }> => {
    if (dirty) return { ok: false, errors: ["Save or discard your other unsaved changes first."] };
    const next = structuredClone(draft!); mut(next);
    const r = await saveGrowerDraftAction(id, next);
    if (!r.ok || !r.data) return { ok: false, errors: [r.error ?? "Could not save."] };
    adopt(r.data);
    return { ok: true };
  };
  // The key names the exact version and costing it was given on (quote, revision, content hash, last update and the live cost and margin). It is never rendered or put in an attribute.
  const costKey = budget ? costAckKey({ quoteId: q.id, revision: q.revision, draftHash: q.draft_hash, updatedAt: q.updated_at, estimatedCost: budget.totals.estimatedCost, marginPct: budget.totals.overallMarginPct }) : null;
  const s2Base: Omit<Stage2Input, "costAcknowledged"> = {
    canViewCommercials: canCommercials, editable, roles: { rep: roles.has("rep"), estimator: roles.has("estimator"), manager: roles.has("manager") }, revision: q.revision, state: q.state as "REP_DRAFT" | "ESTIMATOR_REVIEW" | "MANAGER_APPROVED_FINAL", calcValid: ev.calc.valid, lines: ev.calc.lines,
    readiness: { state: rd.state, reasons: rd.reasons, missingMappings: rd.counts.missingMappings },
    budget: budget ? { incomplete: budget.incomplete, estimatedCost: budget.totals.estimatedCost, marginPct: budget.totals.overallMarginPct, lines: budget.lines, charges: budget.charges } : null,
    blankExclusionCount: blankExclusionKeys.length, incompleteCostOverrideCount: Object.keys(previewCostOverrides(draft.estimator.costOverrides).errors).length,
    ...(p2Status ? { supplierPricingNote: phase2CostNote(p2Status) } : {}),
    blankPriceReasonCount: Object.values(draft.estimator.priceResolutions).filter((r) => r && !r.reason.trim()).length,
    totalAvailable: totalCents != null, confirmedRecorded: q.customer_confirmed_cents != null,
    dirty, signoff: !q.estimator_signoff_hash ? "none" : q.estimator_signoff_hash === q.draft_hash ? "current" : "stale",
  };
  // The data-derived costing status (no acknowledgement). "Review needed" = the figures are complete and can be reviewed; the Cin7 cost-capture state lives in the Cost panel and is not read here.
  const costBase = canCommercials ? deriveStage2Steps({ ...s2Base, costAcknowledged: false }).steps.find((x) => x.id === "cost") : undefined;
  // Any unsaved edit clears the acknowledgement (reverting does not restore it: safe), and so does a save or any change to the costing. The cost and margin in the key are belt-and-braces
  // beside the revision, content hash and update time. It is offered only to the Estimator, only in Estimator review, and only while the costing is genuinely in the "Review needed" state.
  const canAckCost = canCommercials && q.state === "ESTIMATOR_REVIEW" && isEstimator && costKey != null && costBase?.status === "review";
  const costAcknowledged = canAckCost && costAck === costKey && !dirty;
  const costNeedsMark = canAckCost && !dirty && !costAcknowledged; // the one action is offered only when it can actually take effect
  const ACK_EXPLAIN = "This records that you have looked at the costing and margin for this version. It is not the Estimator sign-off.";
  const work2 = estimatorWork(budget?.lines ?? null, workFacts.blankPriceReasonCount);
  const commercial = view.viewer.canViewCommercials && budget ? commercialReadiness({ lines: budget.lines, blankPriceReasonCount: workFacts.blankPriceReasonCount, costMissingLines: costMissingShown, costingIncomplete, costingReason, supplierPricing: !!p2Status }) : null;
  const amountChange = confirmedAmountChange(q.customer_confirmed_cents, totalCents);
  const mappingOpen = work2.all; // the CURRENT open Estimator items by kind (never stale after the mappings are confirmed)
  // UX policy (no server change): while the review CAN be marked (commercial Estimator, in review, costing in "Review needed", no unsaved edits), signing off waits for the session mark. Returning to the Rep never does.
  const signoffNeedsReview = canAckCost && !costAcknowledged;
  // Every reason the server (or the review policy) would refuse the sign-off for, up front, in the server's own order: READY, costing complete, confirmed amount = total, then the review mark.
  const signoffBlockers = [
    signoffWhy,
    !signoffWhy && costingIncomplete ? (p2Status ? `${(costingReason ?? "Supplier costs are unresolved").replace(/\.$/, "")}. Complete it before signing off.` : incompleteCostingMessage(costingReason ?? undefined, " Complete it (or record an authorised incomplete-cost exception) before signing off.")) : undefined,
    !signoffWhy && amountChange.changed ? amountChange.text ?? undefined : undefined,
    signoffNeedsReview ? "Mark the costing reviewed first (Final review)." : undefined,
  ].filter((x): x is string => !!x);
  const wizard2 = deriveStage2Wizard({ state: q.state as "REP_DRAFT" | "ESTIMATOR_REVIEW" | "MANAGER_APPROVED_FINAL", revision: q.revision, roles: { rep: roles.has("rep"), estimator: isEstimator, manager: roles.has("manager") }, canViewCommercials: canCommercials, signoff: s2Base.signoff,
    dirty, calcValid: ev.calc.valid, readiness: { state: rd.state, reasons: rd.reasons }, mappingOpen, repOpenCount: stage1.open.filter((o) => o.owner === "Rep").length, cost: costBase ? { status: costBase.status, note: costBase.note } : null,
    costAcknowledged, confirmedCents: q.customer_confirmed_cents, totalCents, costMissingLines: costMissingShown, costingIncomplete, costingReason, supplierPricing: !!p2Status,
    mappingSummary: [work2.map.length > 0 && `${work2.map.length} line${work2.map.length === 1 ? "" : "s"} unmapped`, work2.price.length > 0 && `${work2.price.length} supplier quote${work2.price.length === 1 ? "" : "s"} required`, work2.reason.length > 0 && work2.reason[0]].filter(Boolean).join(" · ") || undefined });
  const railSteps2 = toRailSteps(wizard2.steps); // steps hidden from this viewer (the cost steps without cost visibility) are not on the rail
  const visible2 = railSteps2.map((x) => x.id);
  const railSteps2View = railSteps2.map((x) => (x.id === "signoff" && signoffNeedsReview && !x.locked ? { ...x, note: "Sign-off waits for the final review mark; Return is open" } : x));
  const req2Id = req2No !== null ? visible2[req2No - 1] ?? null : null;
  // Resolve the entry step ONCE (the quotation and its evaluation are loaded by now) and latch it: no later save, recalculation or edit moves the viewer.
  if (stage === 2 && entry2 === null) setEntry2(resolveEntryStep(wizard2, req2Id));
  const step2Id = currentStepId(wizard2.steps, req2Id ?? entry2 ?? wizard2.entryStepId);
  const step2Cur = visible2.indexOf(step2Id) + 1;
  const step2Access = (id: Stage2WizardId) => wizard2.steps.find((x) => x.id === id)!;
  const lockedFor2 = (id: Stage2WizardId): string[] | undefined => (step2Access(id).access === "locked" ? step2Access(id).blockedBy : undefined);
  const write2Step = (n: number) => { try { const u = new URL(window.location.href); u.searchParams.set("stage", "2"); u.searchParams.set("step", String(n)); window.history.replaceState(null, "", u.toString()); } catch { /* the address bar is a convenience */ } };
  // A request for a step that is not permitted (locked, or one that locked after a change) is replaced by where the viewer actually is; the viewer is never moved to a LATER step by this.
  if (stage === 2 && entry2 !== null && req2No !== null && req2No <= visible2.length && req2Id !== step2Id) { setReq2No(step2Cur); write2Step(step2Cur); }
  const goStep2Id = (id: Stage2WizardId) => {
    if (!isPermitted(step2Access(id))) return; // a locked step is not selectable (the rail also refuses it)
    setAckFor(null);
    const n = visible2.indexOf(id) + 1;
    setReq2No(n); write2Step(n);
  };
  const goStep2 = (id: string) => goStep2Id(id as Stage2WizardId);
  const next2Open = nextIncompleteStepId(railSteps2, step2Id, (x) => step2Access(x.id as Stage2WizardId).access === "edit" && x.status !== "review"); // only this viewer's own work, never another role's; the costing is looked at, and acknowledged in Final review
  const finalChecklist = deriveFinalReviewChecklist({ mappingOpen, readiness: { state: rd.state, reasons: rd.reasons }, cost: costBase ? { status: costBase.status, note: costBase.note } : null, confirmedCents: q.customer_confirmed_cents, totalCents, dirty, calcValid: ev.calc.valid, costMissingLines: costMissingShown, costingIncomplete, costingReason, supplierPricing: !!p2Status });
  const finalBlockText = finalReviewBlockText({ state: q.state as "REP_DRAFT" | "ESTIMATOR_REVIEW" | "MANAGER_APPROVED_FINAL", isEstimator, canViewCommercials: canCommercials, costStatus: costBase?.status ?? null, costNote: costBase?.note, dirty });
  const finalStepDone = final || step2Access("final").status === "complete" || step2Access("final").counted === true;
  const finalBlocked = canCommercials && !costNeedsMark && !costAcknowledged && !finalStepDone && finalBlockText != null; // nothing can be recorded: say why instead of offering an ineffective action
  // The ONE next action of the Cost & Verify step (Phase 2 supplier pricing only), from the state above: no new server call, no gate changed.
  const costNextAction = p2Status ? nextCostVerifyAction({ status: p2Status, state: q.state as "REP_DRAFT" | "ESTIMATOR_REVIEW" | "MANAGER_APPROVED_FINAL", roles: { rep: roles.has("rep"), estimator: isEstimator, manager: roles.has("manager") }, reviewerRoles: p2Roles, dirty,
    signoff: s2Base.signoff, costAcknowledged, costNeedsMark, readinessBlocked: rd.state !== "READY" || mappingOpen.length > 0 ? [...new Set([...(rd.state !== "READY" ? (rd.reasons.length > 0 ? rd.reasons : ["The quotation is not READY"]) : []), ...mappingOpen])] : [], amountChanged: amountChange.changed, approvalBlockers: approveBlockers, serverIncomplete: costingIncomplete, serverReason: costingReason }) : null;
  const markReviewed = () => {
    setCostAck(costKey);
    if (showAllSteps) setTimeout(() => document.getElementById("cost-ack-done")?.focus(), 0); else goStep2Id("signoff"); // step mode: the Sign-off heading takes focus; show-all: the "marked reviewed" text does
    setAckFor(costKey);
  };
  // The announcement is derived from the resulting state, never from the click: it is spoken only while the acknowledgement actually holds.
  const ackMsg = costAcknowledged && ackFor === costKey ? "Final review marked as reviewed for this session. This is not a sign-off." : "";
  const signedNow = q.state === "ESTIMATOR_REVIEW" && s2Base.signoff === "current";
  // Editing an earlier step during Estimator review is allowed by the server and withdraws a current sign-off: say so where the Estimator edits.
  const editWarning = s2Edit && q.state === "ESTIMATOR_REVIEW" && (signedNow || costAcknowledged)
    ? (signedNow ? (dirty ? "Unsaved edits: saving them withdraws your sign-off. You will have to mark the final review and sign off again." : "Your sign-off is current. Changing anything in this step and saving withdraws it; you would then mark the final review and sign off again.")
      : "Changing anything in this step clears your 'marked reviewed': you review the final step again.") : null;
  const repQuantities = ev.calc.lines.filter((l) => l.basis !== "not_selected" && !l.exclusionReason && l.projectQuantity != null).map((l) => ({ label: l.label.split(" (")[0], qty: l.projectQuantity as number }));
  const priceExceptions = (budget?.lines ?? []).filter((b) => b.pricedBy === "estimator_resolution").map((b) => { const r = draft.estimator.priceResolutions[b.itemKey as GrowerItemKey]; return { label: b.label, unitPrice: r?.unitPriceExVat ?? 0, reason: r?.reason ?? "", by: r?.by, at: r?.at }; });
  const costOverrideRows = canCommercials ? Object.entries(draft.estimator.costOverrides ?? {}).map(([k, o]) => ({ label: lineByKey.get(k as GrowerItemKey)?.label ?? k, costCents: o.lineCostCents, reason: o.reason, by: o.by })) : null;
  // The three biggest lines by selling value, so an implausible line is noticeable (display only, no check). Only for a viewer with cost visibility.
  const largestLines = (budget?.lines ?? []).filter((b) => b.revenueExTax != null && b.revenueExTax > 0).sort((a, b) => (b.revenueExTax ?? 0) - (a.revenueExTax ?? 0)).slice(0, 3).map((b) => ({ label: b.label, amount: b.revenueExTax as number }));
  const confirmSourceBacked = () => edit((d) => {
    for (const l of ev.calc.lines) {
      if (l.basis === "not_selected") continue;
      const sku = expectedSkuFor(l.itemKey, d.config.feederVariant);
      const chosen = d.estimator.confirmedMappings[l.itemKey];
      const keepAlternative = !!chosen && alternativesFor(l.itemKey).some((x) => x.sku === chosen); // an approved alternative the Estimator chose is not overwritten by "confirm source-backed"
      if (sku && l.itemKey !== "pvc_door" && !keepAlternative) d.estimator.confirmedMappings[l.itemKey] = sku;
      // Bulk confirmation only ever covers packages whose definition is authoritative and complete. A package that needs the Estimator's own decision (the LED light: Sean confirmed its SKUs, not its quantities; the cup drinker: the Master names a different sellable SKU) is confirmed individually below, after its composition has been shown.
      if (bulkConfirmablePackageKeys([l.itemKey], templateRevisionOf(d)).length > 0 && !d.estimator.confirmedPackages.includes(l.itemKey)) d.estimator.confirmedPackages.push(l.itemKey);
    }
  });
  const repSummary = (
    <RepSubmittedSummary draft={draft} submitted={q.state !== "REP_DRAFT"} revision={q.revision} floorAreaM2={ev.calc.derived.floorAreaM2} totalCents={q.state === "REP_DRAFT" ? totalCents : (q.customer_confirmed_cents ?? totalCents)} quantities={repQuantities}
      confirmed={{ cents: q.customer_confirmed_cents, by: q.customer_confirmed_by, at: q.customer_confirmed_at }} />
  );
  // Four-phase UX data: customer-facing selling amounts only (no supplier cost, rate, freight, margin or evidence).
  const p1Lines = (budget?.lines ?? []).filter((l) => l.quantity != null && l.quantity > 0).map((l) => ({ key: l.itemKey, label: l.label, sku: l.sku, quantity: l.quantity, unitPrice: l.unitPrice, amountExVat: l.revenueExTax, note: l.revenueExTax == null ? "Awaiting the Estimator" : undefined }));
  const p1Charges = (budget?.charges ?? []).filter((c) => c.amountExTax != null && c.amountExTax > 0).map((c) => ({ label: c.label, amountExVat: c.amountExTax as number }));
  const p1Extras = Object.entries(cfg.optionalEquipment).filter(([, on]) => on).map(([k]) => OPTIONAL_NAMES[k] ?? k);
  const p1Totals = { exVat: budget ? budget.totals.subtotalExTax : null, vat: budget ? budget.totals.taxTotal : null, incVat: budget ? budget.totals.totalIncTax : null };
  const phaseFactsNow = { state: q.state, revision: q.revision, final, signedOffCurrent: s2Base.signoff === "current", repReady, viewerIsRep: roles.has("rep") };
  const p1StatusLine = phase1State(phaseFactsNow);
  // The Estimator checklist sections shown on the modern Phase 2 screen while supplier costing is not on yet (titles and plain statuses over the existing step panels).
  const SECTION_TITLE: Record<string, string> = { mapping: "Products and packages", costs: "Supplier costs and pricing exceptions", final: "Final readiness review", signoff: "Sign off or return to the Rep" };
  const sectionStatus = (id: string): { status: string; tone: "ok" | "open" } => {
    const st = wizard2.steps.find((x) => x.id === id);
    return !st ? { status: "", tone: "open" } : st.status === "complete" ? { status: "Complete", tone: "ok" } : st.access === "locked" ? { status: "Waiting", tone: "open" } : { status: "Needs attention", tone: "open" };
  };
  const wizard3 = deriveStage3Wizard({ state: q.state as "REP_DRAFT" | "ESTIMATOR_REVIEW" | "MANAGER_APPROVED_FINAL", revision: q.revision, roles: { rep: roles.has("rep"), estimator: isEstimator, manager: roles.has("manager") }, signoff: s2Base.signoff, dirty, ...(final && (q.project_id || gateReady) ? { after: { evidenceNeeded: gate.evidenceNeeded, hasDocument: gate.hasDocument, commercial: gate.status, projectLinked: !!q.project_id, requiresAcceptance: q.requires_customer_acceptance === true } } : {}) });

  // Stage 4 steps: guidance only. Statuses come from the issued-document and sent records the page already reads (never from a visit); the Issue and Send actions keep their own gates.
  const stage4 = deriveStage4Steps({ hasDocument: gate.hasDocument, commercial: gate.status, emailSent: gate.emailSent });
  const p4Sent = stage4.find((x) => x.id === "send")?.status === "complete";
  const p4CanAccept = final && (p4Sent || !gate.requires); // Customer acceptance has something to open only once the quotation was sent (or acceptance is not required)
  // Stage 3 / 5 / 6 guidance, derived from state already held here (the predicates are checkApproval, the stage-5 status and resolveScheduleChoice).
  const approvalChecklist = deriveApprovalChecklist({ readinessState: rd.state, readinessReasons: rd.reasons, totalExVatCents: totalCents, customerConfirmedCents: q.customer_confirmed_cents, signoffHash: q.estimator_signoff_hash, currentDraftHash: q.draft_hash, dirty, isManager: roles.has("manager"), costing: costingSrv, baselineException: view.baselineException ?? null, signoffExplainedBelow: approveSignoffMissing || approveSignoffStale });
  const acceptanceBanner = deriveAcceptanceBanner(stages[4], final ? gate.status : null);
  const handoverReadiness = deriveHandoverReadiness({ approved: final, acceptanceRequired: gate.requires, accepted: gate.accepted, scheduleOk: resolveScheduleChoice(scheduleChoice).ok, isManager: roles.has("manager") });
  // A stage that is not yet available can be "Preview only" where the page genuinely shows something read-only: Stage 4's customer summary once the quote is READY.
  const previewable: StageId[] = !final && summary ? [4] : [];

  const incompleteEstimate = incompleteEstimateOf(budget);
  // The Rep's draft uses the consolidated final step ("Review, Budget Quote & Submit"); the single pricing summary and the Budget Quotation actions live there.
  const repFinalStep = q.state === "REP_DRAFT" && roles.has("rep") && phaseUx;
  const totalsPanel = budget && (
    <Panel>
      <div className="flex flex-wrap items-center gap-2">
        <PanelTitle>Totals</PanelTitle>
        {dirty && <Status tone="warning">{recalculating ? "Recalculating - figures below are not yet current" : "Unsaved - live preview"}</Status>}
      </div>
      <dl className="mt-3 grid max-w-xl grid-cols-2 gap-y-1 text-sm" aria-busy={recalculating}>
        <dt className="text-slate-600">{incompleteEstimate ? "Known items subtotal (ex VAT) - NOT the project total" : "Subtotal (ex VAT)"}</dt><dd className="whitespace-nowrap text-right tabular-nums">{fmtZar(budget.totals.subtotalExTax)}</dd>
        {!incompleteEstimate && <><dt className="text-slate-600">VAT 15%</dt><dd className="whitespace-nowrap text-right tabular-nums">{fmtZar(budget.totals.taxTotal)}</dd>
        <dt className="font-semibold text-slate-900">Total</dt><dd className="whitespace-nowrap text-right font-semibold tabular-nums">{fmtZar(budget.totals.totalIncTax)}</dd></>}
        {view.viewer.canViewCommercials && !startUx && <><dt className="text-slate-600">{marginIncomplete ? "Estimated cost · indicative margin (price-list basis)" : "Estimated cost · margin (costed scope)"}</dt><dd className="text-right tabular-nums">{fmtZar(shownMargin?.cost ?? budget.totals.estimatedCost)} · {fmtPctShown}{marginNote && <span className="block text-xs font-normal text-amber-800" data-testid="totals-margin-note">{marginNote}</span>}</dd></>}
      </dl>
      <p className="mt-2 text-xs text-slate-600">{view.viewer.canViewCommercials ? budget.pricingBasis : QUOTE_TYPE_NEUTRAL[draft.quoteType]}. {budget.state === "complete" ? "Every required line is priced." : "Incomplete: the total is partial until every blocker is resolved."}</p>
    </Panel>
  );
  // The physical scope (read-only evidence). A viewer who may not see commercials has no Cost & margin step, so their scope sits under the line decisions and their totals under the charges.
  const scopePanel = <ScopePanel quoteId={id} draft={dirty ? (previewedFor ?? q.draft) : draft} />;

  const nr = (t: string) => (view.viewer.canViewCommercials ? t : neutralPriceText(t)); // a viewer without cost visibility reads price text without the cost basis
  // Saving a change to a selling price or charge during Estimator review moves the customer-facing total, which withdraws the Rep's confirmation and returns the quotation to the Rep. Say so BEFORE the save.
  const savedTotalCents = q.customer_confirmed_cents;
  const previewTotalCents = budget ? Math.round(budget.totals.subtotalExTax * 100) : null;
  const saveReturnsToRep = q.state === "ESTIMATOR_REVIEW" && dirty && savedTotalCents != null && previewTotalCents != null && previewTotalCents !== savedTotalCents;
  const saveRow = (cls: string) => (
    <div className={`flex flex-wrap items-center gap-3 ${cls}`}>
      {saveReturnsToRep && <p role="alert" className="basis-full rounded border border-amber-300 bg-amber-50 p-2 text-sm text-amber-950" data-testid="save-returns-to-rep">Saving changes the customer-facing total from {fmtCents(savedTotalCents!)} to {fmtCents(previewTotalCents!)} ex VAT. The Rep&apos;s confirmation will be withdrawn and the quotation returns to the Rep to reconfirm. Cost-only changes do not do this.</p>}
            <Button className="min-h-11" onClick={save} loading={acts.isPending("save")} aria-describedby={saveWhy ? "save-why" : undefined} disabled={isWorking || !editable || !dirty || incompleteOverrides || blankExclusionKeys.length > 0}>Save draft</Button>
            <span role="status" aria-live="polite" data-testid="save-state">{dirty ? <Status tone="warning">Unsaved changes</Status> : editable ? <Status tone="success">All changes saved</Status> : null}</span>
            {!editable && <span id="save-why" className="text-sm text-slate-700">{final ? "Read-only: accepted quote." : "You do not have permission to edit: only a Rep or Estimator can edit and save this quotation."}</span>}
          </div>
  );

  if (handover) {
    const lineLabel = (k: string) => budget?.lines.find((l) => l.itemKey === k)?.label ?? ({ delivery: "Delivery", installation: "Installation", commissioning: "Commissioning", concrete_slat_delivery: "Concrete slat delivery" } as Record<string, string>)[k] ?? k;
    return <HandoverResult quoteRef={q.quote_ref} revision={q.revision} previousCents={handover.previousCents} newCents={handover.newCents} changes={handover.changes} labelOf={lineLabel} fmtCents={fmtCents} fmtRand={fmtZar} onDismiss={() => setHandover(null)} />;
  }

  // THE NEXT ACTION lives INSIDE the section of the role whose turn it is, beside its control (no separate banner). A role that is only looking gets none: the phase rail's status text says whose turn it is.
  const queueCount = startPreview ? startPreview.excluded.length : 0;
  // The status strip: where it is, who acts next, what you can do. On the two decision screens it also links straight to the action group (Approve / Return, Send to customer) so a phone reader need not scroll to it.
  // The shared source for stage, status and owner is roleWorkflow (the stored workflow state, the same for every login); only the action wording follows the viewer.
  const bundleBlock = firstCommercialBlocker(bundleHandover);
  const blockedNow = q.state === "MANAGER_APPROVED_FINAL" && !gate.emailSent && !gate.accepted && (gate.blocked ? (gate.blockedBy ?? bundleBlock) : gate.blocked === undefined ? bundleBlock : null);
  // The Manager's verification sentence for stages that do not mount the workspace. The opening bundle only supplies the optional-entry count and an upper bound: the number still to verify is capped by the
  // server's fresh cost gate, so after the required costs are verified this stops offering "Verify N" at once instead of repeating what the page read on opening.
  const bundleVerify = bundleVerifyCounts ? managerVerifyText({ required: view?.costGate ? Math.min(bundleVerifyCounts.required, view.costGate.awaiting) : bundleVerifyCounts.required, optional: bundleVerifyCounts.optional }) : null;
  const workflowNow = (extra?: { estimatorTask?: string | null; managerVerifies?: string | null; waitingNote?: string | null; workspace?: boolean }) => roleWorkflow({ state: q.state, revision: q.revision, signedOff: phaseFlow.signedOff, phase4Text: phaseWorkflow(stagesView, phaseFlow)[3].statusText, projectLinked: !!q.project_id, roles: { rep: roles.has("rep"), estimator: roles.has("estimator"), manager: roles.has("manager") },
    blocked: blockedNow || null, returnReason: serverReturn ? (serverReturn.kind === "AMOUNT_CHANGED" && serverReturn.previousCents != null && serverReturn.newCents != null ? `The total changed from ${fmtCents(serverReturn.previousCents)} to ${fmtCents(serverReturn.newCents)}; the customer’s confirmation was withdrawn` : serverReturn.reason) : returnInfo?.reason ?? null,
    returnedBy: serverReturn ? (serverReturn.byEmail ? `${serverReturn.byEmail}${serverReturn.byRole ? ` (${serverReturn.byRole})` : ""}` : null) : returnInfo?.by ?? null, estimatorTask: extra?.estimatorTask ?? null, managerVerifies: extra && "managerVerifies" in extra ? extra.managerVerifies : bundleVerify, costGate: view?.costGate ?? null, waitingNote: extra?.waitingNote ?? null });
  const roleBar = (extra?: { estimatorTask?: string | null; managerVerifies?: string | null; waitingNote?: string | null; workspace?: boolean }) => {
    const w = workflowNow(extra);
    const jump = !w.mine ? null
      : stage === 3 && phaseUx && roles.has("manager") && q.state === "ESTIMATOR_REVIEW" && s2Base.signoff === "current" ? { id: "decision-actions", label: "Go to Approve or Return" }
      : stage === 4 && final && roles.has("rep") && /ready to send/i.test(phaseWorkflow(stagesView, phaseFlow)[3].statusText) && !blockedNow ? { id: "delivery-actions", label: "Go to Send to customer" } : null;
    return <RoleStatusBar w={w} jump={jump} asNextAction={!!extra?.workspace} />;
  };
  const nextInline = (() => {
    const acting = uxChrome && !wsStage2 && (stage === 1 ? roles.has("rep") && q.state === "REP_DRAFT" : stage === 2 ? roles.has("estimator") && q.state === "ESTIMATOR_REVIEW" : stage === 3 ? roles.has("manager") && q.state === "ESTIMATOR_REVIEW" && s2Base.signoff === "current" : false);
    // Another role owns the next action: say who and why. The Manager on Cost & Verify before the Estimator has signed off.
    if (!acting && uxChrome && !wsStage2 && stage === 2 && q.state === "ESTIMATOR_REVIEW" && !isEstimator && canCommercials && s2Base.signoff !== "current") {
      const open = budget && !p2Status ? activationPreview(budget).excluded.length : 0;
      return <InlineNext headline="Waiting for the Estimator" detail={`${open > 0 ? `The Estimator still has ${open} supplier cost${open === 1 ? "" : "s"} to enter, then signs off. ` : "The Estimator checks the costing, then signs off or returns it. "}Your approval is the next step after that; you do not need to act on this phase.`} />;
    }
    if (!acting) return null;
    const cur = stagesView.find((x) => x.id === here);
    const pr = cur ? navPresentation(cur, previewable.includes(here), { roles: view.viewer.roles, state: q.state, estimatorOpen: mappingOpen.length, signedOff: s2Base.signoff === "current" }) : null;
    const firstOpenStep = wizard.steps.find((x) => x.access === "edit" && x.status !== "complete");
    const starter = startPreview?.starters[0] ?? null;
    if (startUx && !s2Edit) return null;
    const na = startUx
      ? (starter ? { headline: `Enter supplier cost for ${starter.label}`, detail: `${queueCount} supplier cost${queueCount === 1 ? "" : "s"} to enter. The effect on the total is shown beside the form before you save.` }
        : { headline: "Supplier costing cannot be started from this screen", detail: "No single product can take the first cost. The explanation and the older costing panel are below." })
      : phaseUx && stage === 1 && !wizard.returned && firstOpenStep
        ? { headline: `Complete “${STAGE1_STEP_LABEL[firstOpenStep.id as Stage1StepId]}”`, detail: "The problems to fix are shown beside the fields on that step." }
        : nextActionText(pr);
    return na ? <InlineNext headline={na.headline} detail={na.detail} variant={startUx ? "task" : undefined} /> : null;
  })();

  // Page order: title, status and total, then the tasks (each role's next action sits inside its own section). The pricing notice follows the next action; on the workspace it follows the workspace.
  const pricingNotice = !repFinalStep && view.budgetPricing ? <div className="mt-3"><PricingStatusSummary view={view.budgetPricing} signedOff={s2Base.signoff === "current" && q.state !== "REP_DRAFT"} warning={demoPresetQuantityKeys(draft).length > 0 ? DEMO_PRESET_QUANTITY_NOTICE : null} /></div> : null;

  // What blocks the sign-off, as actionable items. The Estimator's own items link to what resolves them; the Manager's and the Rep's checks are listed apart.
  const MGR_VERIFY = /independent verification|by a Manager|Manager verif/i; const ESTIMATOR_OPEN = /\d+ supplier costs? to enter|pricing evidence not recorded/i; // a message that names both the Estimator's open work and the Manager's verification is split between the two lists
  const yourBlockers: BlockerItem[] = (() => {
    const out: BlockerItem[] = [];
    if (startUx && queueCount > 0) out.push({ text: `${queueCount} supplier cost${queueCount === 1 ? "" : "s"} to enter`, target: "cost-queue", linkLabel: "Go to the queue" });
    const skipCosting = startUx && queueCount > 0; // the queue item above already says it
    for (const b of signoffBlockers) {
      if (skipCosting && /supplier cost|costing|cost/i.test(b) && !/reviewed/i.test(b)) continue;
      const target = wsStage2 ? (/reviewed|final review/i.test(b) ? "ws-final-review" : "ws-needs") : /reviewed|final review/i.test(b) ? "est-section-final" : /readiness|READY|quote must be/i.test(b) ? "est-section-mapping" : /cost/i.test(b) ? "est-section-costs" : undefined;
      if (MGR_VERIFY.test(b)) { if (ESTIMATOR_OPEN.test(b)) out.push({ text: "Supplier costs and pricing evidence are still open: finish the open tasks", target: wsStage2 ? "ws-needs" : "est-section-costs", linkLabel: "Go to the open tasks" }); continue; } // the Manager's check is listed under "Owned by others"; a mixed message also carries the Estimator's own open work
      const toRep = /amount|total|reconfirm/i.test(b) && /rep/i.test(b); // the Rep owns the reconfirmation (listed below); the Estimator's way out is to return it
      out.push({ text: b, target: toRep ? "return-section" : target, linkLabel: toRep ? "Return it" : target ? "Open it" : undefined });
    }
    return out;
  })();
  const othersBlockers: Array<{ owner: "Manager" | "Rep"; text: string }> = [
    ...(amountChange.changed ? [{ owner: "Rep" as const, text: "reconfirm the customer total (it has changed since the Rep confirmed it)" }] : []),
    ...(signoffBlockers.some((b) => MGR_VERIFY.test(b)) ? signoffBlockers.filter((b) => MGR_VERIFY.test(b)).map((b) => ({ owner: "Manager" as const, text: ESTIMATOR_OPEN.test(b) ? "independently verify each supplier cost once it is entered (you cannot verify your own entries), then approve after your sign-off" : b })) : [{ owner: "Manager" as const, text: "independently verify each supplier cost once it is entered (you cannot verify your own entries), then approve after your sign-off" }]),
  ];
  const signoffBlock = (
        <div id="ws-signoff">
        <EstimatorSection wrap={false} id="signoff" number={4} title={SECTION_TITLE.signoff} status={sectionStatus("signoff").status} tone={sectionStatus("signoff").tone} forceOpen={signedNow || acts.stateOf("signoff").kind !== "idle" || acts.stateOf("return-rep").kind !== "idle"}><StepPanel railId="s2" stepId="signoff" number={visible2.indexOf("signoff") + 1} title={STAGE2_WIZARD_LABEL.signoff} current={workspaceMode || step2Id === "signoff"} showAll={showAllSteps || workspaceMode || startUx} headingClassName={startUx || workspaceMode ? "sr-only" : "col-span-full"} locked={lockedFor2("signoff")} className="mt-6 space-y-6">
          <Panel>
            <h3 className="sr-only">Sign off or return</h3>
            {editWarning && <div className="mt-1"><Alert tone="warning"><span data-testid="edit-clears-signoff-signoff">{editWarning}</span></Alert></div>}
            <div className="mt-1 space-y-4">
              {q.state === "REP_DRAFT" && <p className="text-sm text-slate-800" data-testid="signoff-waiting">Not submitted yet: the Estimator signs off or returns it after the Rep has submitted.</p>}
              {final && <Status tone="success">Signed off and approved</Status>}
              {q.state === "ESTIMATOR_REVIEW" && (q.estimator_signoff_hash && q.estimator_signoff_hash === q.draft_hash ? (
                <div className="rounded-lg border border-slate-300 bg-white p-3" role="status" data-testid="signoff-success">
                  <span className="flex min-w-0 flex-wrap items-center gap-2"><Status tone="success">Estimator sign-off complete</Status><span className="min-w-0 break-words text-sm text-slate-800">{q.estimator_signoff_by_email ?? "estimator"}{q.estimator_signoff_at ? `, ${formatSast(q.estimator_signoff_at)}` : ""}</span></span>
                  {!uxChrome && (<>
                    <p className="mt-2 text-sm text-slate-900" data-testid="signoff-next-owner">Next responsible role: <b>Manager</b>. The Manager approves or returns it in Stage 3.</p>
                    <Button type="button" className="mt-3 min-h-11" onClick={() => goStage(3)}>Open Manager approval (Stage 3)</Button>
                  </>)}
                </div>
              ) : (
                <>
                  {isEstimator ? (
                    <section className="rounded-xl border border-slate-200 bg-white p-4" aria-label="Review and sign off" data-testid="signoff-panel">
                      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
                        <div className="min-w-0 flex-[1_1_18rem]">
                          <h3 className="text-xl font-bold text-slate-900">Review and sign off</h3>
                          {signoffBlockers.length > 0 || yourBlockers.length > 0
                            ? <p id="signoff-effect" className="text-sm text-slate-800" data-testid="signoff-effect">Not ready to sign off yet.</p>
                            : <p id="signoff-effect" className="text-sm text-slate-800" data-testid="signoff-effect">Signs off this version for the Manager. Any later edit withdraws it.</p>}
                        </div>
                        <div className="flex flex-wrap items-center gap-3" data-testid="signoff-actions">
                          {costAcknowledged
                            ? <Status tone="success">Costing reviewed</Status>
                            : <Button variant={costNeedsMark ? "primary" : "secondary"} className="min-h-11" disabled={!costNeedsMark || isWorking} onClick={markReviewed} data-testid="mark-reviewed-signoff">Mark costing reviewed</Button>}
                        <Button variant="secondary" className="min-h-11" loading={acts.isPending("return-rep")} aria-describedby={returnWhy ? "return-rep-why" : undefined} disabled={isWorking || !returnReason.trim()} onClick={() => act(() => returnGrowerQuoteToRepAction(id, returnReason), "Returned to the rep as a new revision.", "return-rep", (v) => v.quote.state === "REP_DRAFT", undefined, OP.returnToRep)}>Return to Rep</Button>
                        <Button loading={acts.isPending("signoff")} className="min-h-11" aria-describedby={signoffBlockers.length ? "signoff-why" : "signoff-effect"} disabled={isWorking || !roles.has("estimator") || rd.state !== "READY" || signoffNeedsReview || costingIncomplete || amountChange.changed} onClick={() => act(() => signOffGrowerQuoteAction(id), "Estimator sign-off recorded for this exact content.", "signoff", (v) => !!v.quote.estimator_signoff_hash && v.quote.estimator_signoff_hash === v.quote.draft_hash, undefined, OP.signOff)}>Sign off for Manager approval</Button>
                        </div>
                      </div>
                      <div className="mt-2"><SignoffBlockers compact yours={yourBlockers} others={othersBlockers} /></div>
                      <section className="mt-4 border-t border-slate-200 pt-3" aria-label="Return to the Rep" data-testid="return-section">
                        <p className="text-sm text-slate-800" data-testid="return-next-owner">Next responsible role: <b>Rep</b>. The quotation comes back as a new revision and the Rep submits it again once the correction is made.</p>
                        <div className="mt-2 max-w-2xl"><TextField label="Return to rep — reason" value={returnReason} onChange={setReturnReason} hint="Say what the Rep must correct. It is recorded in the Approval history, where the Rep reads it." /></div>
                        <div className="mt-1"><DisabledReason id="return-rep-why">{returnWhy}</DisabledReason></div>
                      </section>
                    </section>
                  ) : <p className="text-sm text-slate-700" data-testid="signoff-not-yours">{wizard2.statusLine} Only an Estimator can sign off or return it here.</p>}
                </>
              ))}
            </div>
            <ActionFeedback state={firstActive("signoff", "return-rep")} />
            <div className="mt-4 border-t border-slate-100 pt-3">
              <p className="mt-1 text-xs text-slate-600">The Estimator signs off for the Manager or returns the quote to the Rep. This is not the customer&apos;s formal acceptance, which comes after Manager approval.</p>
              {handoffFacts}
            </div>
          </Panel>
        </StepPanel></EstimatorSection>
        </div>
  );

  const auditBudgetRow = (() => { const showBudget = !repFinalStep && (q.state === "REP_DRAFT" || q.state === "ESTIMATOR_REVIEW") && (roles.has("rep") || roles.has("estimator") || roles.has("manager")); return (
      <div className={`mt-6 grid items-stretch gap-4 ${showBudget ? "lg:grid-cols-2" : ""}`} data-testid="audit-budget-row">
      <AuditAndApprovalHistory docId={id}>
        <div data-testid="provenance">
          <p className="font-medium text-slate-700">Price source &amp; provenance</p>
          <p className="mt-1">Grower House Template v1 · {view.viewer.canViewCommercials ? QUOTE_TYPE_LABEL[draft.quoteType] : QUOTE_TYPE_NEUTRAL[draft.quoteType]} · {displayLabel(budget?.priceSource.label ?? "NewQuip Master workbook")}</p>
          {budget && <p className="mt-1">{budget.priceSource.notice} Provenance: {budget.priceSource.provenance}</p>}
        </div>
        {stage === 6 && !hold(6) && final && q.accepted_baseline && (
          <div data-testid="baseline-audit">
            <p className="font-medium text-slate-700">Accepted baseline</p>
            <p className="mt-1">Template version v{q.accepted_baseline.template.version} · rule set {q.accepted_baseline.template.rulesetVersion} · price source {q.accepted_baseline.pricing.source.label}</p>
            {q.accepted_baseline.templatePin && <p className="mt-1" data-testid="baseline-template-pin">Pinned template version v{q.accepted_baseline.templatePin.version} (published template {q.accepted_baseline.templatePin.contentHash.slice(0, 12)}…) · rule set {q.accepted_baseline.templatePin.ruleSetContentHash.slice(0, 12)}…</p>}
            <p className="mt-1">Overrides · exclusions · price resolutions: {q.accepted_baseline.overrides.length} · {q.accepted_baseline.exclusions.length} · {q.accepted_baseline.priceResolutions.length}</p>
            <p className="mt-1">Seal (sha256) {(q.baseline_hash ?? "").slice(0, 16)}…</p>
          </div>
        )}
      </AuditAndApprovalHistory>
      {showBudget && <BudgetQuotationPanel quoteId={id} takeOpening={takeOpening} canAct={roles.has("rep")} dirty={dirty} refreshKey={`${q.draft_hash}:${q.updated_at}`} onPriced={() => { void reloadQuote(); }} />}
      </div>
      ); })();
  // Cost & Verify for the Estimator: one structure (header, next task, work, Review and sign off, ONE collapsed Supporting details). The audit / budget row moves inside it.
  // Notices that used to sit above the header now sit BELOW it, so the quotation header is in the same place in every state.
  const topNotices = (
    <>
      {error && <div className="mt-4"><Alert tone="danger">{error}</Alert></div>}
      {autoPending.length > 0 && q.state === "REP_DRAFT" && <div className="mt-4" data-testid="auto-pricing-pending"><Alert tone="info">{autoPending.join(". ")}.</Alert></div>}
      <LongRunningStatus label={phaseUx && acts.isPending("send") ? null : acts.currentLabel} />
      {final && <div className="mt-4"><Alert tone="info">Manager-approved final. Baseline frozen: later changes need a Project Variation.</Alert></div>}
      {stage === 2 && canCommercials && <div role="status" aria-live="polite" data-testid="cost-ack-live">{ackMsg && <p className="mt-3 text-sm text-slate-800" data-testid="cost-ack-status">{ackMsg}</p>}</div>}
      {stage === 2 && <div role="status" data-testid="next-role-live">{signedNow && <p className="mt-3 text-sm font-semibold text-slate-900" data-testid="next-manager-cue">Next: Manager approval (Stage 3).</p>}</div>}
    </>
  );
  const saveFeedback = (
    <>
      {((stage === 1 && !readOnlyP1) || (stage === 2 && !repPhase2 && (s2Edit || dirty))) && (
        <>
          <div className="mt-2 space-y-1">{editable && <div className={!dirty ? "sr-only" : ""}><DisabledReason id="save-why">{saveWhy}</DisabledReason></div>}<ActionFeedback state={acts.stateOf("save")} /></div>
          <div className="mt-2 space-y-2">
          {dirty && <p className="max-w-4xl text-sm text-slate-700" data-testid="unsaved-note">{recalculating ? "Recalculating… " : ""}{view.viewer.canViewCommercials ? "The prices, costs, margins and totals" : "The quantities, prices and totals"} are a live preview of your edits and nothing is saved until you press Save draft. Sign-off and approval use the SAVED draft.</p>}
          {stage === 1 && (productChangePending || mapRefused) && <p className="max-w-4xl text-sm font-medium text-amber-900" data-testid="product-change-refused">{PRODUCT_CHANGE_SHORT}</p>}
          {previewFailure && <p className="max-w-4xl text-sm text-red-700">The live recalculation failed ({previewFailure}); the figures shown may be out of date. Edit again or reload.</p>}
          {incompleteOverrides && <p className="max-w-4xl text-sm text-amber-800">Complete or clear the highlighted cost overrides (a reason and an amount) before saving.</p>}
          {blankExclusionKeys.length > 0 && <p className="max-w-4xl text-sm text-amber-800">Enter a reason for each ticked exclusion before saving (the preview already applies it).</p>}
          </div>
        </>
      )}
    </>
  );
  const estCost = startUx || wsStage2;
  const stage2Block = stage === 2 && !repPhase2 ? (
        <>
        {workspaceMode && budget && (
          <>
          {/* The announcements stay OUTSIDE the closed Details disclosure so a screen reader still hears them. */}
          <p className="sr-only" role="status" aria-live="polite" data-testid="stage2-status-line">{wizard2.statusLine}{amountChange.changed && q.state === "ESTIMATOR_REVIEW" ? ` ${amountChange.text}` : ""}</p>
          {awaitingRepReconfirm && stage === 2 && (
            <div className="mb-4" data-testid="awaiting-rep-banner"><Alert tone="warning"><strong>Awaiting the Rep.</strong> Revision {q.revision}: confirmation withdrawn. It is read-only until the Rep reconfirms and resubmits.</Alert></div>
          )}
          <EstimatorWorkspace quoteId={id} state={q.state} revision={q.revision} confirmedCents={q.customer_confirmed_cents} signedOff={signedNow} draft={draft} budget={budget} pageDirty={dirty} canEdit={s2Edit && !awaitingRepReconfirm}
            title={`${draft.siteName || "Quotation"} · ${draft.customerName || "Customer"}`} subtitle={`${cfg.rooms || 0} rooms · ${draft.quoteType === "project" ? "Project pricing" : "Day-to-day pricing"} · Revision ${q.revision} · Supplier pricing on`}
            siteName={draft.siteName || "Quotation"} reference={`${q.quote_ref} rev ${q.revision}`} customerName={draft.customerName || "Customer"} rooms={cfg.rooms || 0} basis={`${draft.quoteType === "project" ? "Project" : "Day-to-day"} pricing`}
            workflow={roleBar}
            statusText={workflowNow().status}
            phases={<PhaseStepper stages={stagesView} viewing={stage} onSelect={goStage} flow={phaseFlow} />}
            details={(
              <>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1" data-testid="stage2-owner"><span className="font-semibold text-slate-900">Stage 2 is the Estimator&apos;s review.</span><span className="text-slate-800" data-testid="stage2-status-detail">{wizard2.statusLine}</span><OwnerTag role={wizard2.nextOwner} /><Status tone={READY_TONE[rd.state]}>Readiness: {rd.state}</Status>{commercial && !commercial.complete && <span data-testid="commercial-chip"><Status tone="warning">{commercial.headline}</Status></span>}</div>
                {amountChange.changed && q.state === "ESTIMATOR_REVIEW" && <p className="text-amber-950" data-testid="amount-change-detail">{amountChange.text}</p>}
                {q.state !== "MANAGER_APPROVED_FINAL" && !previewFailure && <PricingFeedbackNote feedback={pricingFeedback(budget, { canViewCommercials: !!view.viewer.canViewCommercials })} />}
                {repSummary}
                <StageNav compact={false} hideNext stages={stagesView} current={here} viewing={stage} onSelect={goStage} previewable={previewable} viewer={{ roles: view.viewer.roles, state: q.state, estimatorOpen: mappingOpen.length, signedOff: s2Base.signoff === "current" }} />
              </>
            )}
            refreshKey={`${q.draft_hash}|${q.revision}|${q.state}`} saveDraft={wsSaveDraft} reload={reloadQuote} comparison={view.indicativeComparison ?? null}
            signoff={wsStage2 ? signoffBlock : null} belowHeader={<>{topNotices}{saveFeedback}</>} supporting={wsStage2 ? (
              <>
                {pricingNotice}
                {(roles.has("estimator") || roles.has("manager")) && <div><CommercialReadinessPanel quoteId={id} takeOpening={takeOpening} onApproved={() => setReadinessTick((n) => n + 1)} refreshKey={`${q.draft_hash}:${q.updated_at}`} /></div>}
                <details className="rounded-xl border border-slate-200 bg-white px-4 py-2" data-testid="ws-record">
                  <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-semibold text-slate-900">Record: handoff comparison and pricing evidence</summary>
                  <div className="space-y-4 pb-3">
                    {canCommercials && view.indicativeComparison && <IndicativeComparisonPanel c={view.indicativeComparison} />}
                    {canCommercials && view.manualPriceEvidence && <ManualEvidencePanel rows={view.manualPriceEvidence} />}
                  </div>
                </details>
                {auditBudgetRow}
              </>
            ) : null} onGoSignoff={() => document.getElementById("ws-signoff")?.scrollIntoView({ behavior: "smooth" })} onGoApproval={() => goStage(3)} reviewNeeded={costNeedsMark} onMarkReviewed={markReviewed} onDirtyChange={setWsDirty} />
          </>
        )}
        {!workspaceMode && (
        <>
        <div className="mt-4 min-w-0 space-y-6">
        <fieldset disabled={!s2Edit} className="min-w-0 space-y-6 border-0 p-0">
          {/* Hidden steps stay mounted (hidden + inert): the requests and timers started on mount are the same whichever step is shown. A LOCKED step stays mounted too; show-all lists it as heading + reason. */}
          <EstimatorSection wrap={startUx} id="mapping" number={1} title={SECTION_TITLE.mapping} status={sectionStatus("mapping").status} tone={sectionStatus("mapping").tone}><StepPanel railId="s2" stepId="mapping" number={visible2.indexOf("mapping") + 1} title={STAGE2_WIZARD_LABEL.mapping} current={step2Id === "mapping"} showAll={showAllSteps || startUx} headingClassName={startUx ? "sr-only" : "col-span-full"} locked={lockedFor2("mapping")} className="space-y-6">
            {editWarning && <Alert tone="warning"><span data-testid="edit-clears-signoff">{editWarning}</span></Alert>}
            {s2Edit && (
              <div className="flex flex-wrap items-center gap-3" data-testid="step1-first-action">
                <Button variant="secondary" className="min-h-11" onClick={confirmSourceBacked}>Confirm source-backed mappings</Button>
                <span className="text-xs text-slate-700">Confirms the recommended product for every line the price list names. Packages that need your own decision (the LED light and the cup drinker) are not confirmed here: confirm each one below, after reading its composition. Anything it cannot confirm stays listed above.</span>
              </div>
            )}
            {wizard2.steps.find((x) => x.id === "mapping")!.access === "edit" && q.state !== "MANAGER_APPROVED_FINAL" && mappingOpen.length > 0 && (
              <details open className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" data-testid="rep-waiting-banner">
                <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 font-semibold"><span>{q.state === "REP_DRAFT" ? "Needed from you before the Rep can submit" : "Yours to resolve: the Rep has already submitted"}</span><span className="font-normal">· {mappingOpen.length} item{mappingOpen.length === 1 ? "" : "s"}</span></summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 lg:columns-2">{mappingOpen.map((m) => <li key={m} className="break-inside-avoid">{m}</li>)}</ul>
                <p className="mt-1" data-testid="waiting-explain">{q.state === "REP_DRAFT" ? "The Rep cannot submit until these are done. Steps 2 to 4 open once the Rep has submitted." : "These are Estimator items by design. Sign-off stays disabled until they are resolved and the review is marked."}</p>
              </details>
            )}
            <Panel>
              <div className="flex flex-wrap items-center gap-3">
                <PanelTitle>Quote readiness</PanelTitle>
                <Status tone={READY_TONE[rd.state]}>{READINESS_LABEL[rd.state]}</Status>
                {rd.reasons.length > 0 && <span className="text-xs text-slate-700">{rd.reasons.length} open item{rd.reasons.length === 1 ? "" : "s"}</span>}
              </div>
              {rd.reasons.length > 0 && (
                <details className="mt-1" open={mappingOpen.length === 0}>
                  <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold text-primary">Why it is not READY</summary>
                  {rd.estimatorReasons.length > 0 && <><p className="mt-1 text-xs font-semibold text-slate-800">Estimator&apos;s items (yours)</p><ul className="list-disc space-y-0.5 pl-5 text-sm text-red-700" data-testid="reasons-estimator">{rd.estimatorReasons.map((r) => <li key={r}>{nr(r)}</li>)}</ul></>}
                  {rd.repReasons.length > 0 && <><p className="mt-1 text-xs font-semibold text-slate-800">Rep&apos;s items (the Rep resolves these)</p><ul className="list-disc space-y-0.5 pl-5 text-sm text-slate-800" data-testid="reasons-rep">{rd.repReasons.map((r) => <li key={r}>{nr(r)}</li>)}</ul></>}
                </details>
              )}
              <details className="mt-3">
                <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold text-primary">Readiness details</summary>
                <div className="mt-2 grid grid-cols-2 gap-3 md:grid-cols-4">
                  {(Object.keys(CAT_LABEL) as ReadinessCategory[]).map((c) => (
                    <details key={c} className="rounded-lg border border-slate-200 p-3 open:col-span-2 md:open:col-span-2">
                      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2">
                        <span className="text-xs font-medium text-slate-600">{CAT_LABEL[c]}</span>
                        <Status tone={rd.counts[c] > 0 ? CAT_TONE[c] : "neutral"}>{rd.counts[c]}</Status>
                      </summary>
                      {rd.items[c].length === 0 ? <p className="mt-2 text-xs text-slate-600">None.</p> : (
                        <ul className="mt-2 space-y-1 text-xs text-slate-700">{rd.items[c].map((i, n) => <li key={n}><span className="font-medium">{i.label}</span> — {nr(i.detail)}</li>)}</ul>
                      )}
                    </details>
                  ))}
                </div>
                <p className="mt-3 text-xs text-slate-600">Manual-by-design items (feeder / drinker / slat quantities, M75, doors, tank, ventilation scope) only block the quote until the estimator supplies them.</p>
              </details>
            </Panel>

            <Panel>
              <PanelTitle>Line decisions (per room × {cfg.rooms || 0} rooms)</PanelTitle>
              <p className="mt-2 text-sm text-slate-700" data-testid="rep-owned-note">Quantities are the Rep&apos;s (read-only here). You choose the Cin7 product for each line. To change a quantity, return the quotation to the Rep.</p>
              <details className="mt-2 text-sm" data-testid="terms-help">
                <summary className="inline-flex min-h-11 cursor-pointer items-center font-semibold text-primary">What do these terms mean?</summary>
                <dl className="mt-1 max-w-3xl space-y-1 text-slate-800">
                  <div><dt className="inline font-semibold">Source-backed:</dt> <dd className="inline">the price list names a product for this line; it stays a recommendation until you confirm it.</dd></div>
                  <div><dt className="inline font-semibold">Workbook basis:</dt> <dd className="inline">the price comes from the NewQuip price workbook for the chosen pricing basis.</dd></div>
                  <div><dt className="inline font-semibold">Default with override:</dt> <dd className="inline">the system suggests a quantity and the Rep typed a different one, with a reason.</dd></div>
                  <div><dt className="inline font-semibold">Provisional:</dt> <dd className="inline">a temporary value used until a real price or product is confirmed.</dd></div>
                </dl>
              </details>
              <LineDecisionsTable draft={draft} ev={ev} edit={edit} roles={roles} editable={s2Edit} mode="estimator" quantitiesEditable={false} />
            </Panel>

            <Panel>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <PanelTitle>Product mappings</PanelTitle>
              </div>
              <p className="mt-2 text-xs text-slate-600">Established catalogue products (bulk tank, feeder, slat, feed saver mat) are selected automatically; other source-backed SKUs are recommendations until you confirm them. A historic surrogate (e.g. FERAX for FORTIS 1.2) is never substituted.</p>
              <ul className="mt-3 space-y-2 text-sm">
                {ev.calc.lines.filter((l) => l.basis !== "not_selected").map((l) => {
                  const exp = expectedSkuFor(l.itemKey, cfg.feederVariant);
                  const pkg = packageFor(l.itemKey, templateRevisionOf(draft));
                  const confirmed = draft.estimator.confirmedMappings[l.itemKey];
                  const door = l.itemKey === "pvc_door";
                  if (l.itemKey === "penning_package" || pkg?.estimatorPriced) return null;
                  return (
                    <li key={l.itemKey} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                      <span className="text-slate-700">{l.label}</span>
                      {door ? (
                        <select aria-label="Door product" value={confirmed ?? ""} onChange={(e) => edit((d) => { if (e.target.value) d.estimator.confirmedMappings.pvc_door = e.target.value; else delete d.estimator.confirmedMappings.pvc_door; })} className="h-11 rounded-md border border-slate-300 bg-white px-2 text-sm">
                          <option value="">Select door product…</option>
                          {manualSelectionSkusFor("pvc_door", templateRevisionOf(draft)).map((s) => <option key={s} value={s}>{s}</option>)}
                        </select>
                      ) : isOptionalItemKey(l.itemKey) ? (
                        confirmed ? <Status tone="success">Mapped to {confirmed}</Status> : <Status tone="warning">Not chosen - choose the product in the Line decisions table above</Status>
                      ) : pkg && !packageAutoConfirmable(pkg) ? (
                        <PackageOwnConfirmation pkg={pkg} confirmed={draft.estimator.confirmedPackages.includes(l.itemKey)} canEdit={s2Edit}
                          onChange={(yes) => edit((d) => { const rest = d.estimator.confirmedPackages.filter((k) => k !== l.itemKey); d.estimator.confirmedPackages = yes ? [...rest, l.itemKey] : rest; })} />
                      ) : pkg ? (
                        <Status tone={draft.estimator.confirmedPackages.includes(l.itemKey) ? "success" : "warning"}>{draft.estimator.confirmedPackages.includes(l.itemKey) ? "Package confirmed" : "Package unconfirmed"}</Status>
                      ) : (
                        isCatalogueDefaultItem(l.itemKey) && !confirmed && exp ? <Status tone="success">Standard catalogue product {exp} (automatic; checked again at sign-off)</Status>
                          : <Status tone={confirmed && confirmed === exp ? "success" : "warning"}>{confirmed && confirmed === exp ? `Confirmed ${confirmed}` : `Recommended ${exp ?? "—"}`}</Status>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Panel>

            {ev.calc.lines.some((l) => l.itemKey === "penning_package" && l.basis !== "not_selected") && <PenningScopePanel scope={penningScope(cfg)} />}

            {isEstimator && !final && templateRevisionOf(draft) === TEMPLATE_REVISION_LEGACY && <TemplateRevisionPanel quoteId={id} disabled={dirty} onAdopted={reloadQuote} />}

            {(budget?.lines ?? []).some((b) => ["unmapped", "not_in_price_source", "supplier_quote_required", "package_unconfirmed", "package_incomplete"].includes(b.status) || b.pricedBy === "estimator_resolution") && (
              <Panel>
                <PanelTitle>Manual quotation prices — exceptions to the approved price source</PanelTitle>
                <p className="mt-2 text-xs text-slate-600">A line the price source cannot price (no SKU yet, not in the workbook, or a zero price needing a supplier quote) is never quoted at R0. Enter the commercial unit price and why (e.g. “Supplier quote dated … for this product; the price source has no usable price”). It is an exceptional quote input: it is labelled as manual wherever it appears, recorded with who entered it and when, shown to the approver, and never written back to Cin7 or the price snapshot. Only an Estimator or Manager can enter one.</p>
                <div className="mt-4 space-y-4">
                  {(budget?.lines ?? []).filter((b) => ["unmapped", "not_in_price_source", "supplier_quote_required", "package_unconfirmed", "package_incomplete"].includes(b.status) || b.pricedBy === "estimator_resolution").map((b) => {
                    const k = b.itemKey as GrowerItemKey;
                    const r = draft.estimator.priceResolutions[k];
                    return (
                      <div key={b.itemKey} className="grid items-end gap-3 md:grid-cols-[minmax(14rem,1.4fr)_minmax(8rem,1fr)_minmax(0,36rem)]">
                        <div><div className="text-sm font-medium text-slate-900">{b.label}</div><div className="text-xs text-amber-700">{nr(b.reason)}</div></div>
                        <NumField label="Unit price" ariaLabel={`Unit price for ${b.label}`} unit="R ex VAT" value={r?.unitPriceExVat ?? null} onChange={(v) => edit((d) => { d.estimator.priceResolutions = { ...d.estimator.priceResolutions, [k]: { unitPriceExVat: v ?? 0, reason: d.estimator.priceResolutions[k]?.reason ?? "" } }; })} />
                        <TextField label="Reason" ariaLabel={`Reason for the manual price of ${b.label}`} value={r?.reason ?? ""} onChange={(v) => edit((d) => { d.estimator.priceResolutions = { ...d.estimator.priceResolutions, [k]: { unitPriceExVat: d.estimator.priceResolutions[k]?.unitPriceExVat ?? 0, reason: v } }; })} hint={r && !r.reason.trim() ? "A reason is required before this price is used." : undefined} />
                        {r?.by && <span className="text-xs text-slate-600 md:col-span-3">Entered by {r.by}{r.at ? ` at ${formatSast(r.at)}` : ""}</span>}
                      </div>
                    );
                  })}
                </div>
              </Panel>
            )}

            {!canCommercials && scopePanel}
            {!canCommercials && totalsPanel}
          </StepPanel></EstimatorSection>
        </fieldset>

          {canCommercials && (
            <EstimatorSection wrap={startUx} id="costs" number={2} title={SECTION_TITLE.costs} status={sectionStatus("costs").status} tone={sectionStatus("costs").tone}><StepPanel railId="s2" stepId="costs" number={visible2.indexOf("costs") + 1} title={STAGE2_WIZARD_LABEL.costs} current={step2Id === "costs"} showAll={showAllSteps || startUx} headingClassName={startUx ? "sr-only" : "col-span-full"} locked={lockedFor2("costs")} className="space-y-6">
              {editWarning && <Alert tone="warning"><span data-testid="edit-clears-signoff-costs">{editWarning}</span></Alert>}
              {costNextAction && <CostVerifyBanner action={costNextAction} />}
              {(roles.has("estimator") || roles.has("manager")) && !startUx && (
                <div data-supplier-pricing={p2Status ? "primary" : "optional"}>
                  <Disclosure testId="disc-supplier-pricing" forceOpen={!!p2Status} title={p2Status ? "Supplier pricing and verification" : "Supplier pricing (Estimator workspace)"} summary={p2Status ? "The supplier costs, exchange rates, freight and markup this quotation is priced from, and their independent verification." : "Supplier, currency, cost, exchange rate and forward cover, freight, markup and margin per SKU; original versus revised price. Off unless you switch it on for this quotation."}>
                    <EstimatorPricingPanel quoteId={id} takeOpening={takeOpening} unsaved={dirty} editable={s2Edit} refreshKey={`${q.draft_hash}|${q.revision}|${q.state}`} reload={() => { void getGrowerQuoteAction(id).then((r) => { if (r.ok && r.data) adopt(r.data, true); }); }} />
                  </Disclosure>
                </div>
              )}
              {/* Everything below the supplier-pricing workspace stays Estimator-only: it keeps the disabled fieldset. The workspace itself sits OUTSIDE it (its editing controls are gated by `editable`) so a Manager can run the independent verification. */}
              {/* The legacy Cin7 cost capture sits OUTSIDE the Stage-2 disabled fieldset: each of its controls is gated by role (Estimator mutations, Manager waiver), so a Manager can use the waiver the server allows them. */}
              {!poc && !p2Status && !startUx && (<Disclosure testId="disc-cost-capture" title="Cin7 cost capture and FX rates" summary={costingIncomplete ? (marginInfo && marginInfo.missing > 0 ? `Costs are incomplete for ${marginInfo.missing} line${marginInfo.missing === 1 ? "" : "s"}: capture or enter them here` : `Costing is incomplete: ${costingReason ?? "supplier costs are unresolved"}`) : "Latest supplier prices from Cin7, exchange rates and exceptions"} attention={costingIncomplete}>
                {final ? <CostPanel quoteId={id} roles={costPanelRoles} /> : <CostPanel quoteId={id} unsaved={dirty} previewDraft={dirty ? previewedFor : null} roles={costPanelRoles} />}
              </Disclosure>)}
              <fieldset disabled={!s2Edit} className="min-w-0 space-y-6 border-0 p-0">
              {!p2Status && marginInfo && marginInfo.exempt.length > 0 && <p className="text-sm text-slate-800" data-testid="est-priced-note">Estimator-priced (no supplier cost by design): {marginInfo.exempt.join("; ")}. They keep the margin indicative; they are not missing costs.</p>}
              {totalsPanel}
              {/* The detail sits in labelled disclosures (closed unless something needs attention); they stay mounted, so nothing is requested differently. */}
              <Disclosure testId="disc-scope" title="Physical scope" summary="What will be supplied and installed, line by line (read-only evidence)">{scopePanel}</Disclosure>
              {!p2Status && budget && !startUx && (
                <Disclosure testId="disc-margin" title="Margin detail" summary={marginIncomplete ? `${marginLabel}: ${marginNote}` : "Product, package, section and project margins (price-list basis)"} attention={marginIncomplete || incompleteOverrides}>
                  <div aria-busy={recalculating}><MarginPanel budget={budget} draft={draft} final={final} frozen={q.accepted_baseline?.internalMargin} editable={s2Edit} edit={edit} /></div>
                </Disclosure>
              )}
              {!final && !p2Status && <Alert tone="info">SKU mapping and Cin7 cost capture open after approval.</Alert>}
              </fieldset>
              {p2Status && (
                <LegacyCostingDisclosure defaultOpen={incompleteOverrides}>
                  <CostPanel quoteId={id} roles={costPanelRoles} {...(final ? {} : { unsaved: dirty, previewDraft: dirty ? previewedFor : null })} />
                  {budget && <fieldset disabled={!s2Edit} className="min-w-0 border-0 p-0"><MarginPanel budget={budget} draft={draft} final={final} frozen={q.accepted_baseline?.internalMargin} editable={s2Edit} edit={edit} /></fieldset>}
                  {!final && <p className="text-xs text-slate-700">SKU mapping and the Cin7 latest-supplier-price capture work on the frozen physical scope, so they open for the Estimator once the quotation is approved.</p>}
                </LegacyCostingDisclosure>
              )}
            </StepPanel></EstimatorSection>
          )}
        </div>

        {canCommercials && (
          <EstimatorSection wrap={startUx} id="final" number={3} title={SECTION_TITLE.final} status={sectionStatus("final").status} tone={sectionStatus("final").tone}><StepPanel railId="s2" stepId="final" number={visible2.indexOf("final") + 1} title={STAGE2_WIZARD_LABEL.final} current={step2Id === "final"} showAll={showAllSteps || startUx} headingClassName={startUx ? "sr-only" : "col-span-full"} locked={lockedFor2("final")} className="mt-6 space-y-6">
            <Panel>
              <h3 className="sr-only">Final review</h3>
              <div className="mt-3" data-testid="cost-ack">
                {costNeedsMark && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <Button type="button" id="cost-ack-btn" aria-describedby="cost-ack-explain" className="min-h-11" onClick={markReviewed}>Mark reviewed &amp; continue</Button>
                    <p id="cost-ack-explain" className="min-w-0 flex-1 text-sm text-slate-800">{ACK_EXPLAIN}</p>
                  </div>
                )}
                {costAcknowledged && <p id="cost-ack-done" tabIndex={-1} className="text-sm font-semibold text-slate-900 outline-none focus-visible:ring-2 focus-visible:ring-primary" data-testid="cost-ack-done">Marked reviewed for this session (not saved - repeat after a reload before signing off). It is not a sign-off.</p>}
                {finalStepDone && !costAcknowledged && <p className="text-sm font-semibold text-slate-900" data-testid="final-reviewed">{final ? "Reviewed and approved." : "Reviewed: the Estimator sign-off is current."}</p>}
                {finalBlocked && (
                  <div className="space-y-2">
                    <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="cost-ack-blocked">{finalBlockText}</p>
                    {isEstimator && q.state === "ESTIMATOR_REVIEW" && <p className="text-sm text-slate-800">If it has to go back instead, use <button type="button" className="inline-flex min-h-11 items-center font-semibold text-primary underline" onClick={() => goStep2Id("signoff")}>Sign-off or return</button> to return it to the Rep.</p>}
                  </div>
                )}
              </div>
              {commercial && !commercial.complete && (
                <details open className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" data-testid="not-commercially-ready">
                  <summary className="flex min-h-11 cursor-pointer items-center font-semibold">{commercial.headline}</summary>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">{commercial.items.map((x) => <li key={x.text}><b>{x.owner}:</b> {x.text}</li>)}</ul>
                </details>
              )}
              {isEstimator && !poc && q.state === "ESTIMATOR_REVIEW" && <div className="mt-4" data-testid="bx-note"><BaselineExceptionNote view={view.baselineException} /><UnmappedTypedPriceNote view={view.baselineException} /></div>}
              {costingSrv?.acceptedIncomplete && <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" data-testid="costing-accepted-incomplete">{costingAcceptedIncompleteText(costingSrv.acceptedIncomplete)}</p>}
              <FinalReviewChecklist items={finalChecklist} />
              {isEstimator && q.state === "ESTIMATOR_REVIEW" && <p className="mt-3 text-xs text-slate-700" data-testid="session-only-note">&ldquo;Mark reviewed&rdquo; is kept on this screen for this session only: it is not saved, and after a reload you mark it again. Signing off needs it in the same session, so repeat it after a reload. Returning the quote to the Rep never does.</p>}
            </Panel>
          </StepPanel></EstimatorSection>
        )}
        </>
        )}

        {!startUx && !wsStage2 && signoffBlock}

        {!showAllSteps && !workspaceMode && !startUx && (
        <div className="sticky bottom-0 z-10 -mx-4 mt-6 flex flex-wrap items-end justify-between gap-3 border-t border-slate-200 bg-white px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:-mx-6 md:px-6" data-testid="step-buttons">
          {step2Cur > 1 ? <Button type="button" variant="secondary" className="min-h-11" onClick={() => goStep2Id(visible2[step2Cur - 2])}>Back</Button> : <span />}
          {(() => {
            const nextId = visible2[step2Cur];
            if (!nextId) return <span />;
            const nx = step2Access(nextId);
            if (nx.access === "locked") return (
              <div className="flex max-w-xl flex-col items-end gap-1">
                <Button type="button" className="min-h-11" disabled aria-describedby="next-why">Next: {STAGE2_WIZARD_LABEL[nextId]}</Button>
                <p id="next-why" className="text-right text-sm text-amber-900" data-testid="next-blocked">{nx.blockedBy.join(" ")}</p>
              </div>
            );
            // On Final review there is NO plain Next for the Estimator until the review is marked: "Mark reviewed & continue" (in the panel) is the only way forward. A viewer who cannot mark it just navigates.
            if (step2Id === "final" && (costNeedsMark || (finalBlocked && isEstimator))) return <span />;
            // A viewer who cannot act here (Manager, observer) only INSPECTS: the way on is secondary and records nothing. A Rep has nothing to do in Stage 2 at all: no way on, only back to their own stage.
            if (!isEstimator && !roles.has("manager") && roles.has("rep")) return <span />;
            return <Button type="button" variant={isEstimator ? "primary" : "secondary"} className="min-h-11" onClick={() => goStep2Id(nextId)}>Next: {STAGE2_WIZARD_LABEL[nextId]}</Button>;
          })()}
          {!isEstimator && !roles.has("manager") && roles.has("rep") && <Button type="button" variant="secondary" className="min-h-11" onClick={() => goStage(1)}>Return to Stage 1</Button>}
        </div>
        )}
        </>
  ) : null;
  return (
    <main className={pageContainerClass("data")}>
      {/* One compact line instead of the large page header: the title stays (the page's h1), then the way back and the quotation reference. */}
      <div className="-mt-2 flex flex-wrap items-center gap-x-3 text-sm" data-testid="quote-header">
        <h1 className="sr-only">{SOLUTION_BUILDER_MODULE.label}</h1>
        <Link href="/newquip-grower" className="inline-flex min-h-11 items-center text-primary hover:underline">← Quotes</Link>{!uxChrome && <span className="text-sm text-slate-700">· {q.quote_ref} <span className="text-slate-600">rev {q.revision}</span></span>}
      </div>

      {/* The price and margin summary stays in view while the form scrolls. It always shows the same figures as the Totals below (the live preview of unsaved edits). */}
      {(!uxChrome || previewFailure || dirty) && <div className="top-0 z-10 mt-3 rounded-lg border border-slate-200 bg-white px-4 py-2 shadow-sm md:sticky" data-testid="quote-summary-bar" aria-busy={recalculating}>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 max-sm:flex-nowrap max-sm:gap-x-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs uppercase tracking-wide text-slate-700 max-sm:sr-only">Calculation</span>
            <Status tone={commercial && !commercial.complete && rd.state === "READY" ? "warning" : stage === 1 ? (repReady ? "success" : "neutral") : READY_TONE[rd.state]}>{commercial && !commercial.complete && rd.state === "READY" ? "Indicative: not commercially ready" : stage === 1 ? (repReady ? "Complete" : "In progress") : READINESS_LABEL[rd.state]}</Status>
            {previewFailure ? <Status tone="danger">Recalculation failed - figures are out of date</Status> : dirty && <Status tone="warning">Preview of unsaved edits</Status>}
            {commercial && !commercial.complete && stage !== 2 && <span data-testid="commercial-chip"><Status tone="warning">{commercial.headline}</Status></span>}
          </div>
          <dl className={`flex flex-wrap items-end gap-x-8 gap-y-1 max-sm:gap-x-3 ${workspaceMode && stage === 2 ? "hidden" : ""}`} data-testid="calc-banner-figures">
            <div><dt className="text-xs uppercase tracking-wide text-slate-700 max-sm:text-[10px] max-sm:leading-tight" data-testid="total-caption">{awaitingLines > 0 ? `Indicative total (${awaitingLines} line${awaitingLines === 1 ? "" : "s"} await the Estimator)` : totalIndicative ? "Indicative total (ex VAT)" : "Quote total (ex VAT)"}</dt><dd className={`whitespace-nowrap text-xl font-bold tabular-nums ${previewFailure ? "text-slate-700 line-through decoration-1" : "text-slate-900"}`}>{totalCents == null ? "—" : fmtCents(totalCents)}{staleCue && <span className="ml-2 text-sm font-semibold no-underline" data-testid="summary-stale">{staleCue}</span>}</dd></div>
            {budget && !budget.incomplete && <div className="max-sm:hidden"><dt className="text-xs uppercase tracking-wide text-slate-700">Total (inc VAT)</dt><dd className="whitespace-nowrap text-lg font-semibold tabular-nums text-slate-900">{fmtZar(budget.totals.totalIncTax)}</dd></div>}
            {budget && view.viewer.canViewCommercials && stage < 4 && <div><dt className="text-xs uppercase tracking-wide text-slate-700">{marginLabel}</dt><dd className="whitespace-nowrap text-lg font-semibold tabular-nums text-slate-900">{fmtPctShown}{marginNote && <span className="block whitespace-normal text-xs font-normal text-amber-800 max-sm:hidden" data-testid="summary-margin-note">{marginNote}</span>}</dd></div>}
          </dl>
        </div>
      </div>}

      {q.state !== "MANAGER_APPROVED_FINAL" && stage <= 2 && !uxChrome && !previewFailure && <PricingFeedbackNote feedback={pricingFeedback(budget, { canViewCommercials: !!view.viewer.canViewCommercials })} />}

      <ActionFeedback state={acts.stateOf("page")} floating />

      {!uxChrome && topNotices}
      {!uxChrome && <StageNav compact={stage <= 2} hideNext={stage === 2} stages={stagesView} current={here} viewing={stage} onSelect={goStage} previewable={previewable} viewer={{ roles: view.viewer.roles, state: q.state, estimatorOpen: mappingOpen.length, signedOff: s2Base.signoff === "current" }} />}
      {uxChrome && !wsStage2 && (
        <PhaseHeader name={draft.siteName || "Quotation"} reference={`${q.quote_ref} rev ${q.revision}`} customer={draft.customerName || "Customer"} rooms={cfg.rooms || 0} basis="Project pricing"
          status={workflowNow().status} tone={workflowNow().tone}
          figures={(() => { const cap = totalCaption({ final, awaitingLines, incomplete: !!budget?.incomplete, confirmed: q.customer_confirmed_cents != null && totalCents === q.customer_confirmed_cents }); return [
            // The BUDGET estimate is the primary price while the quotation is still being prepared; the older figure is labelled for what it is (the hand-off / verified-basis amount, which leaves provisional and unpriced lines out).
            ...(view.budgetPricing && !final ? [{ label: view.budgetPricing.incomplete ? "Priced subtotal" : view.budgetPricing.totalBasis === "provisional" ? "Provisional budget estimate (ex VAT)" : "Budget estimate (ex VAT)", value: rand(view.budgetPricing.estimatedTotalExVat ?? view.budgetPricing.subtotalExVat), note: view.budgetPricing.incomplete ? `Not a total: ${view.budgetPricing.unpricedItems.length > 0 ? `${view.budgetPricing.unpricedItems.length} unpriced` : "under review"}${view.budgetPricing.counts.provisional > 0 ? `, ${view.budgetPricing.counts.provisional} provisional` : ""}.` : view.budgetPricing.counts.provisional > 0 ? `${view.budgetPricing.counts.provisional} provisional line${view.budgetPricing.counts.provisional === 1 ? "" : "s"}, most likely to change.` : s2Base.signoff === "current" && q.state !== "REP_DRAFT" ? "Every line priced; signed off by the Estimator." : "Every line priced; the Estimator still verifies it.", tone: "warn" as const, testId: "phase-header-budget" }] : []),
            { labelTestId: dirty || previewFailure ? undefined : "total-caption", label: view.budgetPricing && !final ? "Hand-off figure" : cap.label, value: budget ? rand(budget.totals.subtotalExTax) : "—", note: view.budgetPricing && !final ? handoffFigureNote(view.budgetPricing) : (cap.note ?? undefined), tone: final ? "ok" as const : "warn" as const, testId: "phase-header-total" },
            { label: final ? "Rep-confirmed amount" : "Rep-confirmed", value: q.customer_confirmed_cents == null ? "none yet" : randCents(q.customer_confirmed_cents), note: q.customer_confirmed_cents != null && !final ? "Not an approved price." : undefined, testId: "phase-header-confirmed" },
            ...(budget && !budget.incomplete ? [{ label: "Total (inc VAT)", value: rand(budget.totals.totalIncTax) }] : []),
          ]; })()}
          strip={roleBar()}
          phases={<div data-testid="stage-nav"><PhaseStepper stages={stagesView} viewing={stage} onSelect={goStage} flow={phaseFlow} /></div>}
          details={<ApprovalHistory docType="QUOTE" docId={id} label="Show the approval history" />} />
      )}
      {uxChrome && !wsStage2 && topNotices}
      {uxChrome && !wsStage2 && stage >= 4 && (() => {
        const sent = p4Sent;
        const acc = acceptanceTile({ final, requires: gate.requires, accepted: gate.accepted, status: gate.status, evidenceNeeded: gate.evidenceNeeded });
        const canAccept = p4CanAccept;
        const canHand = final && (!!q.project_id || !gate.requires || gate.accepted);
        const p4 = phaseWorkflow(stagesView, phaseFlow)[3].statusText;
        const items: Phase4Item[] = [
          { id: "quotation", label: "Customer quotation", status: !final ? "Waiting for approval" : sent ? "Sent to the customer" : gate.blocked ? "Not sent yet" : p4, tone: !final ? "wait" : sent ? "ok" : "open", unlock: "Unlocks when the Manager approves the quotation.", available: final, current: stage === 4, onOpen: () => goStage(4) },
          { id: "acceptance", label: "Customer acceptance", status: !canAccept ? "Not started" : acc.status, tone: !canAccept ? "wait" : acc.tone, unlock: final ? "Unlocks once the final quotation has been sent to the customer." : "Unlocks after the quotation is approved and sent.", available: canAccept, current: stage === 5, onOpen: () => goStage(5) },
          { id: "handover", label: "Project handover", status: q.project_id ? "Project created" : canHand ? "Ready to hand over" : "Not started", tone: q.project_id ? "ok" : canHand ? "open" : "wait", unlock: "Unlocks once the customer has accepted the quotation.", available: canHand, current: stage === 6, onOpen: () => goStage(6) },
        ];
        // The readiness card is rendered by the delivery panel (it owns the data) into this slot, so it sits directly under the shared header, above the status tiles.
        return <><div ref={setCardSlot} className="mt-3 empty:hidden" data-testid="handover-slot" /><div className="mt-3"><Phase4Steps items={items} /></div></>;
      })()}

      {!wsStage2 && !startUx && !(phaseUx && stage === 3) && !readOnlyP1 && pricingNotice}

      {view.returnInfo?.destination === "ESTIMATOR" && !view.viewer.canViewCommercials && q.state === "ESTIMATOR_REVIEW" && stage === 1 && <p role="status" className="mt-3 text-sm text-slate-800" data-testid="rep-with-estimator">{returnNoticeText(view.returnInfo, fmtCents).headline}</p>}
      {/* D-21: the Estimator/Manager see WHY the Manager sent it back on whichever stage they land on (the notice is not tied to Stage 2); off Stage 2 it points to the review. */}
      {canCommercials && q.state === "ESTIMATOR_REVIEW" && <EstimatorReturnNotice info={view.returnInfo} fmt={fmtCents} onOpenReview={stage === 2 ? undefined : () => goStage(2)} />}
      {stage > 1 && !startUx && !wsStage2 && !(phaseUx && stage >= 3) && (roles.has("estimator") || roles.has("manager")) && <div className="mt-3"><CommercialReadinessPanel quoteId={id} takeOpening={takeOpening} onApproved={() => setReadinessTick((n) => n + 1)} refreshKey={`${q.draft_hash}:${q.updated_at}`} /></div>}
      {gated1 && <p role="status" aria-live="polite" className="mt-4 text-sm text-slate-700" data-testid="stage1-shell">Preparing your quotation steps…</p>}
      {readOnlyP1 && (
        <ReadOnlyPhase1 compact primary={{ label: q.customer_confirmed_cents != null && q.state !== "REP_DRAFT" ? (final ? "Approved amount (ex VAT)" : "Amount submitted for approval (ex VAT)") : "Total (ex VAT)", value: q.customer_confirmed_cents != null && q.state !== "REP_DRAFT" ? fmtCents(q.customer_confirmed_cents) : p1Totals.exVat == null ? "—" : fmtZar(p1Totals.exVat), note: `Revision ${q.revision}. The figures below are selling amounts only.` }} owner="the Rep" heading={repSubmitted ? (final ? "Approved" : s2Base.signoff === "current" ? "With the Manager" : "With the Estimator") : undefined} waitingNote={repSubmitted ? "Submitted revision " + q.revision + (totalCents != null ? ` at ${fmtCents(totalCents)} ex VAT` : "") + `. Next step: ${s2Base.signoff === "current" ? "the Manager approves it or returns it to you" : "the Estimator signs it off or returns it to you"}. It comes back to you only if it is returned, with the reason and what to correct; your action will then appear here.` : undefined} statusLine={p1StatusLine} customer={draft.customerName} contact={null} site={draft.siteName} rooms={cfg.rooms || 0} extras={p1Extras} lines={p1Lines} charges={p1Charges} totals={p1Totals}
          nextLabel={isEstimator && workspaceMode ? "Open Cost & Verify" : roles.has("manager") && q.state === "ESTIMATOR_REVIEW" ? "Open the approval decision" : null} onNext={() => goStage(isEstimator && workspaceMode ? 2 : 3)} moreDetail={repSummary} />
      )}
      {readOnlyP1 && view.budgetPricing && (
        <details className="mt-4 rounded-xl border border-slate-200 bg-white px-4 py-1" data-testid="budget-estimate-secondary">
          <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-semibold text-slate-900">Budget estimate, and how it compares with the submitted amount</summary>
          <div className="pb-3"><PricingStatusSummary titled submittedByItem={Object.fromEntries((budget?.lines ?? []).filter((l) => l.status === "priced" && l.revenueExTax != null).map((l) => [l.itemKey, l.revenueExTax as number]))} view={view.budgetPricing} submittedExVat={q.customer_confirmed_cents != null && q.state !== "REP_DRAFT" ? q.customer_confirmed_cents / 100 : null} signedOff={s2Base.signoff === "current" && q.state !== "REP_DRAFT"} warning={demoPresetQuantityKeys(draft).length > 0 ? DEMO_PRESET_QUANTITY_NOTICE : null} /></div>
        </details>
      )}
      {stage === 1 && !readOnlyP1 && (
        <div hidden={gated1} inert={gated1}>
          {wizard.returned && (
            <div className={phaseUx ? "mt-4 rounded-xl border-2 border-amber-500 bg-amber-50 px-5 py-4 text-sm text-amber-950" : "mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"} role="status" data-testid="returned-banner">
              <p className="font-semibold">Returned to the Rep (revision {q.revision})</p>
              {effectInfo?.confirmationCleared && effectInfo.previousCents != null && effectInfo.newCents != null ? (
                <p className="mt-1 font-medium" data-testid="return-amount-change">The total changed from {fmtCents(effectInfo.previousCents)} to {fmtCents(effectInfo.newCents)}; the customer&apos;s confirmation was withdrawn: reconfirm the new amount with the customer and submit again.{effectInfo.approvalSyncError ? ` The approval request could not be updated: ${effectInfo.approvalSyncError}` : ""}</p>
              ) : serverReturn ? (
                <>
                  <p className="mt-1" data-testid={serverReturn.kind === "AMOUNT_CHANGED" ? "return-amount-change" : "return-reason"}>{returnNoticeText(serverReturn, fmtCents).detail}</p>
                  {returnNoticeText(serverReturn, fmtCents).action && <p className="mt-1">{returnNoticeText(serverReturn, fmtCents).action}</p>}
                </>
              ) : returnInfo ? (
                <>
                  <p className="mt-1" data-testid="return-reason">Returned by {returnInfo.by} on {formatSast(returnInfo.at)}: &ldquo;{returnInfo.reason}&rdquo;</p>
                  <p className="mt-1">Fix what the Estimator described, then submit again.</p>
                </>
              ) : returnRead === "none" && q.customer_confirmed_cents == null ? (
                // Nothing was described: the approval request was withdrawn / superseded because the total changed after the Estimator's review. Only already-loaded state is used.
                <p className="mt-1 font-medium" data-testid="return-withdrawn">The total changed after the Estimator&apos;s review, so the customer&apos;s confirmation was withdrawn. Reconfirm the current amount ({totalCents == null ? "not available yet" : fmtCents(totalCents)}) with the customer, then submit again (step 5).</p>
              ) : (
                <>
                  <p className="mt-1">The Estimator or Manager sent this quotation back for corrections. Returned by the Estimator/Manager - see Approval history for the reason.</p>
                  <p className="mt-1">Fix what the Estimator described, then submit again.</p>
                </>
              )}
              <RepChangesPanel changes={view.repChanges} fmt={fmtCents} reason={serverReturn && serverReturn.kind === "RETURN" ? serverReturn.reason : null} />
              {phaseUx && (
                <div className="mt-3 border-t border-amber-300 pt-3" data-testid="reconfirm-steps">
                  {(() => { const submitOpen = stepAccess("submit").access !== "locked"; const target = submitOpen ? "submit" : nextOpen; return target && target !== stepId ? <div className="mt-2"><Button type="button" className="min-h-11" onClick={() => goStep(target)} data-testid="go-submit">{submitOpen ? "Go to the submit step" : "Go to the next step to finish"}</Button></div> : null; })()}
                </div>
              )}
              <div className="mt-2"><ApprovalHistory docType="QUOTE" docId={id} label="Show the full approval history" /></div>
            </div>
          )}
        </div>
      )}

      {startUx && budget && (
        <div className="mt-2 flex flex-col gap-4" data-testid="supplier-costing-start">
          {nextInline}
          <CostStartPanel quoteId={id} budget={budget} confirmedCents={q.customer_confirmed_cents} canEdit={s2Edit} pausedReason={dirty ? "You have unsaved changes below. Save them first: starting supplier costing reloads the quotation and would discard them." : null} reload={reloadQuote} onDirtyChange={setWsDirty} onUseLegacy={() => setLegacyOpen(true)} />
          {s2Edit && signoffBlock}
          <details className="rounded-xl border border-slate-200 bg-white" data-testid="supporting-details">
            <summary className="min-h-11 cursor-pointer px-4 py-3 text-base font-bold text-slate-900">Supporting details</summary>
            <div className="flex flex-col gap-4 px-4 pb-4">
              {s2Edit && <EstimatorPricedList budget={budget} />}
              <h3 className="pt-2 text-base font-bold text-slate-900" data-testid="estimator-checklist-intro">Readiness checks and supporting detail</h3>
              {stage > 1 && (roles.has("estimator") || roles.has("manager")) && <div><CommercialReadinessPanel quoteId={id} takeOpening={takeOpening} onApproved={() => setReadinessTick((n) => n + 1)} refreshKey={`${q.draft_hash}:${q.updated_at}`} /></div>}
              {pricingNotice}
              <div data-testid="start-save-row">{s2Edit && saveRow("")}{s2Edit && saveWhy && <p className="mt-1 text-sm text-slate-800" data-testid="start-save-why">{saveWhy}</p>}</div>
              {stage2Block}
              {auditBudgetRow}
            </div>
          </details>
        </div>
      )}
      {startMode && legacyOpen && (
        <div className="mt-4"><Alert tone="info"><span data-testid="legacy-costing-note">You opened the older costing panel on purpose.</span> <button type="button" className="min-h-11 font-semibold text-blue-800 underline" onClick={() => setLegacyOpen(false)} data-testid="back-to-workspace">Back to the Estimator workspace</button></Alert></div>
      )}
      {repPhase2 && (
        <section className="mt-4 rounded-xl border border-slate-200 bg-white px-5 py-4" data-testid="phase2-readonly">
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-600">Phase 2 · Cost &amp; Verify · read-only</p>
          <p className="mt-1 text-sm text-slate-700" data-testid="stage2-status-line">Next: the Estimator checks the costing and signs off or returns it. There is nothing for you to do in this phase; if it comes back to you the Estimator will say what to correct.</p>
        </section>
      )}
      {stage === 2 && !repPhase2 && !startUx && !wsStage2 && !isEstimator && nextInline && <div className="mt-4" data-testid="stage2-waiting">{nextInline}</div>}
      {stage === 2 && !repPhase2 && !startUx && (
        <>
          {!wsStage2 && <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm" data-testid="stage2-owner">
            <span className="font-semibold text-slate-900">Stage 2 is the Estimator&apos;s review.</span>
            <span role="status" aria-live="polite" className="text-slate-800" data-testid="stage2-status-line">{wizard2.statusLine}</span>
            <OwnerTag role={wizard2.nextOwner} />
            {commercial && !commercial.complete && <span data-testid="commercial-chip" className="max-w-full max-sm:hidden [&>span]:whitespace-normal"><Status tone="warning">{commercial.headline}</Status></span>}
            {commercial && !commercial.complete && <span className="sm:hidden" data-testid="commercial-chip-short"><Status tone="warning">Not commercially ready ({commercial.items.length} item{commercial.items.length === 1 ? "" : "s"})</Status></span>}
          </div>}
          {amountChange.changed && q.state === "ESTIMATOR_REVIEW" && !workspaceMode && <div className="mt-2"><Alert tone="warning"><span data-testid="total-changed">{amountChange.text}</span></Alert></div>}
          {!wsStage2 && repSummary}
          {!workspaceMode && canCommercials && view.indicativeComparison && <IndicativeComparisonPanel c={view.indicativeComparison} />}
          {!workspaceMode && canCommercials && !poc && view.manualPriceEvidence && <ManualEvidencePanel rows={view.manualPriceEvidence} />}
          {req2No !== null && req2No > visible2.length && <p className="mt-3 text-sm text-slate-800" data-testid="step-unavailable">That step is not available to you, so the first step is shown.</p>}
          {activationEligible && budget && <ActivationPanel quoteId={id} budget={budget} confirmedCents={q.customer_confirmed_cents} canEdit={s2Edit} reload={reloadQuote} onDirtyChange={setWsDirty} />}
          {!workspaceMode && (
          <StepRail dense oneLineNotes id="s2" ariaLabel="Costing and review steps" steps={railSteps2View} currentId={step2Id} onSelect={goStep2}
            moreActions={(
              <>
                <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-slate-800"><input type="checkbox" className="size-6" checked={showAllSteps} onChange={(e) => setShowAllSteps(e.target.checked)} /> Show all steps</label>
                {next2Open
                  ? <Button type="button" variant="secondary" className="min-h-11" onClick={() => goStep2(next2Open)}>Next incomplete step</Button>
                  : <span className="text-sm text-slate-700" data-testid="all-steps-complete">{signedNow ? "Signed off. Next: Manager approval (Stage 3)." : q.state === "ESTIMATOR_REVIEW" && isEstimator ? "Next: sign off or return the quotation." : q.state === "REP_DRAFT" && isEstimator ? (mappingOpen.length > 0 ? "Next: choose the products listed above, then save." : "Nothing is left for you until the Rep submits.") : "Nothing is left for you in this stage."}</span>}
                </>
            )}
            actions={(s2Edit || dirty) ? saveRow("") : undefined} />
          )}
        </>
      )}

      {!wsStage2 && saveFeedback}
      {sampleNote && stage === 1 && <p role="status" aria-live="polite" className="mt-2 text-sm text-slate-800" data-testid="sample-note">{sampleNote}</p>}

      {/* ───────────── 1 · CONFIGURATION (the Rep's five-step wizard) ───────────── */}
      {stage === 1 && !readOnlyP1 && (
        <div hidden={gated1} inert={gated1} className="mt-4 rounded-xl border border-slate-300 bg-white p-4 max-sm:p-3" data-testid="configure-submit-card">
          <StepRail variant="nested" title="Configure & Submit" id="s1" ariaLabel="Configuration steps" steps={railSteps1} currentId={stepId} onSelect={goStep}
            moreActions={(
              <>
                <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-slate-800"><input type="checkbox" className="size-6" checked={showAllSteps} onChange={(e) => setShowAllSteps(e.target.checked)} /> Show all steps</label>
                {nextOpen
                  ? <Button type="button" variant="secondary" className="min-h-11" onClick={() => goStep(nextOpen)}>Next incomplete step</Button>
                  : (wizard.submitted || wizard.steps.filter((x) => x.access === "edit").every((x) => x.status === "complete")) ? <span className="text-sm text-slate-700" data-testid="all-steps-complete">{wizard.submitted ? "Rep preparation complete - next: Estimator." : "Every step you can act on is complete."}</span> : null}
                {editable && <p className="text-xs text-slate-600 sm:hidden" data-testid="saving-rules-mobile">Customer and contact save as you choose them. Everything else saves when you press Save draft.</p>}
              </>
            )}
            actions={(
              <>
                {saveRow("")}
                {editable && <p className="text-xs text-slate-600 max-sm:hidden" data-testid="saving-rules">Customer and contact save as you choose them. Everything else saves when you press Save draft.</p>}
              </>
            )} />
          {nextInline && stepId !== "submit" && nextInline}
        <fieldset disabled={!stage1Edit} className="mt-2 min-w-0 border-0 p-0 [&_section.rounded-lg]:p-4! max-sm:[&_section.rounded-lg]:p-3! [&_input:not([type=checkbox]):not([type=radio])]:min-h-11 [&_select]:min-h-11 [&_textarea]:min-h-11" data-testid="stage1-layout">
          {/* Hidden steps stay mounted (hidden + inert), so the requests made on mount are the same whichever step is shown. A LOCKED step stays mounted too; show-all lists it as heading + reason. */}
          <StepPanel railId="s1" stepId="customer" number={1} title={STAGE1_STEP_LABEL.customer} current={stepId === "customer"} showAll={showAllSteps} locked={lockedFor("customer")} className={stepPanelCls}>
            <Panel>
              <p className="text-sm text-slate-700">Search Cin7 for the customer, then choose who the quotation goes to. Choosing is saved at once.</p>
              {customerFacts.loaded && !customerFacts.available && (
                <div className="mt-4 grid gap-4 md:grid-cols-3"><TextField label="Customer" value={draft.customerName} onChange={(v) => edit((d) => { d.customerName = v; })} hint="Typed name, used only because Cin7 customer lookup is not available yet." /></div>
              )}
              <CustomerPanel quoteId={id} takeOpening={takeOpening} editable={stage1Edit} onPicked={onCustomerChanged} onFacts={onCustomerFacts} />
          {q.state === "REP_DRAFT" && (
            <div className="mt-3 text-xs text-slate-700" data-testid="estimator-note">
              {estimatorWorkOpen && <>Some products must be mapped and priced by an Estimator before this quotation can be submitted - you can finish your part first; we will show exactly what is waiting on them.{" "}
                <details className="inline"><summary className="inline-flex min-h-11 cursor-pointer items-center font-medium text-primary underline">Why?</summary><span className="ml-1">Which Cin7 product each item is, and any manual price, are chosen by an Estimator, not by the Rep. Review (step 4) lists what is waiting on them and how many.</span></details>{" "}</>}
              The customer must also confirm the quotation total with you before you submit (you record this at the last step).
            </div>
          )}
            </Panel>
          </StepPanel>

          <StepPanel railId="s1" stepId="site" number={2} title={STAGE1_STEP_LABEL.site} current={stepId === "site"} showAll={showAllSteps} locked={lockedFor("site")} className={`${stepPanelCls} xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]`}>
            <Panel>
              <PanelTitle>Site &amp; pricing basis</PanelTitle>
              <div className="mt-4 grid gap-4">
                <TextField label="Site / project name" error={err("siteName")} onBlur={() => touch("siteName")} value={draft.siteName} onChange={(v) => edit((d) => { d.siteName = v; })} />
                {/* Project pricing only for the Rep (owner decision). The standard price-list basis stays in the engine and on existing quotations, and returns when it can use Cin7 selling prices. */}
                <div>
                  <div className="text-sm font-medium text-slate-800">Pricing basis</div>
                  <div className="mt-1 text-sm text-slate-900">{QUOTE_TYPE_NEUTRAL[draft.quoteType]}</div>
                </div>
              </div>
            </Panel>
            <Panel>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <PanelTitle>Room measurements — describe ONE room</PanelTitle>
                {stage1Edit && <Button variant="secondary" size="sm" className="min-h-11" onClick={() => askSample("measurements")}>Load sample measurements</Button>}
              </div>
              <p className="mt-1 text-sm text-slate-700">{ROOMS_HELP}</p>
              {stage1Edit && <p className="mt-1 text-xs text-slate-600">“Load sample measurements” fills {SAMPLE_MEASUREMENTS_FILLS}. Nothing is saved until you press Save draft.</p>}
              {confirmSample === "measurements" && <SampleConfirm what="the room measurements" onYes={() => runSample("measurements")} onNo={() => setConfirmSample(null)} />}
              <div className="mt-4 grid gap-4 sm:grid-cols-3">
                <NumField label="Length" error={err("lengthM")} onBlur={() => touch("lengthM")} unit="m" value={cfg.lengthM || null} onChange={(v) => edit((d) => { d.config.lengthM = num(v); })} />
                <NumField label="Width" error={err("widthM")} onBlur={() => touch("widthM")} unit="m" value={cfg.widthM || null} onChange={(v) => edit((d) => { d.config.widthM = num(v); })} />
                <NumField label="Number of rooms" error={err("rooms")} onBlur={() => touch("rooms")} value={cfg.rooms || null} onChange={(v) => edit((d) => { d.config.rooms = num(v); })} hint="Multiplies every per-room quantity" />
                <NumField label="Total pens" error={err("totalPens")} onBlur={() => touch("totalPens")} unit="per room" value={cfg.totalPens || null} onChange={(v) => edit((d) => { d.config.totalPens = num(v); })} />
                <NumField label="Hospital pens" error={err("hospitalPens")} onBlur={() => touch("hospitalPens")} unit="per room" value={cfg.hospitalPens} onChange={(v) => edit((d) => { d.config.hospitalPens = num(v); })} />
                <NumField label="Pigs per room" error={err("pigsPerRoom")} onBlur={() => touch("pigsPerRoom")} value={cfg.pigsPerRoom || null} onChange={(v) => edit((d) => { d.config.pigsPerRoom = num(v); })} hint="±600 is per room" />
              </div>
              <p className="mt-3 text-sm text-slate-600">
                Room floor area: <strong className="tabular-nums">{ev.calc.derived.floorAreaM2 == null ? "—" : `${Math.round(ev.calc.derived.floorAreaM2 * 1000) / 1000} m²`}</strong>
                {" "}· minimum lights per room = ceil(area ÷ 25) = <strong>{lineByKey.get("led_light")?.defaultQuantityPerRoom ?? "—"}</strong>
              </p>
            </Panel>
          </StepPanel>

          <StepPanel railId="s1" stepId="equipment" number={3} title={STAGE1_STEP_LABEL.equipment} current={stepId === "equipment"} showAll={showAllSteps} locked={lockedFor("equipment")} className={stepPanelCls}>
            <div className="col-span-full flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <p className="text-sm text-slate-700 max-sm:hidden">Choose the system and options, then enter the quantities and charges.</p>
              {stage1Edit && view.viewer.demoPreset && (
                <div className="flex flex-wrap items-center gap-2">
                  <details className="text-xs text-slate-600"><summary className="inline-flex min-h-11 cursor-pointer items-center font-medium text-primary underline">What does this fill?</summary>
                    <p className="max-w-xl">“Load UAT demonstration preset” fills {RECOMMENDED_CONFIG_FILLS}. These are test values, not approved engineering quantities. Nothing is saved until you press Save draft.</p></details>
                  <span className="rounded bg-amber-100 px-2 py-1 text-xs font-semibold uppercase tracking-wide text-amber-900" data-testid="uat-demo-badge">UAT DEMONSTRATION</span>
                  <Button variant="secondary" size="sm" className="min-h-11" onClick={() => askSample("recommended")}>Load UAT demonstration preset</Button>
                </div>
              )}
            </div>
            {confirmSample === "recommended" && <div className="col-span-full"><SampleConfirm what="the equipment selections, quantities and overrides" onYes={() => runSample("recommended")} onNo={() => setConfirmSample(null)} /></div>}
            <div className="col-span-full grid min-w-0 items-start gap-6 xl:grid-cols-2">
            <Panel>
              <PanelTitle>Equipment selections</PanelTitle>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <Select label="CCM feeder variant" error={productChangePending ? PRODUCT_CHANGE_REFUSED : err("feederVariant")} helperText={`One feeder, two variants. Capacity ${CCM_FEEDER_CAPACITY_PIGS} pigs per feeder. ${stage1Edit && !canMap ? PRODUCT_CHANGE_NOTE : ""}`} value={cfg.feederVariant ?? "STANDARD"} onChange={(e) => edit((d) => { d.config.feederVariant = e.target.value as "STANDARD" | "WINDOW"; delete d.estimator.confirmedMappings.feeder; })}>
                  <option value="STANDARD">Standard — PNQ082</option>
                  <option value="WINDOW">With window — PNQ082-WINDOW</option>
                </Select>
                <Select label="PVC door size" error={err("doorSize")} helperText="Each size has its own Budget price." value={cfg.doorSize ?? ""} onChange={(e) => edit((d) => { d.config.doorSize = (e.target.value || null) as DoorSize | null; })}>
                  <option value="">Select…</option>
                  <option value="2.1x1.2">{DOOR_SIZES["2.1x1.2"].label} (NQ3444)</option>
                  <option value="2.1x1.0">{DOOR_SIZES["2.1x1.0"].label} (NQ3444-B)</option>
                </Select>
                <Select label="Penning pig size" error={err("penningPigSize")} onBlur={() => touch("penningPigSize")} value={cfg.penningPigSize ?? ""} onChange={(e) => edit((d) => { d.config.penningPigSize = (e.target.value || null) as PenningPigSize | null; })}>
                  <option value="">Select…</option>
                  {(Object.keys(PIG_SIZE_LABEL) as PenningPigSize[]).map((k) => <option key={k} value={k}>{PIG_SIZE_LABEL[k]}</option>)}
                </Select>
                {productChangePending && <div className="sm:col-span-2" data-testid="product-change-control"><Button type="button" variant="secondary" className="min-h-11" onClick={undoProductChange}>Undo this change</Button></div>}
                <NumField label="Penning running metres" error={err("penningRunningMetresPerRoom")} onBlur={() => touch("penningRunningMetresPerRoom")} unit="per room" value={cfg.penningRunningMetresPerRoom} onChange={(v) => edit((d) => { d.config.penningRunningMetresPerRoom = v; })} hint="Running metres, not m²" />
                <NumField label="Slatted floor area (context only)" error={err("slattedFloorAreaM2")} onBlur={() => touch("slattedFloorAreaM2")} unit="m², one room" value={cfg.slattedFloorAreaM2} onChange={(v) => edit((d) => { d.config.slattedFloorAreaM2 = v; })} hint="Never converted to a slat quantity — you enter the quantity below" />
              </div>
            </Panel>

            <Panel>
              <PanelTitle>Optional equipment</PanelTitle>
              <p className="mt-1 text-sm text-slate-700">Tick what the customer wants included. {stage1Edit && !canMap ? `${PRODUCT_CHANGE_NOTE} ` : ""}{VENTILATION_SCOPE_STATUS}: no fan, cooling or controller rule is invented, so you enter the quantity below once an item is included.</p>
              <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                {(Object.keys(OPTIONAL_LABELS) as OptionalItemKey[]).map((k) => {
                  const on = cfg.optionalEquipment[k];
                  return (
                    <li key={k}>
                      <label className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm ${on ? "border-primary bg-primary-subtle text-slate-900" : "border-slate-300 bg-white text-slate-700"}`}>
                        <span className="flex items-center gap-2"><input type="checkbox" className="size-6" checked={on} onChange={(e) => edit((d) => { d.config.optionalEquipment[k] = e.target.checked; })} /> {OPTIONAL_LABELS[k]}</span>
                        <span className={`text-xs font-semibold ${on ? "text-primary" : "text-slate-600"}`} data-testid={`optional-state-${k}`}>{on ? "Included" : "Not included"}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              {cfg.optionalEquipment.pad_cooling && (
                <div className="mt-3 grid gap-3 sm:grid-cols-2" data-testid="cooling-length-field">
                  <NumField label="Pad cooling system length" error={err("coolingSystemLengthM")} onBlur={() => touch("coolingSystemLengthM")} unit="metres, one system" value={cfg.coolingSystemLengthM ?? null} onChange={(v) => edit((d) => { d.config.coolingSystemLengthM = v; })} hint="The cooling parts are worked out from this length. Over 20 m the plumbing quantities double. Enter the number of systems as the quantity." />
                </div>
              )}
            </Panel>
            </div>

            <Panel className="col-span-full">
              <CollapsibleSection testId="section-charges" title="Charges &amp; assumptions" chip={chargeChip} attention={chargeOpen > 0}>
                <p className="mt-1 text-sm text-slate-700">Enter the amounts for this quotation (ex VAT). Each says who usually supplies it.</p>
                <ChargesSection draft={draft} edit={edit} />
              </CollapsibleSection>
            </Panel>

            <Panel className="col-span-full">
              <CollapsibleSection testId="section-quantities" title={`Quantities (per room × ${cfg.rooms || 0} rooms)`} chip={qtyChip} attention={qtyOpen > 0}>
                <p className="mt-1 text-sm text-slate-700">Enter the quantity for each item the system needs you to confirm. Product choices and manual quotation prices belong to the Estimator{estChoices > 0 ? ` (waiting on the Estimator: ${estChoices})` : ""}.</p>
                {ev.calc.valid || ev.calc.lines.length > 0
                  ? <LineDecisionsTable draft={draft} ev={ev} edit={edit} roles={roles} editable={stage1Edit} mode="rep" quantitiesEditable />
                  : <p className="mt-3 text-sm text-amber-900">Finish the room measurements in step 2 to see the quantities.</p>}
              </CollapsibleSection>
            </Panel>

            <Panel className="col-span-full">
              <CollapsibleSection testId="section-exclusions" title="Exclusions" chip={exclChip} attention={blankExclusionKeys.length > 0}>
                <ExclusionsSection draft={draft} ev={ev} edit={edit} />
              </CollapsibleSection>
            </Panel>
          </StepPanel>
        </fieldset>

        {/* Steps 4 and 5 are outside the form fieldset, so their navigation works for every role. */}
        <StepPanel railId="s1" stepId="review" number={4} title={STAGE1_STEP_LABEL.review} current={stepId === "review"} showAll={showAllSteps} locked={lockedFor("review")} className="mt-6 grid min-w-0 gap-6">
          <Stage1Review awaiting={awaiting} draft={draft} floorAreaM2={ev.calc.derived.floorAreaM2} totalLabel={totalCents == null ? "—" : fmtCents(totalCents)} derived={stage1} steps={wizard.steps} customer={customerFacts} canEdit={q.state === "REP_DRAFT" && roles.has("rep")}
            quantities={ev.calc.lines.filter((l) => l.basis !== "not_selected" && !l.exclusionReason && l.projectQuantity != null).map((l) => ({ label: l.label.split(" (")[0], qty: l.projectQuantity as number }))} onGoStep={goStep} />
        </StepPanel>

        <StepPanel railId="s1" stepId="submit" number={5} title={STAGE1_STEP_LABEL.submit} current={stepId === "submit"} showAll={showAllSteps} locked={lockedFor("submit")} className="mt-6 grid min-w-0 gap-6">
          <Panel>
            <PanelTitle>{STAGE1_STEP_LABEL.submit}</PanelTitle>
            {repFinalStep && !wizard.submitted && (
              <div className="mt-3 space-y-3" data-testid="review-budget-submit">
                <PricingStatusSummary view={view.budgetPricing} signedOff={s2Base.signoff === "current" && q.state !== "REP_DRAFT"} warning={demoPresetQuantityKeys(draft).length > 0 ? DEMO_PRESET_QUANTITY_NOTICE : null} />
                <BudgetQuotationPanel quoteId={id} takeOpening={takeOpening} canAct={roles.has("rep")} dirty={dirty} refreshKey={`${q.draft_hash}:${q.updated_at}`} embedded onPriced={() => { void reloadQuote(); }} />
              </div>
            )}
            {wizard.submitted ? (
              <div className="mt-2 space-y-3" data-testid="rep-complete">
                <p className="text-sm font-semibold text-slate-900">Rep preparation complete - next: {wizard.nextOwner}</p>
                <p className="text-sm text-slate-800" data-testid="submit-state">{final ? "Submitted and approved." : "Submitted: the quote is with the Estimator for review."}</p>
                {q.customer_confirmed_cents != null && <ConfirmationPanel quoteId={id} takeOpening={takeOpening} amountLabel={fmtCents(q.customer_confirmed_cents)} canAct={false} ready loading={false} refreshKey={`${q.revision}:${q.state}:${q.updated_at}`} recorded onConfirm={() => undefined} />}
                <Button type="button" variant="secondary" className="min-h-11" onClick={() => goStage(final ? 3 : 2)}>{final ? "Open Manager approval" : "Open Estimator review"}</Button>
              </div>
            ) : (
              <div className="mt-2">
                <p className="text-sm text-slate-700 max-sm:hidden">Final step for the Rep. The Estimator reviews the costing next.</p>
                {unpricedHandoffAvailable ? (
                  <div className="mt-3">
                    <UnpricedHandoffPanel canAct={roles.has("rep") && q.state === "REP_DRAFT"} ready={repReady} loading={phaseUx ? false : acts.isPending("send")} otherBusy={phaseUx ? isWorking : isWorking && !acts.isPending("send")}
                      onSubmit={(ackd) => act(() => sendGrowerQuoteUnpricedToEstimatorAction(id, ackd), "Submitted to the Estimator: no customer price is recorded yet. The Estimator will establish the price, then you confirm the calculated amount with the customer.", "send", (v) => v.quote.state === "ESTIMATOR_REVIEW", 1, OP.submitToEstimator)} />
                  </div>
                ) : (
                <div className="mt-3">
                  <ConfirmationPanel quoteId={id} takeOpening={takeOpening} amountLabel={totalCents == null ? null : fmtCents(totalCents)} canAct={roles.has("rep") && q.state === "REP_DRAFT"} ready={repReady} indicativeLines={totalIndicative ? awaiting.lines : 0} incompleteText={view.budgetPricing && view.budgetPricing.counts.provisional + view.budgetPricing.counts.unpriced > 0 ? null : (incompleteEstimate?.text ?? null)} basisNote={view.budgetPricing && view.budgetPricing.counts.provisional + view.budgetPricing.counts.unpriced > 0 ? `Hand-off figure (verified basis), NOT the Budget estimate above. Leaves out ${view.budgetPricing.counts.provisional} provisional and ${view.budgetPricing.counts.unpriced} unpriced item${view.budgetPricing.counts.unpriced === 1 ? "" : "s"}.` : null} loading={phaseUx ? false : acts.isPending("send")} otherBusy={phaseUx ? isWorking : isWorking && !acts.isPending("send")} refreshKey={`${q.revision}:${q.state}:${q.updated_at}`} recorded={false}
                    onConfirm={(c) => act(() => sendGrowerQuoteToEstimatorAction(id, totalCents!, c), "Submitted to the Estimator: the customer's price confirmation is recorded and the Estimator has been notified.", "send", (v) => v.quote.state === "ESTIMATOR_REVIEW", 1, OP.submitToEstimator)} />
                </div>
                )}
              </div>
            )}
            <ActionFeedback state={acts.stateOf("send")} />
          </Panel>
        </StepPanel>

        {!showAllSteps && (
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3" data-testid="step-buttons">
            {stepNo > 1 ? <Button type="button" variant="secondary" className="min-h-11" onClick={() => goStepId(STAGE1_STEP_IDS[stepNo - 2])}>Back</Button> : <span />}
            {nextStep1 && nextStep1Locked && (
              <div className="flex max-w-xl flex-col items-end gap-1">
                {/* aria-disabled (not `disabled`) so that TRYING to go on is a signal: it marks this step's fields as touched and their problems appear at the fields. Nothing else happens. */}
                <Button type="button" className={`min-h-11 ${nextStep1Locked.access === "locked" ? "opacity-50" : ""}`} aria-disabled={nextStep1Locked.access === "locked" || undefined} aria-describedby={nextStep1Locked.access === "locked" ? "next-why" : undefined} onClick={() => { if (nextStep1Locked.access === "locked") { if (stepId === "site" || stepId === "equipment") touch(...STEP_FIELD_KEYS[stepId]); return; } goStepId(nextStep1); }}>Next: {STAGE1_STEP_LABEL[nextStep1]}</Button>
                {nextStep1Locked.access === "locked" && <p id="next-why" className="text-right text-sm text-amber-900" data-testid="next-blocked">{nextStep1Locked.blockedBy.join(" ")}</p>}
              </div>
            )}
          </div>
        )}
        </div>
      )}

      {/* ───────────── 2 · ESTIMATOR REVIEW ───────────── */}
      {!startUx && stage2Block}

      {/* ───────────── 3 · MANAGER APPROVAL (a read-only signed-off workspace and the Manager's decision; nothing editable) ───────────── */}
      {stage === 3 && (
        <div className="mt-6 space-y-6" data-testid="stage3-workspace">
          {nextInline && stage === 3 && !phaseUx && <div className="-mt-3">{nextInline}</div>}
          {phaseUx ? (
            <ManagerDecision decider="a Manager" statusLine={phase3State(phaseFactsNow)} totals={p1Totals} confirmed={q.customer_confirmed_cents == null ? null : fmtCents(q.customer_confirmed_cents)} onOpenWork={() => goStage(2)} verification={p2Status ? { required: p2Status.required, verified: p2Status.verified } : null}
              margin={canCommercials && !poc && budget ? (p2Status ? { value: fmtPctShown, note: p2Status.verified >= p2Status.required && p2Status.complete ? "Supplier costs independently verified" : "Indicative: supplier costs not yet independently verified" } : { value: "Not verified", note: "Supplier costing is not on for this quotation, so there is no verified margin. The price-list margin is indicative only and is not shown as a result." }) : null}
              signoff={{ by: q.estimator_signoff_by_email ?? null, at: q.estimator_signoff_at ? formatSast(q.estimator_signoff_at) : null, state: s2Base.signoff === "current" ? "current" : s2Base.signoff === "stale" ? "stale" : "none" }}
              evidence={(canCommercials && view.manualPriceEvidence ? view.manualPriceEvidence : []).map((e) => ({ label: e.label, recorded: e.state === "recorded" }))}
              exceptions={distinctDecisionBlockers([...approveBlockers.map((b) => b.text), ...(commercial && !commercial.complete && commercial.headline ? [commercial.headline] : [])])} />
          ) : (
            <>
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm" data-testid="stage3-owner">
            <span className="font-semibold text-slate-900">Stage 3 is the Manager&apos;s decision.</span>
            <span role="status" aria-live="polite" className="text-slate-800" data-testid="stage3-status-line">{wizard3.statusLine}</span>
            <OwnerTag role={wizard3.nextOwner} />
          </div>
          {!poc && commercial && !commercial.complete && <Alert tone="warning"><span data-testid="s3-commercial">{commercial.headline}</span></Alert>}
            </>
          )}
          {phaseUx && !(roles.has("manager") && q.state === "ESTIMATOR_REVIEW" && s2Base.signoff === "current") ? (
            // No Manager decision to take now (waiting for the Estimator, or you are not a Manager): the status strip says who has it, so no empty or disabled approval box is shown.
            final ? <Status tone="success">Manager approved — final</Status> : null
          ) : (
          <div id="decision-actions" tabIndex={-1} className="scroll-mt-4 outline-none" data-testid="decision-actions"><Panel>
            <PanelTitle>Manager approval</PanelTitle>
            <p className="mt-1 text-xs text-slate-600">Only a Manager can decide.</p>
            {q.state === "ESTIMATOR_REVIEW" && !poc && !phaseUx && <ApprovalChecklist items={approvalChecklist} onGoStage={goStage} />}

            <div className={phaseUx ? "sr-only" : undefined}>
            {approveNotReady && !poc && <div id={`${uid}-approve-notready`}><Alert tone="danger"><span data-testid="approve-not-ready">{rd.state !== "READY" ? <>Cannot approve: {rd.reasons[0] ?? "Open items remain."}{rd.reasons.length > 1 ? ` (+${rd.reasons.length - 1} more)` : ""}</> : null}{approveCostingOpen ? <>{rd.state !== "READY" ? " " : ""}Cannot approve: costing incomplete. {costingReason ?? "Supplier costs are unresolved."}</> : null}{commercial && !commercial.complete ? ` ${commercial.headline}.` : ""} Return it to the Estimator.</span></Alert></div>}
            {approveSignoffMissing && <div id={`${uid}-approve-signoff`}><Alert tone="info">Cannot approve: awaiting Estimator sign-off.</Alert></div>}
            {approveSignoffStale && <div id={`${uid}-approve-stale`}><Alert tone="warning">Cannot approve: the Estimator sign-off is out of date.</Alert></div>}
            {q.state === "ESTIMATOR_REVIEW" && dirty && <div id={`${uid}-approve-dirty`}><Alert tone="warning" >Cannot approve: save or discard your unsaved edits.</Alert></div>}
            </div>
            <div className="mt-5 space-y-3 border-t border-slate-100 pt-5">
              {q.state === "ESTIMATOR_REVIEW" && (
                <>
                  {roles.has("manager") && <div className="max-w-xl"><TextField label="Return to rep — reason" value={returnReason} onChange={setReturnReason} hint="Required only when you return the quotation instead of approving it. Say what must be corrected; it is recorded in the Approval history." /></div>}
                  {view.baselineException && !poc && <BaselineExceptionBlock view={view.baselineException} revision={q.revision} draftHash={q.draft_hash} pending={acts.isPending("approve")}
                    canDecide={!isWorking && roles.has("manager") && !!q.estimator_signoff_hash && q.estimator_signoff_hash === q.draft_hash && !dirty}
                    blockedWhy={!roles.has("manager") ? "Only a Manager can accept this exception." : !q.estimator_signoff_hash || q.estimator_signoff_hash !== q.draft_hash ? "Waiting for the Estimator's sign-off on the current quotation." : dirty ? "Save or discard your edits first." : isWorking ? "Another action is in progress. Please wait." : undefined}
                    onApprove={(request) => act(() => approveGrowerQuoteAction(id, { baselineException: request }), "Approved with a recorded exception. The accepted baseline is frozen; the Project can now be created.", "approve", (v) => v.quote.state === "MANAGER_APPROVED_FINAL", undefined, OP.approveQuotation)} />}
                  <div className="flex flex-wrap items-center gap-3">
                    {poc ? (
                      <Button variant="primary" className="min-h-12 px-6 text-base" data-testid="poc-approve" loading={acts.isPending("approve")} disabled={isWorking || !roles.has("manager") || !q.estimator_signoff_hash || q.estimator_signoff_hash !== q.draft_hash || dirty}
                        onClick={() => act(() => approveGrowerQuoteAction(id), "Approved. Continuing as the Rep.", "approve", (v) => v.quote.state === "MANAGER_APPROVED_FINAL", undefined, OP.approveQuotation)}>Approve &amp; Continue</Button>
                    ) : (<Button variant={bxRequired ? "secondary" : "primary"} className="min-h-11" loading={acts.isPending("approve")} disabled={isWorking || !roles.has("manager") || approveBlockers.length > 0} aria-describedby={[approveDescribedBy, bxRequired && `${uid}-approve-bx`, bxBlocking.length > 0 && `${uid}-approve-map`].filter(Boolean).join(" ") || undefined}
                      onClick={() => act(() => approveGrowerQuoteAction(id), "Approved. The accepted baseline is frozen; the Project can now be created.", "approve", (v) => v.quote.state === "MANAGER_APPROVED_FINAL", undefined, OP.approveQuotation)}>Approve</Button>)}
                    {roles.has("manager") && (<>
                      <Button variant="secondary" className="min-h-11" loading={acts.isPending("return-mgr")} aria-describedby={returnWhy ? "return-mgr-why" : undefined} disabled={isWorking || !returnReason.trim()} onClick={() => act(() => returnGrowerQuoteToRepAction(id, returnReason), "Returned to the rep as a new revision.", "return-mgr", (v) => v.quote.state === "REP_DRAFT", undefined, OP.returnToRep)}>Return to rep (reject)</Button>
                      {q.estimator_signoff_hash && (
                        <Button variant="secondary" className="min-h-11" loading={acts.isPending("return-est")} aria-describedby={returnWhy ? "return-mgr-why" : undefined} disabled={isWorking || !returnReason.trim()} onClick={() => act(() => returnGrowerQuoteToEstimatorAction(id, returnReason), "Returned to the estimator. Their sign-off is withdrawn and must be given again; the quote and its history are kept.", "return-est", (v) => !v.quote.estimator_signoff_hash, undefined, OP.returnToEstimator)}>Manager: return to estimator</Button>
                      )}
                    </>)}
                  </div>
                  {roles.has("manager") && <p className="text-xs text-slate-700" data-testid="return-owners">To rep: new revision, resubmitted. To estimator: sign-off withdrawn.</p>}
                  {!poc && bxBlocking.length > 0 && <DisabledReason id={`${uid}-approve-map`}>Approval is unavailable: {bxBlocking.map((b) => b.label).join(", ")} {bxBlocking.length === 1 ? "needs" : "need"} an active library mapping. The Manager exception covers only M75 / penning systems{(view?.baselineException?.items.length ?? 0) > 0 ? ", and is offered only once these are mapped" : ""}.</DisabledReason>}
                  {!poc && bxRequired && <DisabledReason id={`${uid}-approve-bx`}>Plain approval is unavailable: use &quot;Approve with recorded exception&quot;.</DisabledReason>}
                  {isWorking && <DisabledReason id={`${uid}-approve-busy`}>Another action is in progress. Please wait.</DisabledReason>}
                  {roles.has("manager") && <DisabledReason id="return-mgr-why">{returnWhy ? `Return buttons: ${returnWhy.charAt(0).toLowerCase()}${returnWhy.slice(1)}` : undefined}</DisabledReason>}
                  {!roles.has("manager") && <p id={`${uid}-approve-role`} className="text-sm text-slate-700">Final approval needs the Manager role.</p>}
                </>
              )}
              {q.state === "REP_DRAFT" && <p className="text-sm text-slate-700">This quotation is with the Rep ({q.revision > 1 ? "returned as a new revision" : "not yet sent for review"}).</p>}
              {final && <Status tone="success">Manager approved — final</Status>}
            </div>
            <ActionFeedback state={firstActive("approve", "return-mgr", "return-est")} />
          </Panel></div>
          )}
          <SupportingDetail wrap={phaseUx} label={supportingDetailLabel(canCommercials)}>
          {phaseUx && (roles.has("estimator") || roles.has("manager")) && <CommercialReadinessPanel quoteId={id} takeOpening={takeOpening} onApproved={() => setReadinessTick((n) => n + 1)} refreshKey={`${q.draft_hash}:${q.updated_at}`} />}
          {repSummary}
          {canCommercials && !poc && view.manualPriceEvidence && <ManualEvidencePanel rows={view.manualPriceEvidence} />}
          <EstimatorResult signedOffBy={q.estimator_signoff_by_email} signedOffAt={q.estimator_signoff_at} signoffCurrent={s2Base.signoff === "current"} totalCents={totalCents} confirmedCents={q.customer_confirmed_cents}
            costing={canCommercials && !poc && budget ? { estimatedCost: shownMargin?.cost ?? budget.totals.estimatedCost, marginPct: shownMargin?.pct ?? budget.totals.overallMarginPct } : null} priceExceptions={poc ? [] : priceExceptions} costOverrides={poc ? [] : costOverrideRows} showPriceDetail={canCommercials && !poc}
            marginUnknown={canCommercials && !!budget && (marginIncomplete || budget.incomplete || budget.totals.overallMarginPct == null)} missingCostLines={marginIncomplete && marginInfo!.missing > 0 ? marginInfo!.missing : null} estimatorPricedLines={marginInfo?.exempt.length ?? 0} largestLines={canCommercials ? largestLines : null} />
          </SupportingDetail>
          <Panel>
            <PanelTitle>Approval history and decisions</PanelTitle>
            <div className="mt-2"><ApprovalHistory docType="QUOTE" docId={id} label="Show the timestamped approval history (also on the Approvals page)" /></div>
          </Panel>
        </div>
      )}

      {/* ───────────── 4 · CUSTOMER QUOTATION ───────────── */}
      {hold(stage) && (
        <div className="mt-6" data-testid="stage-loading">
          {gateError
            ? <Alert tone="danger">{gateError} <button type="button" className="ml-2 underline" onClick={() => { setGateError(null); setGateTry((n) => n + 1); }}>Try again</button></Alert>
            : <p className="text-sm text-slate-600" role="status">Loading the current status of this quotation…</p>}
        </div>
      )}
      {stage === 4 && !hold(4) && (
        <div className="mt-6 space-y-6">
          <h2 className="text-xl font-bold text-slate-900" data-testid="phase4-heading">Customer &amp; Handover</h2>
          {(!final || !q.accepted_baseline) && <HandoverNotReady readiness={firstUnmetPrerequisite({ state: q.state, signedOff: s2Base.signoff === "current", final })} onGoPhase={(ph) => goStage(ph as StageId)} onOpenAcceptance={p4CanAccept ? () => goStage(5) : undefined} />}
          {final && q.accepted_baseline && <DeliveryPanel seed={seedIfBound(panelSeed, seedKey)} onSeedUsed={dropPanelSeed} quoteId={id} contractCents={q.accepted_baseline.contractCents} onGate={applyGate} viewerIsRep={roles.has("rep")} viewer={{ estimator: roles.has("estimator"), manager: roles.has("manager") }} onGoPhase={(ph) => goStage(ph as StageId)} onResolved={() => setReadinessTick((n) => n + 1)} cardSlot={uxChrome && !wsStage2 ? cardSlot : undefined} refreshKey={readinessTick} onOpenAcceptance={p4CanAccept ? () => goStage(5) : undefined} />}
        <Panel>
          {!summary ? (
            <Alert tone="warning">The customer summary appears once the quote is complete (READY). Resolve the items on the Estimator review tab.</Alert>
          ) : (
            <div className="mx-auto max-w-3xl">
              <h3 className="mb-3 text-sm font-bold text-slate-900" data-testid="customer-summary-heading">Customer summary (preview)</h3>
              <p className="text-xs uppercase tracking-wide text-slate-600">Newquip Agri Supplies · Quotation {q.quote_ref}{q.revision > 1 ? ` (revision ${q.revision})` : ""}</p>
              <h2 className="mt-1 text-xl font-bold text-slate-900">Grower house — {draft.siteName}</h2>
              <p className="text-sm text-slate-600">Prepared for {draft.customerName} · {cfg.rooms} room{cfg.rooms === 1 ? "" : "s"}</p>
              <table className="mt-5 w-full text-sm">
                <thead><tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-600"><th scope="col" className="py-2 text-left">Scope</th><th scope="col" className="py-2 text-right">Amount (ex VAT)</th></tr></thead>
                <tbody>
                  {summary.sections.map((s) => (
                    <tr key={s.title} className="border-b border-slate-100 align-top"><td className="py-3 pr-4"><div className="font-medium text-slate-900">{s.title}</div><div className="text-xs text-slate-600">{s.scope}</div></td><td className="py-3 text-right tabular-nums whitespace-nowrap">{fmtZar(s.amountExVat)}</td></tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr><td className="pt-3 text-right text-slate-600">Subtotal</td><td className="whitespace-nowrap pt-3 text-right tabular-nums">{fmtZar(summary.subtotalExVat)}</td></tr>
                  <tr><td className="text-right text-slate-600">VAT 15%</td><td className="whitespace-nowrap text-right tabular-nums">{fmtZar(summary.vat)}</td></tr>
                  <tr><td className="pt-1 text-right font-semibold text-slate-900">Total</td><td className="whitespace-nowrap pt-1 text-right text-lg font-bold tabular-nums">{fmtZar(summary.totalIncVat)}</td></tr>
                </tfoot>
              </table>
              {(draft.estimator.assumptions.trim() || Object.values(cfg.exclusions ?? {}).some((r) => r.trim())) && <p className="mt-4 text-xs font-semibold text-slate-900" data-testid="summary-internal-notes">Internal notes below: they are not on the customer document.</p>}
              {draft.estimator.assumptions.trim() && <p className="mt-4 text-xs text-slate-600"><strong>Assumptions (internal):</strong> {draft.estimator.assumptions}</p>}
              {Object.entries(cfg.exclusions ?? {}).filter(([, r]) => r.trim()).length > 0 && <p className="mt-2 text-xs text-slate-600"><strong>Excluded items (internal):</strong> {Object.keys(cfg.exclusions ?? {}).filter((k) => cfg.exclusions![k as GrowerItemKey]?.trim()).join(", ").replace(/_/g, " ")}</p>}
              <p className="mt-6 text-xs text-slate-600">Summary view — individual stock lines are kept on the internal estimator view. Not an e-signature.</p>
            </div>
          )}
        </Panel>
        </div>
      )}

      {/* ───────────── 5 · CUSTOMER ACCEPTANCE ───────────── */}
      {stage === 5 && !hold(5) && (
        <div className="mt-6 space-y-6">
          <h2 className="text-xl font-bold text-slate-900" data-testid="phase4-heading">Customer &amp; Handover</h2>
          {!final && <Alert tone="info">Acceptance opens once the quotation is issued.</Alert>}
          {final && !gate.requires && !acceptanceBanner && <Alert tone="info">This quotation was approved before customer acceptance was introduced, so it is grandfathered: a Project does not depend on a recorded acceptance. A response can still be recorded if the customer gives one.</Alert>}
          {final && acceptanceBanner && <AcceptanceStatusBanner banner={acceptanceBanner} />}
          {final && q.accepted_baseline && <AcceptancePanel seed={seedIfBound(panelSeed, seedKey)} onSeedUsed={dropPanelSeed} quoteId={id} onGate={applyGate} />}
        </div>
      )}

      {/* ───────────── 6 · PROJECT HANDOVER ───────────── */}
      {stage === 6 && !hold(6) && (
        <div className="mt-6 space-y-6">
          {final && q.accepted_baseline && (
            <p className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm text-slate-900" data-testid="stage6-next">
              {q.project_id ? "Project created. Next: run billing and fulfilment in the Project."
                : gate.requires && !gate.accepted ? "Next: the customer's verified acceptance (Stage 5) is needed before the Project can be created. The Manager then creates it."
                : !roles.has("manager") ? "Next: the Manager creates the Project from the accepted quotation."
                : "Next: create the Project from the accepted quotation (the button below)."}
            </p>
          )}
          {!final || !q.accepted_baseline ? <Alert tone="info">Project handover opens once the quotation is approved{gate.requires ? " and the customer has accepted the issued quotation" : ""}. The full Projects module is not duplicated here.</Alert> : (
                      <Panel>
              <PanelTitle>{gate.requires && !gate.accepted ? "Approved commercial baseline (frozen). The customer has not accepted yet." : "Accepted commercial baseline (frozen)"}</PanelTitle>
              <dl className="mt-3 grid gap-x-8 gap-y-3 text-sm md:grid-cols-2 xl:grid-cols-4">
                {[
                  ["Total contract value (ex VAT)", fmtCents(q.accepted_baseline.contractCents)],
                  ["Template", q.accepted_baseline.template.name],
                  ["Quote revision", String(q.accepted_baseline.quote.revision)],
                  ["Pricing basis", view.viewer.canViewCommercials ? q.accepted_baseline.pricing.basis : QUOTE_TYPE_NEUTRAL[draft.quoteType]],
                  ...(view.viewer.canViewCommercials && q.accepted_baseline.physicalCostEstimate?.incomplete && q.accepted_baseline.physicalCostEstimate.costBasis?.incompleteAccepted ? [["Costing", costingAcceptedIncompleteText(q.accepted_baseline.physicalCostEstimate.costBasis.incompleteAccepted)]] : []),
                ].map(([k, v]) => <div key={k}><dt className="text-xs text-slate-600">{k}</dt><dd className="mt-0.5 break-words font-medium text-slate-900">{v}</dd></div>)}
              </dl>
              <BaselineExceptionsSummary exceptions={q.accepted_baseline.exceptions} />
              <p className="mt-3 text-xs text-slate-600">Cin7: <strong>NOT SENT TO CIN7</strong> — the push to Cin7 comes later.</p>

              <p className="mt-2 text-xs text-slate-600">Customer: {draft.customerName || "—"} · Cin7 customer reference is taken from the latest customer snapshot when the Project is created. Physical SKU mappings are frozen with the baseline; the Project, its billing stages and the Cin7 Sale are managed in the Projects module.</p>
              <div className="mt-5 border-t border-slate-100 pt-5">
                {!q.project_id && <HandoverChecklist items={handoverReadiness} onGoStage={goStage} />}
                {q.project_id ? (
                  <Link href={`/projects/${q.project_id}`} className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-white hover:bg-primary-hover">Open the Project</Link>
                ) : gate.requires && !gate.accepted ? null /* the checklist above says why (with the link to Stage 5) */
                : (
                  <>
                  {gate.requires ? <p className="mb-2 text-sm text-slate-600">The Project will use the billing schedule printed on the quotation the customer accepted.</p> : <ScheduleChooser contractCents={q.accepted_baseline.contractCents} onChange={setScheduleChoice} />}
                  {!roles.has("manager") ? <Alert tone="info">A Manager creates the Project from the accepted quotation after verifying the customer&apos;s acceptance. You will be able to open it from here once it exists.</Alert> : <Button loading={acts.isPending("handover")} className="min-h-11" aria-describedby={isWorking || (!gate.requires && !resolveScheduleChoice(scheduleChoice).ok) ? "handover-why" : undefined} disabled={isWorking || (!gate.requires && !resolveScheduleChoice(scheduleChoice).ok)} onClick={() => void acts.run("handover", async () => {
                    const r = await createProjectFromGrowerQuoteAction(id, scheduleChoice);
                    if (!r.ok) return r;
                    setError(null);
                    const v = await getGrowerQuoteAction(id);
                    if (v.ok && v.data) adopt(v.data);
                    return r;
                  }, {
                    pending: "Creating the Project from the accepted baseline…",
                    success: (r) => { const made = r.data; return `Project ${made?.created === false ? "already existed (its stages were not changed)" : "created from the accepted baseline (no engineering recalculation)"}. Billing stages: ${(made?.stages ?? []).map((x) => `${x.name} ${fmtCents(x.valueCents)}`).join(" · ") || "none"}.`; },
                    // A lost response: look for the Project before suggesting another attempt (creating it twice is harmless but confusing).
                    reconcile: async () => { const v = await getGrowerQuoteAction(id); if (!v.ok || !v.data) return "unknown"; if (v.data.quote.project_id) { adopt(v.data); return "done"; } return "not_done"; },
                    doneAfterReconcile: "The Project exists (the response was lost, but it was created).",
                  })}>Create Project from accepted quote</Button>}
                  {roles.has("manager") && <DisabledReason id="handover-why">{isWorking ? "Another action is in progress. Please wait." : !gate.requires && !resolveScheduleChoice(scheduleChoice).ok ? "Fix the billing schedule above (the stages must add up to the contract value) before creating the Project." : undefined}</DisabledReason>}
                  <ActionFeedback state={acts.stateOf("handover")} />
                  </>
                )}
              </div>
            </Panel>
          )}
          <p className="text-xs"><BuildStamp /></p>
        </div>
      )}
      {!estCost && !(phaseUx && stage >= 4) && auditBudgetRow}
      {phaseUx && stage >= 4 && !hold(stage) && (
        <details className="mt-6 rounded-xl border border-slate-200 bg-white" data-testid="supporting-details">
          <summary className="min-h-11 cursor-pointer px-4 py-3 text-base font-bold text-slate-900">Supporting details</summary>
          <div className="flex flex-col gap-4 px-4 pb-4">
            {(roles.has("estimator") || roles.has("manager")) && <CommercialReadinessPanel full quoteId={id} takeOpening={takeOpening} onApproved={() => setReadinessTick((n) => n + 1)} refreshKey={`${q.draft_hash}:${q.updated_at}:${readinessTick}`} />}
            {auditBudgetRow}
          </div>
        </details>
      )}
      {view.viewer.previewTools && editable && stage <= 2 && search.get("tools") === "1" && (
          <details className="mt-8 max-w-4xl rounded-lg border border-dashed border-slate-400 px-3 py-1 text-sm" data-testid="preview-tools">
            <summary className="inline-flex min-h-11 cursor-pointer items-center font-semibold text-slate-800">Testing utility (Preview only)</summary>
            <p className="mt-2 text-slate-700">Replaces the inputs of this draft (the selected customer is kept) with the demonstration quotation. It is not saved, and it never submits, approves, signs off, creates a Project or writes to Cin7. It exists on Preview deployments only.</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {!confirmDemo && <Button variant="secondary" className="min-h-11" onClick={() => (hasEntries(draft) ? setConfirmDemo(true) : loadDemo())}>Load whole demonstration quote</Button>}
              {confirmDemo && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900">
                  <span>This replaces the values in this draft with the demonstration quotation (nothing is saved until you press Save draft). The customer you selected is kept.</span>
                  <Button size="sm" className="min-h-11" onClick={loadDemo}>Replace with demo</Button>
                  <Button size="sm" variant="secondary" className="min-h-11" onClick={() => setConfirmDemo(false)}>Cancel</Button>
                </div>
              )}
            </div>
            {demoLoaded && (
              <div className="mt-3">
                <Alert tone={rd.state === "READY" ? "success" : "warning"}>
                  Demo defaults loaded into this draft ({DEMO_DEFAULTS_SOURCE}) {demoLoaded.length ? `Replaced: ${demoLoaded.join(", ")}.` : "The draft already matched the demonstration; nothing changed."}{" "}
                  Status: {READINESS_LABEL[rd.state]}.{rd.reasons.length ? ` Open: ${rd.reasons.join("; ")}.` : ""}
                  {" "}Prices marked MANUAL QUOTATION PRICE are the demonstration quote&apos;s own estimator values. Not saved, approved, frozen or sent anywhere.
                </Alert>
              </div>
            )}
          </details>
        )}
    </main>
  );
}
