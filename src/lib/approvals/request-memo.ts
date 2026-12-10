import type { createServiceRoleClient } from "@/supabase/server";

type Db = ReturnType<typeof createServiceRoleClient>;

/**
 * A memo that lives for ONE authorisation (one action or one page render) and is passed explicitly by the caller that created it. It is never global and never
 * shared between requests, so a permission, role or approval state can not go stale across requests: each action reads the database afresh. Its only job is to stop
 * one authorisation from asking the database the same question several times in a row (the role rows and the role-switch lookup were each read 3-4 times per action).
 */
export class RequestMemo {
  private readonly cache = new Map<string, Promise<unknown>>();
  once<T>(key: string, read: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit) return hit as Promise<T>;
    const p = read();
    this.cache.set(key, p);
    return p;
  }
}

/** The raw org_functional_roles rows of an organisation (the SAME query the role store and the role-switch store each used to issue), read once per memo. Errors are returned, not thrown: each caller keeps its own error rule. */
export function roleRows(db: Db, orgId: string, memo?: RequestMemo) {
  const read = async () => db.from("org_functional_roles").select("*").eq("org_id", orgId);
  return memo ? memo.once(`role-rows:${orgId}`, read) : read();
}
