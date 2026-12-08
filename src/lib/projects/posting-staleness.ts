// The stale-PENDING window, in its own dependency-free module so client-safe code (claim-cin7-status, commercial-billing-state) can use the SAME rule the
// posting flow uses without importing cin7-posting (which needs node:crypto). cin7-posting re-exports both names unchanged.

/** A PENDING row older than this is presumed orphaned (the process died mid-call) and must be reconciled before anything else. */
export const STALE_PENDING_MS = 5 * 60 * 1000;

export const isStalePending = (requestedAt: string, now: number = Date.now()): boolean => now - Date.parse(requestedAt) > STALE_PENDING_MS;

/** Cin7 can still be committing, or not yet listing, a record just after a timeout: a "not found" proves nothing until this long after the attempt. */
export const NO_WRITE_SETTLE_MS = 10 * 60 * 1000;
export const SETTLING_MESSAGE = "Not found in Cin7 yet, but it is too soon after the attempt to be sure. Reconcile again 10 minutes after it was sent.";
/** False for an unreadable time (fail closed). */
export const hasSettled = (attemptedAtMs: number, now: number = Date.now()): boolean => now - attemptedAtMs >= NO_WRITE_SETTLE_MS;
