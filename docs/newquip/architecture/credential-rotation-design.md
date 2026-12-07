# NewQuip credential re-encryption / key independence (design + tested script)

Status: script and self-test built and passing on synthetic data (2026-12-07). NOT run against any real database or real key. No key value appears in this repository, in reports, or in the escrow deposit.

## Problem
`cin7_instances.application_key_encrypted` and `application_key_encrypted_uat` (AES-256-GCM, `src/cin7/crypto.ts`) are sealed with `ENCRYPTION_KEY`. Today that is Spark's shared Toolbox key. A dedicated NewQuip database that still needs the shared key leaves NewQuip permanently dependent on Spark, and means Spark's key protects NewQuip's data (and vice versa).
`ENCRYPTION_KEY` is also used as an HMAC secret for two short-lived signed tokens (`src/lib/demo-mode/token.ts`, `src/lib/approvals/active-role-token.ts`); these are not stored, so a new key only invalidates tokens in flight (users re-pick their active role once).

## Procedure (cut-over day, after the data copy; the copy moves credential columns as opaque ciphertext and never decrypts them)
1. Generate the NewQuip-only key (32 random bytes, base64) on a NewQuip-controlled machine. Store it **only** in the NewQuip Vercel project's environment and in NewQuip's own secret custody (their password manager / sealed envelope). It is never put in the repository, the escrow deposit, tickets, email or reports.
2. An authorised Spark engineer supplies the old key to the process **by environment variable only** (`OLD_ENCRYPTION_KEY`), alongside `NEW_ENCRYPTION_KEY`, in a shell that is closed afterwards; `scripts/newquip-db-rehearsal/credentials/rotate-credentials.mjs` runs against the **NewQuip** database (dry run first, then `apply`).
3. Per credential: decrypt with the old key in memory, encrypt with the new key (fresh IV), decrypt the result with the new key and compare to the plaintext (round-trip proof), write, zero the buffers. All writes are one transaction; any credential readable with neither key aborts and rolls back everything.
4. Verify without exposing values: the existing read-only Cin7 connection check from the NewQuip app (UAT first) must succeed with the new key. Re-running the script reports every row `already-new`.
5. Set the new key in the NewQuip project, redeploy, and **delete the old key from the NewQuip environment** (it never belonged there). Spark destroys its copy of the NewQuip-only exposure: the old key remains Spark's key for Toolbox/other tenants and is not rotated by this.
6. Rollback before cut-over completes: the source database and its ciphertext are untouched; point back at it.

## Escrow rules
The deposit contains: this document, the script, the self-test, and the NAMES of the variables (`ENCRYPTION_KEY`, `OLD_ENCRYPTION_KEY`, `NEW_ENCRYPTION_KEY`). It contains no key values. Key custody is a separate sealed process in the escrow agreement (to be agreed with the escrow agent / counsel, TBD): the live NewQuip key is held by NewQuip and, if agreed, a sealed copy by the escrow agent outside the code deposit.

## Evidence (`results/credential-rotation-selftest.json`, 11/11)
dry run changes nothing; apply rotates all; plaintext round-trips under the new key and no longer under the old; IV re-randomised; idempotent; unreadable credential aborts atomically; identical or wrong-length keys refused without echoing them; reports contain no key or plaintext.

## Gaps and follow-ups
- Real Cin7 connection check with a rotated key is not tested (needs the UAT credential and approval).
- Recommended follow-up (separate small change, not done): derive the two token HMAC secrets from the key with distinct labels (domain separation) instead of using the raw key, and add a key-version prefix to ciphertext (`v2.`) to make future rotations unambiguous. Needs independent review (credential boundary).
- Scope: only the two columns above store Toolbox-key ciphertext (grep of `encrypt(` callers: instances and UAT-credential actions). Re-grep before cut-over.
