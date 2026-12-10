# NewQuip January UAT deployment

Isolated from Toolbox production and from the November `newquip-uat` project. Preview deployments only; no Git link; Vercel sign-in protection on.

## Source
`scripts/newquip-uat-jan/prepare-deploy.sh <commit> <empty dir>` produces the exact upload. The only difference from the commit is `vercel.json`, which removes all scheduled jobs.

## Configuration (names only; values never in this repository)
| Preview variable | Purpose |
|---|---|
| `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | The isolated test project only |
| `ENCRYPTION_KEY` | Unique to this environment; the stored Cin7 connection can only be read with it |
| `CIN7_READ_ONLY` | Any value: every non-GET Cin7 request is refused (also enforced by the test database itself) |
| `NEWQUIP_AUTO_PRICING`, `NEWQUIP_AUTO_PRICING_FROM` | Automatic pricing for quotations created after the cutoff |
| `OPENEXCHANGERATES_APP_ID` | Exchange-rate feed |
| `NEWQUIP_UAT_PROVISIONAL_BASIS` | UAT-only door allowance; not a NewQuip-approved price |

Deliberately absent: `CRON_SECRET`, any email key, any Cin7 write switch, `CIN7_CREDENTIAL_STORE`.

## Data held only in the database (restore by hand, not from source)
Users and roles; the read-only Cin7 connection (entered by the owner); product catalogue (Migrate "products" pull); commercial settings; package mappings; company details.

## Not reproducible from source
Vercel variable values, the database content above, and the Supabase Auth settings (sign-ups disabled).
