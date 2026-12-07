# NewQuip information register and follow-up request

**Prepared for Anton's approval.** Nothing in this document has been sent. Dated 2026-12-07.
Evidence base: repo docs, Spark Knowledge vault, Outlook (read-only; attachments not opened) and SharePoint (no results). Where a statement rests on a repo document rather than a file I opened, the source is named.

## 0. Important: a request has already gone out
On 7 Dec 2026 at 06:43 UTC, Anton sent "NewQuip Application Development - Data/Information requirement" to Shirnel Davids, Sean Bredenkamp and Tereesha Pillay. It asks for: (1) all existing quotation and build templates as editable Excel, (2) completed examples per template, (3) product and BOM configurations including control-panel BOMs, (4) calculation rules and worked examples, (5) outstanding pricing/product information (Spark to send an exception list; NewQuip to confirm markup, FX, discount, freight, installation and consumables rules), (6) how NewQuip creates new products and templates today, (7) who approves rules, mappings, pricing and templates, and January testers. Priority items 1 to 4 by Friday 11 December; Phase 1A candidate by 31 December, testing in January.
So the follow-up below is NOT a second general request. Use it only as the focused exception list promised in item 5, after the 11 December responses arrive.

## 1. Data already received versus outstanding

| Item | DATA ALREADY RECEIVED (source, date) | OUTSTANDING |
|---|---|---|
| Template family (which comes next) | Only Grower House exists in the register. Candidate evidence: hints only (a cup-drinker item named for grower and finisher; weaner excluded in a SKU matcher). No NewQuip statement of priority found. | NewQuip's choice of next family and its commercial importance. Requested 7 Dec (item 1). |
| Source / costing workbooks | Topigs-origin costing workbook `AS.23.4015.07` (xlsm + pdf) and `Growers.xlsx` input form, mined for the Grower rule register (repo: docs/newquip-grower-poc-rule-register.md). `Copy of NewQuip_Pre_POC_Questions v4 3 Sean.xlsx`, received 2026-10-27 (repo: docs/newquip-poc-final-implementation-matrix.md). Legacy ERP Inventory Master (mined for cost history). | The NewQuip Master workbook: it was NOT available to the build; the price snapshot in the repo is an honest empty stub (same matrix doc). Editable originals of every other template, with formulas and lookup tables. Requested 7 Dec (item 1). |
| BOMs | Grower House packages: M75 flex auger, feed saver mat, cup drinker (seven-part BOM), PP penning, LED (HNQ7046 set), cooling (33 lines), manure plug (MNQ039/040/041), PVC doors (KNQ199/KNQ086 sets), per the 25 Nov handoff as reflected in docs/newquip/NEWQUIP_GROWER_PRICING_IMPLEMENTATION_MATRIX.md. Product register for the Grower House sent to Sean 12 Nov and returned with attachment 12 Nov 15:08 (Outlook thread "Grower product mappings"; attachment not opened). | BOMs for any non-Grower family. Control-panel standard BOMs (Kobus) and the rules for additional components. Emergency-window 11-line BOM screenshot (missing per the Grower matrix). Requested 7 Dec (item 3). |
| SKUs and approved price source | Grower product mappings confirmed by NewQuip 12 Nov; 25 Nov handoff gave SKUs and costing rules (holds NewQuip supplier costs, deliberately kept out of the repo and not read here). Pricing foundation: landed cost + 20% markup, FX, freight, aged cost bands (repo: docs/newquip-nq008b-pricing-foundation.md). Product mapping authority recorded as Shirnel. | For the next family: SKUs and price source. For Grower, open items per the matrix: door cost basis, THOMAS CL1 variant rule and EUR costs, BF path, panel interim amounts (cost or selling, VAT, consumables), emergency-window quantity rules, 57-inch fan mark-up basis. Confirmation of approved markup/margin, FX, discount, freight, installation, consumables rules (7 Dec item 5). |
| Calculation rules and their status | Grower rule register with VERIFIED / SUGGESTED / DEFAULT classes; answers from Sean's workbook (e.g. 15 pigs per drinker, penning per running metre, rooms definition). | Open Grower rules: feeder and drinker rounding/minimum/hospital pens, auger formulas in hidden worksheet columns, pen-size rates. Written rules with status for the next family. Requested 7 Dec (item 4). |
| Completed quotation examples | Grower: quote NQ-Q-0018 rev 1 created by Shirnel 26 Nov from the previous quote's details (Outlook thread "NewQuip Grower - Final Equipment Specifications and Budget Pricing"); Topigs worksheet as a costed example. | At least one completed quotation per other template, plus a complex one with options. Requested 7 Dec (item 2). Three to five are wanted as regression cases (Spark's own target). |
| Layout and tax treatment | Grower budget document layout (watermark "Not for Commercial Use") exists in UAT. | Customer-facing layout and VAT treatment for the next family; final commercial wording. Not yet asked explicitly on 7 Dec. |
| Signatory / approvers | Shirnel is mapping authority. A 1 Dec "post-POC feedback" document was sent by Anton to Sean (attachment not opened here). | Named approvers for engineering rules, mappings, commercial pricing and templates (7 Dec item 7), and a named signatory for the second template. |
| Builder process ("how a new product is introduced") | Nothing found. | NewQuip's current process (7 Dec item 6). |

## 2. Summary
- Received and in use: the Grower House data set (rules, mappings, BOMs, costing and the 25 Nov handoff), the pre-POC question workbook, the Topigs costing workbook, the 12 Nov mappings return, one completed Grower quote.
- Not received: any non-Grower template, workbook, BOM or completed quotation; the Master workbook; layout/tax for another family; named approvers and signatory.
- Outstanding Grower decisions remain open (see section 1, SKUs row).
- December's Grower acceptance does not depend on any of the outstanding items. If the second-template data is incomplete, that template stays an unpublished draft.

## 3. Draft follow-up (only after 11 December responses; NOT SENT)
Subject: NewQuip Phase 1B: remaining items after your 11 December submission

Hello Sean, Shirnel and Tereesha,
Thank you for the material provided. From what we hold, the following are still missing for [family chosen by NewQuip]: [list taken from the table above after checking what arrived]. Also please confirm: the customer-facing layout and VAT treatment, and who will sign off the finished template. We have not assumed any rules or prices; anything not confirmed will remain an unpublished draft. Please send files to [agreed secure location], never passwords or keys.
Regards, [Anton Hill]

Notes for Anton: the 12 Nov and 26 Nov attachments and the 1 Dec feedback document were not opened; I cannot confirm their contents. The signed commercial agreement has not been located, so no commercial terms are referenced.
