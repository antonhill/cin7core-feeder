# NewQuip environment variable catalogue (names only)

Generated from the filtered export. No values are recorded here or anywhere in the deposit.

| Name | Kind | Requirement | Purpose | Files |
|---|---|---|---|---|
| `CIN7_CREDENTIAL_STORE` | config | required | `uat` selects the UAT credential column; anything else uses production credentials. | 1 |
| `CIN7_MANUAL_PUSH_PROTECTED_INSTANCE_IDS` | config | safety-flag | Instances no actor may push master data to. | 1 |
| `CIN7_RATE_LIMIT_BURST` | config | optional | Limiter burst (clamped <= 10). | 1 |
| `CIN7_SCHEDULED_PUSH_INSTANCE_IDS` | config | safety-flag | Default-deny allowlist of instances the scheduled job may push to. Empty = none. | 1 |
| `CRON_SECRET` | secret | required | Bearer secret for scheduled/internal routes. | 1 |
| `DEPLOYMENT_PROFILE` | config | required | Selects the deployment profile. Must be `newquip` for a dedicated NewQuip deployment; unknown values stop the app (fail closed). | 1 |
| `ENCRYPTION_KEY` | secret | required | AES-GCM key (32 random bytes, base64) protecting stored Cin7 credentials. NEVER deposited; see credential re-encryption plan. | 3 |
| `LEMONSQUEEZY_STORE_ACTIVE` | config | not-needed | Spark SaaS billing; unused by the dedicated profile (billing overlay). | 1 |
| `NEWQUIP_CIN7_DIAGNOSTIC_ENABLED` | config | safety-flag | Enables the read-only Cin7 diagnostic. | 1 |
| `NEWQUIP_CIN7_INSTANCE_ID` | config | required | uuid of the NewQuip Cin7 instance row the acceptance proofs may use. | 1 |
| `NEWQUIP_CIN7_WRITES_ENABLED` | config | safety-flag | Cin7 writes from Projects. OFF unless exactly `true` AND other gates pass (src/lib/projects/write-flag.ts). | 1 |
| `NEWQUIP_DEMO_QUOTE_ID` | config | optional | Demo quote reference. | 1 |
| `NEWQUIP_OPERATIONAL_CUSTOMER_DENYLIST` | config | optional | Comma-separated customer-name substrings that proof projects must never use. | 1 |
| `NEWQUIP_ORG_IDS` | config | required | Comma-separated NewQuip organisation uuid(s). Unset/malformed => no organisation is NewQuip (fail closed). | 1 |
| `NEWQUIP_PRESENTER_ACCESS_KEY` | secret | optional | Access key for the presenter/demo view. | 1 |
| `NEWQUIP_PRODUCTION_EMAIL_ENABLED` | config | safety-flag | Production customer email. OFF unless exactly `true`. | 1 |
| `NEWQUIP_ROLE_SWITCH_EMAILS` | config | optional | Allowlist of emails that may use the POC role switch. | 1 |
| `NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED` | config | safety-flag | Toolbox Quote -> Cin7 write switch for the NewQuip org. OFF unless exactly `true` (src/newquip/toolbox-quote-write.ts). | 1 |
| `NEWQUIP_UAT_TEST_CUSTOMER_EMAIL` | config | optional | Test recipient used in UAT. | 2 |
| `NEXT_PUBLIC_BUILD_REF` | platform | build | Set by next.config from the git ref. | 1 |
| `NEXT_PUBLIC_BUILD_SHA` | platform | build | Set by next.config from the git SHA. | 1 |
| `NEXT_PUBLIC_NEWQUIP_APPROVALS_DISABLED` | public | optional | UI flag. | 1 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | public | required | Supabase anon (publishable) key; public by design, RLS protects data. | 3 |
| `NEXT_PUBLIC_SUPABASE_URL` | public | required | Same URL, exposed to the browser; also drives the CSP. | 4 |
| `NODE_ENV` | platform | platform | Node runtime mode. | 5 |
| `RATE_LIMIT_RPS` | config | optional | Cin7 API limiter refill rate (clamped <= 0.9). | 1 |
| `RESEND_API_KEY` | secret | optional | Email provider key. A key alone never enables production email. | 1 |
| `RESEND_FROM_EMAIL` | config | optional | Sender address on a verified domain. | 1 |
| `SUPABASE_SERVICE_ROLE_KEY` | secret | required | Bypasses RLS. Server-side only. Rotate in Supabase dashboard. | 1 |
| `SUPABASE_URL` | config | required | Project URL of the NewQuip Supabase project. | 1 |
| `VERCEL_ENV` | platform | platform | Provided by Vercel (production/preview/development). | 1 |
| `VERCEL_GIT_COMMIT_REF` | platform | platform | Provided by Vercel. | 1 |
| `VERCEL_GIT_COMMIT_SHA` | platform | platform | Provided by Vercel. | 2 |

All names classified.
