# NewQuip — Overall Requirements Register

**Updated:** 2026-12-05  
**Source:** NewQuip latest meeting (Loom `b7ba0f55236f488583dfb5e97e549f01`), transcript supplied by Anton.  
**Status:** Requirements capture and scope assessment, **not** implementation approval or a change to the signed commercial agreement.

## Relationship to the existing scope

This register incorporates the 2026-12-05 meeting into the wider NewQuip requirements picture. The existing quotation, estimator/manager approval, BOM, project, variation and Cin7 workflow is governed by the separate current NewQuip specifications and, for the historical POC, `docs/newquip-poc-final-implementation-matrix.md`. That matrix explicitly excludes photos, mobile and live Cin7 writes from **POC**; this later meeting raises some of those capabilities for a **subsequent delivery scope**. Neither source silently overrides the other.

**Classification:** **DIRECTION AGREED** = clearly requested workflow; **PROPOSED** = discussed design option to validate; **DEPENDENCY** = external decision/source; **COMMERCIAL** = legal or service agreement item. Do not infer formulas, SLAs or approval authority where not supplied.

## Existing core requirements preserved

- Budget quotation / configurable grower-house products and BOM pricing, with deliberate rep → estimator → manager handoff, controlled revisions and customer-facing summary.
- An approved commercial baseline followed by project stages, physical progress, manager-controlled commercial claims, variation approval and correct Cin7 inventory/accounting boundaries.
- Explicit source-backed prices and SKU mappings; never silently fill gaps with zero or fabricated prices.
- Traceability, least-privilege access and reliable Cin7 integration. Any new write or automation requires separate contract and technical approval.

## New and expanded requirements from the meeting

### NQ-REQ-2026-12-05-01 — Project milestones and signed progress certificates
**Classification:** DIRECTION AGREED, with workflow design to confirm.  
**Business problem:** Installations can last one to two years; partial work may be accepted without a durable record and later disputed.  
**Required capability:**
- A site-usable, tablet-friendly record of each project visit/milestone, linked to a project, its approved scope and the items installed or completed.
- Partial **progress sign-off**, rather than waiting for final completion. Evidence includes dated photos, an itemised list of completed work and an explicit customer acknowledgement/signature.
- A structured **snag list**: description, photographs, responsible person, due date, status, remedial evidence and customer confirmation. Keep original signed evidence immutable and separately record new defects or additional requests; do not rewrite a closed sign-off.
- Project/dashboard progress updates based on completed and outstanding work. Completion of final snags may then support final close-out, subject to an agreed approval rule.
- Preserve audit trail: who recorded, who signed, when, which version and which items were covered. Do not equate progress sign-off with financial claim approval unless specifically authorised.
**Acceptance example:** A customer signs for installed equipment A/B while defects X/Y remain open; later complaint Z is traceable as newly raised and cannot be retroactively inserted into the original sign-off.
**Open decisions:** exact signer identities, offline capability, milestone templates, photographic requirements, customer acceptance wording, and relationship to existing project claim stages.
**Meeting:** 03:22–07:58; 21:32–22:37.

### NQ-REQ-2026-12-05-02 — Field service, warranty and supplier claims
**Classification:** DIRECTION AGREED; Cin7 RMA integration PROPOSED pending API feasibility.  
**Required capability:**
- An issue/service case can relate to a full project or a standalone item sold for a smaller amount.
- Record customer, site, affected product/component, symptoms, photographs, initial warranty assessment, item warranty period (examples discussed: six and twelve months), assigned technician and outcome.
- Technician completes diagnosis with steps/tests performed, findings, serial number where available, photos and an explanatory report fit to support a supplier warranty claim.
- Preserve distinct steps: service request → site diagnosis → warranty decision → repair/replace/return/supplier claim → completion and evidence. Warranty eligibility rules must be approved, not guessed.
- Investigate Cin7 Core's returns/RMA capability for inventory movements, returns, replacement, scrap and supplier credit, ensuring no parallel stock ledger or duplicate financial transactions.
**Acceptance example:** A motor failure reported by photo is diagnosed by a technician and a complete, auditable supplier claim can be assembled without losing the link to the customer/project or physical stock.
**Open decisions:** warranty start/expiry basis; whether warranty varies by item/serial; RMA API coverage; supplier claim ownership and inventory accounting.
**Meeting:** 08:02–11:59.

