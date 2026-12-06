# E-sign support and escalation model (NOT EXECUTED)

Replace placeholders before activation. Names and contact details live in the owner's private register, not in the repo.

## Roles
| Role | Who | Responsibility |
|---|---|---|
| Owner | [OWNER NAME] | Approves holds, deletions, production changes, kill-switch use; holds vendor accounts (DocuSeal, Resend, AWS, Vercel, alerting) |
| Primary engineer | [PRIMARY NAME] | Receives alerts; first response; `needs_review` queue; quarterly recovery drill; secrets register upkeep |
| Backup engineer | [BACKUP NAME] | Takes over if no acknowledgement within 1 business hour, or when primary is on leave |
| Signer support | [SUPPORT MAILBOX] | Replies to signer emails with the templates below |

## Hours and targets (SAST, Mon-Fri 08:00-17:00, no 24/7 cover)
Links last 7 days, webhooks retry, the poller converges, so out-of-hours is acceptable. Owner may use the kill switch (R1) from a phone any time.
| Severity | Acknowledge | Resolve/triage |
|---|---|---|
| P1 | 1 business hour | Same business day mitigation (kill switch if in doubt) |
| P2 | 4 business hours | Same business day |
| P3 | weekly review | Next review |
| `needs_review` item | - | Triaged within 1 business day |

## Escalation ladder
1. Alert -> [PRIMARY NAME] + [BACKUP NAME] simultaneously.
2. No acknowledgement 1 business hour -> [BACKUP NAME] owns it and phones primary.
3. No acknowledgement 2 business hours (P1) -> [OWNER NAME].
4. Security-relevant (tenancy mismatch, evidence mismatch, key compromise): owner informed at once; kill switch decision by owner or either engineer; follow incident-record practice; legal informed if personal information affected.
5. Vendor: DocuSeal (account manager on Pro; support@docuseal.com; no published SLA); Resend; Vercel and Supabase dashboard support; AWS support plan of the backup account (owner decides tier). Contact details: [VENDOR CONTACTS in register].

## Handover and on-leave cover
- Handover note when roles change: open incidents, `needs_review` queue, last drill date, secrets due, active legal holds, scheduler/backup flags.
- If the primary will be unavailable > 1 business day, the backup is named primary for that period in the on-call tool and the owner confirms. If both are unavailable the owner must either name a stand-in or set the kill switch and tell customers. Never leave alerts unrouted.

## Quarterly review calendar
| Month | Item |
|---|---|
| Jan, Apr, Jul, Oct | Restore drill R6 + PITR R7; alert-test (M2-style forged webhook on a drill); review `needs_review` and holds |
| Quarterly | Review alert noise/thresholds; DocuSeal status/webhook failures; backup lifecycle/versions growth; access review of GitHub/Vercel/AWS/DocuSeal |
| Yearly | Rotate keys (register due dates); renew domain; reconfirm retention/POPIA/DPA; review support roles |
| Before 2033 | Decide per-request expiry purge and DocuSeal copy deletion |

## Signer-support reply templates
**Link expired**
> Hello, your signing link expired (links are valid for 7 days). Nothing was signed. We have asked [SENDER] to send you a fresh link. Please do not forward links; they are personal to you.

**Quote changed after sending**
> Hello, the quote you were sent has been updated, so the earlier link no longer applies. [SENDER] will send a new link for the current quote. Nothing on the earlier version was accepted.

**Did not receive the code**
> Please check spam and that you are using the same email address the link was sent to. The code expires after a few minutes; use "resend" once, then wait a minute. If it still does not arrive we will arrange another route.

**Signed copy request**
> Your signed document and audit trail were emailed on completion. If you need another copy, reply from the same email address and we will confirm your identity and resend it.

**Deletion/erasure request**
> We have recorded your request on [DATE]. Signed agreements are retained as a business record for the legally required period; during that time access is restricted. We will confirm in writing when the retention period applies and how your request is handled. Contact: [PRIVACY CONTACT].
