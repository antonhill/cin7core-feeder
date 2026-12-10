# NewQuip Manager permission matrix (UAT P0, 2026-11-27)

**Rule.** In the NewQuip organisation the explicit functional **Manager** role authorises business-Manager work, whatever the person's Toolbox organisation tier (member, admin, owner).
An organisation owner/admin **without** the role is not a business Manager. Owner/admin is reserved for system administration (members, credentials, organisation configuration).
Every other organisation is unchanged (owner/admin). One definition: `src/lib/projects/business-manager.ts`; the same decision feeds the server check and the display flag.

Legend: **M** = NewQuip Manager role (any tier). **A** = organisation owner/admin tier. **Role** = functional role from `org_functional_roles`.
"Before" is what the server enforced before this change.

| # | Operation | Business role | Before | Now | Separation / safety condition kept |
|---|---|---|---|---|---|
| 1 | Quotation approval, return, baseline exception | Manager | Role (`a.roles.has("manager")`) | unchanged | Final approval needs independent estimator sign-off; approvals module is strict-roles |
| 2 | Project Handover (create Project from accepted quote) | Manager | Role | unchanged | Quote must be approved and accepted |
| 3 | Project details, assign project manager, opening commitments | Manager | A | **M** | Opening commitments frozen once any claim exists; refused on billing scopes |
| 4 | Map / override a project scope item to a Cin7 product (reason + actor audited) | Manager | A (then M-for-map-only, unmerged) | **M** | SKU must exist in Cin7 (exact); scope frozen after Sale/claim; never auto-mapped |
| 5 | Exclude equipment from the Sale (reason mandatory) | Manager | A | **M** | Reason required, recorded with actor and time; scope frozen after Sale/claim |
| 6 | Save a REUSABLE mapping (shared across projects) | Admin (organisation configuration) | A | A (unchanged) | Justified: it changes shared configuration for every future project |
| 7 | Create the project's Cin7 Advanced Sale | Manager | A | **M** | Write switch, instance check, billing-stage/R0 reconciliation, confirmation text, duplicate prevention |
| 8 | Reconcile a Sale creation (read-only) | Manager | A | **M** | Read-only; links only when read-back matches the plan |
| 9 | Sale recovery (link an existing Sale) | Admin (break-glass) | A | A (unchanged) | Justified: bypasses the normal create path; reason + audit |
| 10 | Billing milestone allocation / delivery confirmation / delivery register | Manager | A | **M** | Quantity and milestone rules in the delivery store |
| 11 | Commercial-progress approval | Manager | Role (member or admin) | unchanged | Needs the explicit role; admin-only owner refused |
| 12 | Claim preparation and submission | Rep / Manager | Module access | unchanged | Preparer cannot approve (approval store) |
| 13 | Independent claim approval | Manager | A **and** Role (nobody met it: Managers are members) | **M** | Separation of duties: preparer cannot approve own claim (approval store); digest/revision frozen |
| 14 | Prepare / post an approved invoice to Cin7, reconcile a posting, verify statuses, load Cin7 lists | Manager | A | **M** | Only an APPROVED, frozen claim; confirmation text; write switch; duplicate-invoice prevention; reconciliation |
| 15 | Variations: raise / price | Rep / Estimator | Module access | unchanged | |
| 16 | Variations: approve / reject | Manager | A **and** Role (nobody met it) | **M** | Reason on reject; independent approval path |
| 17 | Variation billing: start, amend schedule, product search | Manager | A | **M** | Approved variation only; schedule audited |
| 18 | Project costs, profitability (internal cost + margin) | Manager | A **and** Role | **M** | Cost never reaches Rep/Estimator-only users |
| 19 | Operate an internal variation billing scope | Manager | A | **M** | Ordinary users still redirected to the parent project |
| 20 | Project completion / close-out (commercial completion) | Manager | Role | unchanged | Needs approved commercial progress |
| 21 | P0 test-project tooling (create/prepare) | Admin | A | A (unchanged) | Platform fixture tooling, not a Manager task |
| 22 | Project templates (create/edit stage schedules) | Admin (organisation configuration) | A | A (unchanged) | Justified: shared configuration |
| 23 | Members, roles, credentials, instances, diagnostics, write switch | Admin | A | A (unchanged) | System administration |

## Inconsistencies found and corrected
1. **Claim approval, variation approval/rejection, project costs and profitability required BOTH owner/admin tier AND the Manager role** (`requireOrgAdmin` then `tierHoldsManagerRole`). NewQuip Managers are plain members, so nobody met it. Now: the Manager role alone.
2. **Sale creation, reconciliation, posting, invoice preparation, verification and Cin7 lists required owner/admin tier** (`WriteGates.isManager = requireOrgAdmin`). Now the Manager role.
3. **Delivery allocation, milestone confirmation, variation billing, opening commitments, project details required owner/admin tier.** Now the Manager role.
4. **The billing-scope guard treated owner/admin as the internal operator.** Now the Manager.
5. **Display flags** (`viewer.canApprove`, `gates.isManager`, `canMapProducts`) are derived from the same function as the server check, so a control is shown exactly when the action will be accepted.
6. An owner/admin who does **not** hold the Manager role no longer passes any of the above in NewQuip (owner/admin is not an automatic Manager).

Not changed (already role-based): quote approval/return/exception, Project Handover, commercial-progress approval, the Approvals dashboard (strict roles in NewQuip).
