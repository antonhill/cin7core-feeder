// Test helper: a tiny in-memory stand-in for the service-role client.
// A tiny in-memory stand-in for the service-role client: enough query surface for the lifecycle, with the same rules the database trigger enforces replaced by plain rows.
export type Row = Record<string, unknown>;
export function fakeDb() {
  const tables: Record<string, Row[]> = {};
  const hooks: { afterRead?: (table: string) => void; failInsert?: (table: string) => boolean } = {};
  let n = 0;
  const q = (table: string) => {
    const rows = (tables[table] ??= []);
    const filters: Array<(r: Row) => boolean> = []; let op: "select" | "insert" | "update" | "delete" = "select"; let payload: Row = {}; let ord: [string, boolean] | null = null; let lim = Infinity;
    const exec = (): { data: unknown; error: { message: string } | null } => {
      const hit = () => rows.filter((r) => filters.every((f) => f(r)));
      if (op === "insert") {
        if (hooks.failInsert?.(table)) return { data: null, error: { message: "simulated insert failure" } };
        if (table.endsWith("s") && payload.key && rows.some((r) => r.org_id === payload.org_id && r.key === payload.key)) return { data: null, error: { message: "duplicate key value violates unique constraint" } };
        const r = { id: `id${++n}`, created_at: "2026-12-07T00:00:00Z", status: "DRAFT", rev: 1, content_hash: null, published_by_email: null, published_at: null, retired_at: null, ...payload }; rows.push(r); return { data: r, error: null };
      }
      if (op === "update") { const h = hit(); h.forEach((r) => Object.assign(r, payload, { rev: ((r.rev as number) ?? 1) + 1 })); return { data: h[0] ?? null, error: h.length ? null : { message: "no row" } }; }
      if (op === "delete") { for (const r of hit()) rows.splice(rows.indexOf(r), 1); return { data: null, error: null }; }
      let h = hit(); if (ord) { const [c, asc] = ord; h = [...h].sort((a, b) => ((a[c] as number | string) < (b[c] as number | string) ? -1 : 1) * (asc ? 1 : -1)); }
      const out = { data: h.slice(0, lim).map((r) => ({ ...r })), error: null }; hooks.afterRead?.(table); return out;
    };
    const c: Record<string, unknown> = {
      select: () => c, eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return c; }, order: (k: string, o: { ascending: boolean }) => { ord = [k, o.ascending]; return c; }, limit: (x: number) => { lim = x; return c; },
      insert: (p: Row) => { op = "insert"; payload = p; return c; }, update: (p: Row) => { op = "update"; payload = p; return c; }, delete: () => { op = "delete"; return c; },
      single: async () => { const r = exec(); return { data: Array.isArray(r.data) ? r.data[0] : r.data, error: r.error }; },
      maybeSingle: async () => { const r = exec(); return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error }; },
      then: (res: (v: unknown) => unknown) => res(exec()),
    };
    return c;
  };
  return { db: { from: (t: string) => q(t) } as never, tables, hooks };
}
