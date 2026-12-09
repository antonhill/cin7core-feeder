// Direct (non-engine) approval paths: used only when the approvals engine is switched off or unavailable. The engine enforces separation of duties itself;
// without it the direct functions must not let a person approve what they prepared. There is NO override here: an override needs the engine's reason and audit trail.
const lc = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/** Throws when the approver is any of the preparers. An unknown approver is refused too. */
export function assertNotOwnApproval(approverEmail: string | null | undefined, preparers: ReadonlyArray<string | null | undefined>, what: string): void {
  const me = lc(approverEmail);
  if (!me || me === "unknown") throw new Error(`Your identity could not be established, so you cannot approve ${what}.`);
  if (preparers.some((p) => lc(p) === me)) throw new Error(`You prepared ${what}, so someone else must approve it. (The approvals engine is off, so the explicit override is not available.)`);
}