### NQ-REQ-2026-12-05-03 — Signed custody chain for items collected for repair
**Classification:** DIRECTION AGREED; operational process details to confirm.  
**Business problem:** Goods collected by reps can be left in a warehouse without tracking, sometimes for months.
**Required capability:**
- Tablet handover form at customer collection with description, quantity, visible condition, photos, collector, customer, date/time and **customer and NewQuip rep signatures**.
- Digitally tracked receipt/acceptance into NewQuip's warehouse or technical department, designated custodian, subsequent repair/return/credit status, notifications and escalations.
- Route to an accountable internal handler (Teresha mentioned) and, where appropriate, a Cin7 return/RMA transaction after checking technical feasibility.
- Full chain of custody with no 'handed over' item allowed to disappear into an unassigned queue.
**Acceptance example:** Search an item collected six months earlier and identify precisely who has it, whether it was received, current repair status and outstanding action.
**Meeting:** 12:16–14:45.

### NQ-REQ-2026-12-05-04 — Internal-first service ticketing and SLA visibility
**Classification:** DIRECTION AGREED for staff-led intake. External farmer self-service is FUTURE OPTION, not a day-one requirement.
**Required capability:**
- Reps, technicians, front desk and internal sales record issues received by phone, message or photo. Farmer need not log in or know the serial number; the technician can capture technical identifiers later.
- Link tickets to customer, site, product/serial (when known), existing project, snag or warranty case as relevant. A non-project ticket must also work.
- Set an initial urgency based on business impact, with configurable severity tiers. Examples mentioned were approximately **8 hours**, **48 hours**, **2 weeks** and less-urgent cases; these were illustrations, not agreed contractual SLAs.
- Owner, due time, status, updates, alerts and visible SLA breaches; overdue/critical dashboards and escalation. Consider generating linked tickets for open snag items to prevent untracked remedial work.
- Evaluate integration with an existing service-desk product versus reusing/extending a ticket system. Do not prematurely commit to a particular platform or duplicate an existing system.
**Acceptance example:** Rep receives a photo of a failed fan, logs an urgent ticket, assigns a technician, and a manager can see the resolution deadline and escalation if breached.
**Meeting:** 15:25–24:35.

### NQ-REQ-2026-12-05-05 — Container and inbound shipping visibility
**Classification:** DIRECTION AGREED; data model/integration design PROPOSED.
**Business problem:** Approximately **400–600 inbound containers per year** generate repeated 'where is my shipment?' questions and warehouse receiving uncertainty.
**Required capability:**
- Searchable container/shipment record with planned and revised arrival dates, location/status where available and consolidated contents from **multiple supplier purchase orders**.
- Drilldown hierarchy: container → linked POs → line items/quantities → client, salesperson and project associations. Support many-to-many PO/container allocation if confirmed operationally.
- Customer/rep/project-centric lookup, not reliance on memorising PO numbers. Show a calendar of arrivals and container details.
- Consolidated item receiving checklist to prepare warehouse receiving and exception recording; only write Cin7 receiving/stock movements after the correct integration and authorisation are verified.
- Define how shipping data and PO-to-rep/project linking are captured and maintained; Chanel was mentioned as a possible process owner.
**Acceptance example:** A rep selects their client and sees expected incoming equipment, container ETA, corresponding POs and affected project; warehouse sees everything expected on arrival.
**Meeting:** 24:54–32:12.

### NQ-REQ-2026-12-05-06 — Sales activity reporting, account history and proactive planning
**Classification:** DIRECTION AGREED; proposed SkyMemo replacement/augmentation.
**Required capability:**
- Simple visit records: customer/site, meeting purpose, discussion, quotations and expected amounts/probabilities, orders, training, follow-up actions, open credits or service issues.
- A **forward plan for the following week** as part of weekly reporting: confirmed appointments, planned prospecting, follow-ups and intended outcomes.
- Retain transferable customer visit history when territories/reps change; optional geo-pins/account map and customer categories A/B/C with visit frequency targets and overdue visit alerts.
- Focus on productive activity and customer coverage, **not** driving time, kilometre tracking or employee policing.
- Review Sean's promised draft reporting template before locking fields, report format or replacing SkyMemo.
**Acceptance example:** Management sees each rep's meaningful weekly outcomes and next week's scheduled plan; a new rep inherits customer history and overdue visit reminders.
**Meeting:** 32:22–37:49.

### NQ-REQ-2026-12-05-07 — Business continuity, security and source-code escrow
**Classification:** COMMERCIAL + technical service requirements.
**Required capability:**
- Documented safeguards against compromise and outages, reliable backups, recovery procedures, tested restore capability, monitoring and clear incident escalation.
- Explicit operational fallback for quotations, projects and other critical functions if the Toolbox app becomes unavailable. Define recoverability targets and service levels through separate agreement, not verbal guarantees.
- Contract to specify scope, milestones, fees, mutual exit rights and continuity terms.
- Separate source-code escrow arrangement with attorneys: deposited code and deployment/recovery materials, release conditions, permitted successor access and maintenance; obtain legal review and agreement on triggers. Michelsons was identified as counsel under discussion.
**Acceptance example:** NewQuip can evidence a tested recovery path and an agreed escrow release process if Spark cannot continue support.
**Open decisions:** measurable SLA, RTO/RPO, support hours, escrow custodian/triggers, credentials and third-party licence portability, costs, liability and contract version.
**Meeting:** 37:54–45:09.

