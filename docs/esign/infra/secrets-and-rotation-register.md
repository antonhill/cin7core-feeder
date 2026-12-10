# E-sign secrets and rotation register (template; names only, never values)

Keep the filled register in the owner's private system, not in git, if it contains account identifiers. Never record, paste or screenshot a value.
Sandbox-only variables that MUST NOT exist in Production: `ESIGN_SANDBOX_ATTESTATION`, `ESIGN_SANDBOX_CIN7_INSTANCE_ID`, `ESIGN_RECIPIENT_ALLOWLIST`, `ESIGN_TOOLBOX_BYPASS`.

| Name | Location (project/scope) | Type | Purpose | Owner | Created | Last rotated | Next due | Overlap rule | Verified by |
|---|---|---|---|---|---|---|---|---|---|
| `DOCUSEAL_API_KEY` | Vercel Toolbox Production, Sensitive | secret | DocuSeal EU live API | [OWNER] | | | +12 mo / staff change | new -> env -> redeploy -> revoke old | |
| `DOCUSEAL_API_BASE` | Vercel Toolbox Production | config | `https://api.docuseal.eu` | | | n/a | | | |
| `DOCUSEAL_WEBHOOK_SECRET` | Vercel Toolbox Production, Sensitive | secret | webhook HMAC | [OWNER] | | | +12 mo | change DocuSeal and env together; gap 401 then retry | |
| `ESIGN_SIGNING_APP_KEYS` | Vercel Toolbox Production, Sensitive | secret (list by key id) | Toolbox accepts signing-app HMAC | [OWNER] | | | +12 mo | add new id, switch app, remove old | |
| `ESIGN_SIGNING_APP_KEY_ID`, `ESIGN_SIGNING_APP_KEY` | Vercel signing-app Production, Sensitive | secret | signing-app client | [OWNER] | | | +12 mo | with the list above | |
| `ESIGN_RECONCILE_KEYS` | Vercel Toolbox Production, Sensitive | secret (list) | Toolbox accepts reconcile HMAC | [OWNER] | | | +12 mo | add/switch/remove | |
| `ESIGN_RECONCILE_KEY_ID`, `ESIGN_RECONCILE_KEY` | GitHub env `esign-production`, secrets | secret | scheduler caller | [OWNER] | | | +12 mo | with the list above | |
| `ESIGN_BACKUP_SUPABASE_SERVICE_ROLE_KEY` | GitHub env `esign-production`, secret | secret (high privilege) | read `esign_documents` + Storage | [OWNER] | | | on staff change / +12 mo | Supabase key roll; verify backup run green | |
| `ESIGN_BACKUP_SUPABASE_URL` | GitHub env var | config | Supabase project URL | | | n/a | | | |
| `ESIGN_BACKUP_BUCKET` / `ESIGN_BACKUP_ROLE_ARN` / `ESIGN_BACKUP_REGION` | GitHub env vars | config | S3 target (CFN Outputs) | | | n/a | | | |
| `ESIGN_RECONCILE_URL` | GitHub env var | config | Toolbox https origin | | | n/a | | | |
| `ESIGN_SIGNING_APP_ORIGIN` / `ESIGN_TOOLBOX_ORIGIN` | Vercel Production | config | origins | | | n/a | | | |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Vercel Toolbox Production, Sensitive | secret | email (click tracking OFF) | [OWNER] | | | +12 mo | new -> env -> revoke old | |
| `ENCRYPTION_KEY` | Vercel Toolbox Production | secret | existing, unchanged | [OWNER] | | per existing process | | | |
| Switches: `ESIGN_ENABLED`, `ESIGN_PROFILE`, `ESIGN_PROVIDER_MODE`, `ESIGN_SIGNING_APP_PRODUCTION`, repo vars `ESIGN_BACKUP_ENABLED`, `ESIGN_RECONCILE_SCHEDULE_ENABLED` | Vercel / GitHub | switch | state recorded with date/approver on each change | [OWNER] | | | | | |
| AWS KMS CMK `alias/esign-evidence-backup` | AWS backup account | key | rotation is automatic (on) | [OWNER] | | auto yearly | verify annually | | |
| GitHub OIDC role `esign-evidence-backup-writer` | AWS backup account | role | no stored AWS keys; review trust sub annually | [OWNER] | | n/a | | | |
| AWS root / admin MFA | AWS backup account | credential | owner-held | [OWNER] | | | review yearly | | |

## Legal holds register (append-only)
| Request id | Requested by | Reason (short) | Set (date, actor) | Released (date, approver) |
|---|---|---|---|---|
