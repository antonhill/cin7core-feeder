# NewQuip filtered export: validation record (Stream A, 2026-12-07)

Branch `feature/newquip-deployment-profile`. Dry run only: scratch directory, no database, no deployment. Command:
`node scripts/newquip-export-dry-run.mjs --out <scratch>`; manifests: `node scripts/newquip-escrow-manifests.mjs --tree <scratch>/tree --out docs/newquip/escrow/generated`.

## Deployment profile
`DEPLOYMENT_PROFILE` (src/lib/deployment-profile.ts): unset/`toolbox` = shared deployment, behaviour unchanged; `newquip` = org ids from `NEWQUIP_ORG_IDS`,
Cin7 instance from `NEWQUIP_CIN7_INSTANCE_ID`, denylist from `NEWQUIP_OPERATIONAL_CUSTOMER_DENYLIST`; unset or malformed => empty => nobody is a NewQuip org
(fail closed); any other profile value throws at load. Shared-profile defaults live in src/newquip/profile-defaults.ts, replaced in the export by an overlay
that carries no other-customer names. The two SaaS-page overlays (marketing home, billing) remain: they are Spark SaaS pages, not tenant configuration.
Tests: src/newquip/__tests__/deployment-profile.test.ts.

## Review round 1 fixes (2026-12-07)
- **Closure bug found and fixed:** the root pattern `src/app/api/newquip-` (a prefix without trailing slash) matched nothing, so the six NewQuip API routes
  (quote preview/documents/responses, budget preview/variance, response evidence) were missing from the first export. Prefix matching fixed; they now ship.
- Client-bundle fix: `AppNav`/`AppShell`/`module-nav` run in the browser, where `DEPLOYMENT_PROFILE`/`NEWQUIP_ORG_IDS` do not exist. NewQuip visibility now comes from a
  server-computed `isNewquipOrg` (getCurrentUserInfo -> layout -> nav props); module-nav no longer imports the org list. Tests prove the flag, not the org id, drives the nav.
- `scheduled-push-boundary` and `internal-tenant-scoping-route` stay in the export, adapted to assert on files that exist (the push-gate modules and `sync` route must always exist).
- Redaction now uses the TypeScript parser for ts/tsx/js (comments only, including those before closing brackets) and a string/dollar-quote-aware lexer for sql (`--` and block
  comments only). Behaviour check is independent: ts files must print to the identical program with comments removed; sql files must have identical code after
  recomputing and stripping comments on each text. Pseudonymisation is restricted to identifier names, string/template text and comments, and is checked for injectivity and
  unchanged syntax-tree shape. Names in string literals or code are never redacted; they would be reported.
- p0-checklist / p0-project tests now supply their own synthetic denylist instead of being excluded.
- Under `DEPLOYMENT_PROFILE=newquip`, an empty `NEWQUIP_ORG_IDS` or `NEWQUIP_OPERATIONAL_CUSTOMER_DENYLIST` logs a server warning (tested); the former still fails closed.

## Export results
See the commit message / report for the counts of the final run. Other-customer mentions: 0. Guard tests not shipped: 7 files, each with a recorded reason in
scripts/newquip-profile.json `exportExcludeTests` (they guard Toolbox code that is not exported or inventory the whole repo). **They need independent validation.**

## Remaining gaps (not PASS items)
- Migration comments redacted only in the export; the migration SQL itself still contains other-customer table/column design for historic modules (0047-0100 warehouse/fulfilment). Replaying them in a dedicated DB creates empty Toolbox tables; owner decision whether to ship them.
- Operational probe scripts, `.env.example` (contains a public anon key and a Spark project ref) are not exported. Deposit needs its own `.env.example` (see env-catalogue).
- Licences: LGPL/MPL transitive packages flagged in generated/licences.md for human review; 2 packages with no declared licence.
- Secrets manifest owner/location fields are TBD placeholders for NewQuip to complete. ENCRYPTION_KEY re-encryption path is designed but not implemented.
- Redaction/exclusion lists are heuristic regex: a new customer name requires updating OTHER_RE.
