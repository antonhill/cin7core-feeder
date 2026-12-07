# NewQuip filtered export: validation record (Stream A, 2026-12-07)

Branch `feature/newquip-deployment-profile`. Dry run only: scratch directory, no database, no deployment. Command:
`node scripts/newquip-export-dry-run.mjs --out <scratch>`; manifests: `node scripts/newquip-escrow-manifests.mjs --tree <scratch>/tree --out docs/newquip/escrow/generated`.

## Deployment profile
`DEPLOYMENT_PROFILE` (src/lib/deployment-profile.ts): unset/`toolbox` = shared deployment, behaviour unchanged; `newquip` = org ids from `NEWQUIP_ORG_IDS`,
Cin7 instance from `NEWQUIP_CIN7_INSTANCE_ID`, denylist from `NEWQUIP_OPERATIONAL_CUSTOMER_DENYLIST`; unset or malformed => empty => nobody is a NewQuip org
(fail closed); any other profile value throws at load. Shared-profile defaults live in src/newquip/profile-defaults.ts, replaced in the export by an overlay
that carries no other-customer names. The two SaaS-page overlays (marketing home, billing) remain: they are Spark SaaS pages, not tenant configuration.
Tests: src/newquip/__tests__/deployment-profile.test.ts.

## Export results
- Previous state: 11 guard-test failures (RC base) / 20 after tightening scans; other-customer mentions in 15 shared files + migrations.
- Now: **303 test files, 3663 tests pass inside the export; `npm ci`, `tsc --noEmit`, `next build` (DEPLOYMENT_PROFILE=newquip) all exit 0 on a fresh copy with no symlinked node_modules.**
- Other-customer mentions: **0** (scan includes tests) after (a) comment-only redaction of customer names in exported source/migration comments, verified
  by confirming executable text is identical before/after, (b) pseudonymised fixtures in two test files, (c) one justified false positive (`lbl` SQL column alias in
  supabase/tests/0097).
- Guard tests not shipped (each with a recorded reason in scripts/newquip-profile.json `exportExcludeTests`): 11 files, all of which guard Toolbox code that is not in the export,
  inventory whole-repo state, or hard-code other customers' names. **These exclusions need independent validation before they count as accepted.**
- Service-role allowlist is filtered to files that exist in the export so the guard stays meaningful.

## Remaining gaps (not PASS items)
- Migration comments redacted only in the export; the migration SQL itself still contains other-customer table/column design for historic modules (0047-0100 warehouse/fulfilment). Replaying them in a dedicated DB creates empty Toolbox tables; owner decision whether to ship them.
- Operational probe scripts, `.env.example` (contains a public anon key and a Spark project ref) are not exported. Deposit needs its own `.env.example` (see env-catalogue).
- Licences: LGPL/MPL transitive packages flagged in generated/licences.md for human review; 2 packages with no declared licence.
- Secrets manifest owner/location fields are TBD placeholders for NewQuip to complete. ENCRYPTION_KEY re-encryption path is designed but not implemented.
- Redaction/exclusion lists are heuristic regex: a new customer name requires updating OTHER_RE.
