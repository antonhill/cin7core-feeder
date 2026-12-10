"use client";


import { Button } from "@/components/ui/Button";
import { Section } from "@/components/ui/Section";
import { Status } from "@/components/ui/Status";
import { DisabledReason } from "@/components/ApprovalDisabledReason";
import { AVAILABLE_AFTER_GENERATED, GENERATE_LABEL } from "@/newquip/quote/handover-controls";
import type { HandoverReadiness } from "@/newquip/quote/handover-readiness";

// PHASE 4 (Customer & Handover) shared layout pieces. Presentation only: the same two sections are used before and after the final quotation exists, so the screen does not change shape.
export const BTN = "min-h-11 w-full sm:w-auto"; // >= 44px targets; stack full-width on phones

/** Customer delivery with both buttons disabled (no final quotation yet). */
export function CustomerDeliveryDisabled() {
  return (
    <Section title="Customer delivery" headingLevel={3} testId="customer-delivery">
      <p className="text-sm text-slate-700" id="delivery-unavailable-why">{AVAILABLE_AFTER_GENERATED}</p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <Button variant="primary" className={BTN} disabled aria-describedby="delivery-unavailable-why" data-testid="send-to-customer">Send to customer</Button>
        <Button variant="secondary" className={BTN} disabled aria-describedby="delivery-unavailable-why" data-testid="download-final-quotation">Download final quotation</Button>
      </div>
    </Section>
  );
}

/** Customer acceptance status line (and a way to open the acceptance step). */
export function CustomerAcceptanceSection({ text, onOpen }: { text: string; onOpen?: () => void }) {
  return (
    <Section title="Customer acceptance" headingLevel={3} testId="customer-acceptance" actions={<span data-testid="customer-acceptance-status"><Status tone="neutral">{text}</Status></span>}>
      <p className="text-sm text-slate-700">The customer&apos;s response is recorded against the final quotation. Manager approval is not customer acceptance.</p>
      {onOpen && <Button variant="secondary" className={`${BTN} mt-3`} onClick={onOpen}>Open customer acceptance</Button>}
    </Section>
  );
}

/** Before the quotation is approved: the first unmet prerequisite, a way to get to it, and the (disabled) generate and delivery controls. */
export function HandoverNotReady({ readiness, onGoPhase, onOpenAcceptance }: { readiness: HandoverReadiness; onGoPhase: (phase: 1 | 2 | 3) => void; onOpenAcceptance?: () => void }) {
  return (
    <div className="space-y-6" data-testid="handover-not-ready">
      <Section title="Final quotation required" headingLevel={3} testId="final-quotation-card">
        <div data-testid="handover-readiness" role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
          <p className="font-semibold">{readiness.message}</p>
          {readiness.goPhase && <Button variant="secondary" className={`${BTN} mt-2`} onClick={() => onGoPhase(readiness.goPhase!)}>{readiness.goLabel}</Button>}
        </div>
        <p className="mt-3 text-sm text-slate-700">Generate the final quotation to enable sending it to the customer.</p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <Button variant="primary" className={BTN} disabled aria-describedby="generate-why" data-testid="generate-final-quotation">{GENERATE_LABEL}</Button>
          <DisabledReason id="generate-why">Not available yet: {readiness.message.charAt(0).toLowerCase()}{readiness.message.slice(1)}.</DisabledReason>
        </div>
      </Section>
      <CustomerDeliveryDisabled />
      <CustomerAcceptanceSection text="Not started: send the final quotation first" onOpen={onOpenAcceptance} />
    </div>
  );
}