### NQ-REQ-2026-12-05-08 — Confidential ventilation engineering engine
**Classification:** DIRECTION AGREED; formulas and access details restricted.
**Business problem:** Proprietary ventilation sizing knowledge currently lives largely with Sean and is deliberately not shared with reps.
**Required capability:**
- Capture Sean's engineering methodology in a protected server-side calculation/rules engine, not exposed in client-side code, quotation PDFs, downloadable logic or unauthorised APIs.
- Sales representatives provide approved inputs and receive permissible product recommendations/outputs; engineering/authorised users can inspect or override according to governed roles.
- Treat algorithms, assumptions and rules as trade secrets; version, audit and protect changes, and restrict access to source/rules and detailed diagnostics.
- Secure knowledge-transfer process with Sean and tests against approved real-world engineering examples before making automatic recommendations authoritative.
**Acceptance example:** A rep can produce a safe preliminary recommendation without learning or exporting the confidential calculations; Sean can review and approve exceptions.
**Open decisions:** calculation inputs, rule ownership, approval boundaries, validation cases and handling if Sean is unavailable.
**Meeting:** 45:56–48:22.

## Cross-cutting requirements

1. **Single customer/project context:** Join quotation, job, shipment, ticket, warranty, repair custody, milestone and sales visit records through stable customer/project/item references where available.
2. **Mobile field usability:** Rep and technician workflows need tablet-friendly capture, camera uploads and reliable signature/acknowledgement flows. This expands beyond the historical desktop-only POC, subject to post-POC scope approval.
3. **Auditable controls:** Immutable sign-off evidence, timestamps, authorisation, document history, safe retry/idempotency, explicit responsibilities and exception escalation.
4. **Role separation:** Reps, technician, warehouse, estimator, management and support staff require appropriate data and action permissions; proprietary calculations require a separate stricter boundary.
5. **Cin7 source of truth:** Respect sale, purchase order, inventory, returns and claim state; do not create Cin7 writes without separately validating the precise API operation and commercial controls.
6. **Reporting:** Project completion, unresolved snags, ticket SLA breaches, returns in custody, containers due, and rep commitments/overdue visits.
7. **Scope control:** Preserve existing approved POC and NewQuip pricing work. This meeting does not authorise coding, billable scope growth, go-live commitments or changed commercial dates.

## Open confirmations and requested inputs

| Owner / party | Clarification / input |
|---|---|
| Martin / Sean | Exact progress sign-off certificate, partial milestone definition, final completion wording and acceptable customer signatures |
| NewQuip operations | Snag ownership/escalation and when each snag becomes a ticket |
| Sean / technical team | Warranty coverage rules, diagnostic report template, serial-number capture and supplier claim path |
| Teresha / warehouse | Repair-item receiving/custody, notifications, location tracking and return-to-customer process |
| Operations management | Ticket categories, severity tiers, service-hour calendar, target response vs resolution times and escalation |
| Chanel / purchasing/logistics | Sources for ETA, container contents, PO allocations, rep/project associations and warehouse receiving checklist |
| Sean | Sales reporting draft promised at meeting; account segmentation, visit cadence and weekly plan template |
| Sean | Protected ventilation calculations, inputs, engineering test cases, access and approvals |
| Spark / counsel / NewQuip | Availability and recovery obligations, support responsibilities, costs, escrow terms and contract scope |
| Spark engineering | Cin7 RMA and container/PO API feasibility; build-vs-buy decision for service desk; identity and integration approach |

## Suggested planning order (not an agreed implementation schedule)

- **Scope and governance first:** classify which new functions are in the commercial agreement, change request, or later phase; settle uptime/escrow commitments.
- **Operational foundations:** customer/project linkage, ticket intake and accountable custody so problems stop being lost.
- **Field execution:** project progress sign-off, photo snags, warranty/repair workflow and warehouse custody.
- **Visibility:** shipment/container dashboard and sales visits/forward plans.
- **Specialist engineering:** confidential ventilation calculator after obtaining and validating Sean's rules.

**No NewQuip application code, production configuration, migrations or Cin7 transaction data were changed by this requirements record.**
