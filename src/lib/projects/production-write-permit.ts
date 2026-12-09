// A request-scoped permit for ONE Production Cin7 write target. Held in AsyncLocalStorage so it cannot leak to another request or be created by a background job that never
// ran the decision: the Cin7 gateway refuses a Production write for a protected organisation/instance unless the permit in scope names exactly that target.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Cin7Credentials } from "@/cin7/types";
import { isProtectedTarget, isUnrestrictedProduction } from "./production-write-control";

export interface WritePermit { orgId: string; instanceId: string; action: string; confirmationId: string }
const store = new AsyncLocalStorage<WritePermit>();

/** Runs `fn` with the permit in scope. Only call this AFTER decideProductionWrite allowed the target and a confirmation was consumed. */
export const runWithWritePermit = <T>(permit: WritePermit, fn: () => Promise<T>): Promise<T> => store.run(permit, fn);
/** Holds the permit for the rest of the current async flow (a server action that cannot be wrapped in a callback). */
export const enterWritePermit = (permit: WritePermit): void => { store.enterWith(permit); };
export const currentWritePermit = (): WritePermit | undefined => store.getStore();

/**
 * The gateway check for a non-GET Cin7 request. Returns the refusal text, or null when the request may proceed. It applies only to an unrestricted Production deployment and
 * only to credentials tagged with a protected organisation or instance. Untagged credentials are used only by diagnostics and connection tests, which read.
 */
export function protectedWriteRefusal(env: Readonly<Record<string, string | undefined>>, creds: Pick<Cin7Credentials, "orgId" | "instanceId">): string | null {
  if (!isUnrestrictedProduction(env) || !isProtectedTarget(creds)) return null;
  const p = currentWritePermit();
  if (p && p.orgId === creds.orgId && p.instanceId === creds.instanceId) return null;
  return "Production writes to the NewQuip Cin7 company need an approved, confirmed write; this request had none. Nothing was sent to Cin7.";
}
