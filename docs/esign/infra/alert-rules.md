# E-sign alert rules (provider-neutral)

Transport: Vercel log drain from both production projects -> alerting service. Toolbox log lines are
`[esign] <event> {fields}` (webhook/requests/lifecycle), `[esign] poller <event>`, `[esign] reconcile run {keyId, counts...}`,
`[esign] resolve ...`, and errors `[esign] reconcile unavailable` / `[esign] resolve unavailable`. Fields are allow-listed;
never alert on or forward request bodies. Event names below are the actual `log("...")` names in the PR9 branch.

Routing: P1/P2 -> email + mobile push to **both** [PRIMARY NAME] and [BACKUP NAME]. P3 -> daily/weekly digest to both.
Acknowledge in the tool; unacknowledged P1 escalates per `support-and-escalation.md`.

## Rules

| ID | Sev | Match (log message contains) | Threshold / window | Action |
|---|---|---|---|---|
| A1 | P1 | `[esign] security_tenancy_mismatch` | any, 1 occurrence | Kill switch decision (R1); inspect request |
| A2 | P1 | `[esign] late_evidence_problem` | any | R5/needs_review triage; evidence integrity |
| A3 | P1 | evidence store result `exists_different` (log fields from `late_evidence_*` / `download_integrity_mismatch` events) | any | Treat as tamper: R5 |
| A4 | P1 | `[esign] webhook_rejected` | > 5 in 10 min | Probe/forgery or secret drift: R2 |
| A5 | P1 | GitHub `esign-evidence-backup` run failed (exit 4 integrity; also `MISMATCH` lines) | any failure | R5 hash-mismatch procedure |
| A6 | P2 | `[esign] late_completion` or `[esign] cancel_completed_during_archive` | any | Same business day |
| A7 | P2 | `[esign] transition` with `to: needs_review` | any | Triage within 1 business day |
| A8 | P2 | `[esign] webhook_error` | any | Check DocuSeal webhook Failed log |
| A9 | P2 | GitHub `esign-reconcile` failed (HTTP non-200 = exit 1, config = 2, network = 3, poller errors = 4) | 2 consecutive or > 1 h | R3/R4 |
| A10 | P2 | `[esign] unconfirmed_timeout` / requests in `create_unconfirmed` > 1 h | any | Provider check; R3 |
| A11 | P2 | `[esign] reconcile unavailable` or `[esign] resolve unavailable` | any | Production error: inspect runtime logs |
| A12 | P3 | `[esign] webhook_retry`, `late_evidence_pending`, `late_sweep_retained` | digest | Weekly review |
| A13 | P3 | poller `errors > 0` or `budgetExhausted` in `[esign] reconcile run` fields | digest | Weekly review |
| A14 | P3 | HTTP 429 count on e-sign routes | digest, spike > baseline | Throttle review |

## Heartbeat and uptime

| ID | Sev | Monitor | Condition |
|---|---|---|---|
| H1 | P2 | Absence: `[esign] reconcile run` (emitted by the reconcile route on every accepted run) | none in 30 min (cron is every 15 min; allow GitHub delay). **Do not use GitHub as the heartbeat: the script emits none and a disabled/dropped schedule sends no failure email** |
| H2 | P2 | Absence: backup run (`esign-evidence-backup` is hourly at :17) | no successful run in 3 h (use a final `curl` heartbeat step once added, or GitHub API check) |
| U1 | P1 | Uptime: signing app `/` | non-200 for 3 consecutive 1-min checks |
| U2 | P2 | Uptime: `https://<toolbox>/api/webhooks/esign-docuseal` | expect **405** to GET; anything else alerts |
| U3 | P3 | DocuSeal status page + weekly webhook "Failed" log review | subscription to both people |

## Provider mapping notes
- **Better Stack:** Vercel log drain source; each rule = a Logs query alert (`message LIKE '%[esign] webhook_rejected%'`, count > 5 over 10 min). Heartbeat H1 = "Log absence" alert. Uptime U1/U2 = HTTP monitors with expected status code. Call/push/email policy = on-call schedule with both people.
- **Sentry:** logs are not errors; use Sentry Logs/Alerts if enabled, else forward only A11 (errors). Cron Monitors can model H1 via a check-in step added to the workflow (needs a code change; not built).
- **Datadog:** Vercel log integration; Log Monitors per rule (`@message:"[esign] webhook_rejected"`), "no data" condition for H1/H2, Synthetics for U1/U2.
- Tests: M1 (drain), M2 (A4 forged webhook), M3/M4 (A9/H1) in the activation runbook must be demonstrated, not assumed.
