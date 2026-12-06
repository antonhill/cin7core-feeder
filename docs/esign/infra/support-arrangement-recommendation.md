# E-sign support: recommended primary and backup arrangement (no one assigned)

Status: recommendation, 2026-12-06. **No person is named or assigned.** This extends `support-and-escalation.md`
(roles, severities, escalation ladder). Names are the owner's decision (H1) and are needed before activation, not before the
inert release.

## What the job actually is
E-sign is low volume (about 40 documents a month at launch) and not time-critical (links last 7 days, webhooks retry for 48
hours, the 15-minute reconcile converges). The support load is therefore **alert response, not operations**:
- **P1 alert response** (tenancy mismatch, evidence integrity, webhook forgery bursts): acknowledge within 1 business hour, decide on the kill switch.
- **`needs_review` queue** (a request the system could not settle by itself): triage within 1 business day.
- **Weekly review** of throttles, retries and DocuSeal's failed-webhook log.
- **Quarterly recovery test** (restore one evidence object from the locked bucket, hash-check it, compare with the database).
- **Vendor and legal events:** DocuSeal notices (sub-processor changes by email), terms changes, outages (no SLA).
- Business hours (South Africa time) only; no 24/7 cover, because the design tolerates a night.

Estimated effort once running: about 2-4 hours a month plus incidents (our estimate; to be measured over the first quarter).

## Options
| Option | Primary | Backup | Strengths | Weaknesses |
|---|---|---|---|---|
| A | Named engineer | The owner | Cheapest; the owner already holds the vendor accounts and can pull the kill switch from a phone | The owner is not an engineer: cannot triage `needs_review` or a hash mismatch; two roles on one person |
| **B (recommended)** | Named engineer | A second named engineer, who can be part-time on this | Real cover for leave and illness; both can run every procedure; no single point of failure | Needs a second person trained (about half a day) |
| C | Named engineer | An external contractor or agency on a retainer | Works if there is no second in-house engineer | Ongoing cost; contractor needs access to a system handling signed customer records, so needs a confidentiality and operator agreement (counsel) |

**Recommendation: B.** If no second engineer exists, use C only after counsel confirms the contractor terms, and fall back to A
for the **kill switch only** (the owner can always unset one variable) while engineering cover is arranged. Do not activate with
A alone.

## Roles and what each person must be able to do
| Ability | Primary | Backup |
|---|---|---|
| Read and acknowledge P1/P2 alerts (email plus push), within 1 business hour | yes | yes |
| Use the kill switch (unset `ESIGN_ENABLED`, redeploy) and confirm routes return 404 | yes | yes |
| Triage a `needs_review` request using the runbooks (never edit evidence) | yes | yes |
| Run the restore drill and compare hashes | yes | yes |
| Set or release a legal hold (audited function; written request from the owner or counsel first) | yes | yes |
| Rotate keys with the overlap procedure (owner enters secret values) | yes | read-only knowledge |
| Review DocuSeal and sub-processor notices | yes | shared |
| Decide on production changes | **no: owner approves** | **no** |

## Access (least privilege, MFA on every account, no secret values)
| System | Primary | Backup |
|---|---|---|
| Vercel (Toolbox and signing projects) | Member who can edit environment variables for the kill switch; sees names, never reads values | Same |
| GitHub | Write on the repository; may run workflows; no admin | Read plus run workflows |
| Supabase | Read-only SQL and branch creation for restore drills; **no production writes** except the audited hold functions via an approved procedure | Read-only |
| DocuSeal console (once it exists) | Read-only role if available, else owner-held | none |
| Alerting service | Subscribed, both | Subscribed |
| AWS evidence bucket | Read-only restore role (policy in the template); never the writer role | Read-only restore role |

The owner holds the vendor accounts and enters every secret through a hidden prompt; engineers never see values.

## Handover, leave and drills
- **Handover pack:** the runbooks in `docs/esign/infra/`, the activation log and the secrets register (names only). A new person is ready when they have done the kill-switch drill and a restore drill under supervision.
- **Leave rule:** the backup becomes primary during leave over 3 working days; the owner is told the day before. Never run with one engineer on leave and the backup unreachable: pause new sends (kill switch) instead.
- **Before activation (acceptance):**
  1. Both names recorded; each completes the kill-switch drill once.
  2. Check M2 passes: a forged-webhook alert reaches both by email and push and is acknowledged.
  3. Both have run the restore drill (B3) once.
- **Reviews:** a 30-minute tabletop of a breach scenario each quarter with the owner; the quarterly recovery test; re-check the access list.

## Selection criteria (for the owner)
Comfortable with the existing Next.js, Vercel, Supabase and GitHub setup; can respond within one business hour during South African
business hours; understands the "never edit evidence" rule; is willing to be bound by the operator agreement and confidentiality
terms; has MFA on all accounts.
