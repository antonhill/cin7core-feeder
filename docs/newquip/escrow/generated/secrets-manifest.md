# NewQuip secrets manifest (names only)

Secret VALUES are never placed in the escrow deposit, repository, reports or tickets. This lists what a recovering operator must be able to supply.

| Secret | Requirement | Purpose | Held in (to confirm) | Generated/rotated by | Rotation procedure |
|---|---|---|---|---|---|
| `CRON_SECRET` | required | Bearer secret for scheduled/internal routes. | TBD: NewQuip secret store | TBD (named owner) | Regenerate at provider, update deployment env, redeploy |
| `ENCRYPTION_KEY` | required | AES-GCM key (32 random bytes, base64) protecting stored Cin7 credentials. NEVER deposited; see credential re-encryption plan. | TBD: NewQuip secret store | TBD (named owner) | Re-encrypt stored Cin7 credentials under a NewQuip-owned key (plan: docs/newquip/architecture/db-rehearsal.md) |
| `NEWQUIP_PRESENTER_ACCESS_KEY` | optional | Access key for the presenter/demo view. | TBD: NewQuip secret store | TBD (named owner) | Regenerate at provider, update deployment env, redeploy |
| `RESEND_API_KEY` | optional | Email provider key. A key alone never enables production email. | TBD: NewQuip secret store | TBD (named owner) | Regenerate at provider, update deployment env, redeploy |
| `SUPABASE_SERVICE_ROLE_KEY` | required | Bypasses RLS. Server-side only. Rotate in Supabase dashboard. | TBD: NewQuip secret store | TBD (named owner) | Regenerate at provider, update deployment env, redeploy |

External accounts needed (no credentials recorded): Supabase project (dedicated NewQuip), Vercel project, Cin7 Core API account (NewQuip's own), email provider, GitHub repository.
