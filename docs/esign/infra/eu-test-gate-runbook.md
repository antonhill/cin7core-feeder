# EU DocuSeal test gate (E1 step 6): runbook, ready to run once an EU account exists

Status: prepared 2026-12-06, **not run**. Needs an EU DocuSeal account and an EU **test** API key (owner). Nothing here buys,
signs or accepts anything; the owner accepts the DocuSeal Terms (which binds the DPA) when creating the account, so this waits for
counsel (`docs/esign-docuseal-dpa-terms-review.md`).

## Goal
Confirm that DocuSeal's vendor-stated EU origins in PR #322 are exactly what the signing form needs on a real EU test-mode
submission: nothing missing (signing works) and nothing extra (trim anything unused). Evidence is a network and console log
summary, no secrets.

## Prerequisites (owner)
1. EU account at docuseal.eu; find out on creation whether the free plan provides **test-mode API access and webhooks**. If the API needs the paid plan, **stop and ask** (the cheapest unlock is one monthly Pro seat at $20, still before any live use).
2. Create an EU **test** API key and a webhook secret. Enter them only through hidden prompts, never in chat or files.

## Setup (engineer, sandbox only; nothing touches production)
1. Branch: `feature/esign-eu-region-compat` (PR #322).
2. **Signing-app Preview** on the sandbox signing project: Preview deployment of the branch with `ESIGN_DOCUSEAL_REGION=eu` as a branch-scoped Preview variable (the other four settings as for the sandbox app).
3. **Sandbox Toolbox Preview** for the same branch: `DOCUSEAL_API_BASE=https://api.docuseal.eu`, the EU test key and webhook secret (hidden prompts), `ESIGN_SIGNING_APP_ORIGIN` pointing at the EU signing Preview. Sandbox guards stay on (test-mode attestation, allow-listed recipient, Spark Demo data only).
4. DocuSeal EU webhook to the sandbox relay or Preview route, events form.viewed, started, completed, declined.

## Run
1. **Contract check** (the existing script, EU base): `DOCUSEAL_API_BASE=https://api.docuseal.eu`, test key, webhook secret, recipient = a Spark test mailbox. Expect PASS for embed source, `embed_src` equality, document host allow-list, PDF download, webhook signature. Record any FAIL.
2. **Signing page on the EU Preview:** send one fictitious quotation (Spark Demo) to the test mailbox, open the link, enter the OTP, sign.
3. In the browser, record: (a) console CSP violations, especially `worker-src`, `blob:`, `media-src`, `manifest-src`; (b) the network log: every host contacted; (c) that the form renders with page images; (d) **no request to any docuseal.com host and none to eideasy.**
4. Complete the signing and let the webhook and acceptance flow run; confirm the evidence downloads and verifies (signed PDF, audit log, hashes) and the evidence file host passes the adapter's allow-list (a different host would be refused, which is the safe outcome and must be reported).
5. Confirm the OTP email arrives and is six digits (valid ten minutes).

## Pass criteria
- Signing completes end to end on the EU Preview with no CSP violation that matters.
- Every host in the network log is inside the EU policy (script, frame/API, images bucket, styles and fonts).
- No US host and no eID host contacted.
- Evidence stored and verified.

## Outcomes
- **PASS, no changes:** record it, mark the EU origins "observed", remove the "vendor-stated" wording.
- **Violation or blocked host:** add only that exact origin and directive to **both** region tables (pinned by test), re-run tests and the independent review of the delta, re-run the gate.
- **Unused origin:** trim it from both tables.
- **Evidence host refused:** report it; the fix is an exact host entry in the adapter's download allow-list, reviewed separately.

## Evidence to keep
Date, DocuSeal region, submission id (not secrets), contract-check output, console and network summary, result of each pass criterion. Store in the activation log. Delete the test submission afterwards (test mode).
