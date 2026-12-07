// Copy ONE organisation's rows from a source Postgres to a target Postgres (same schema), verified, atomically.
// Library (used by dry-run.mjs against PGlite) + notes for the real run. NEVER run against production without owner approval:
// the real run is a read-only transaction on the source and a single all-or-nothing transaction on the (empty) target.
//
// Driver interface (so the same code runs on PGlite today and on node-postgres for the real cut-over):
//   { query(sql, params?) -> Promise<{rows}>, exec(sql) -> Promise<any> }
import { selectedTables, classified, orgFilter } from './manifest.mjs'

const qi = n => '"' + n.replace(/"/g, '""') + '"'
const now = () => performance.now()

export async function listPublicTables(db) {
  return (await db.query(`select c.relname t from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r' order by 1`)).rows.map(r => r.t)
}
async function columns(db, t) {
  return (await db.query(`select a.attname n, format_type(a.atttypid,a.atttypmod) ty from pg_attribute a where a.attrelid=$1::regclass and a.attnum>0 and not a.attisdropped order by a.attnum`, ['public.' + qi(t)])).rows
}
async function pkCols(db, t) {
  return (await db.query(`select a.attname n from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=any(i.indkey) where i.indrelid=$1::regclass and i.indisprimary order by array_position(i.indkey::int2[], a.attnum)`, ['public.' + qi(t)])).rows.map(r => r.n)
}
async function fkList(db) {
  return (await db.query(`select c.conrelid::regclass::text child, c.confrelid::regclass::text parent,
      (select array_agg(a.attname order by k.ord) from unnest(c.conkey) with ordinality k(attnum, ord) join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum) ccols,
      (select array_agg(a.attname order by k.ord) from unnest(c.confkey) with ordinality k(attnum, ord) join pg_attribute a on a.attrelid=c.confrelid and a.attnum=k.attnum) pcols
    from pg_constraint c where c.contype='f' and c.connamespace='public'::regnamespace`)).rows
}

/** Topological order (parents first). Cycles (projects<->project_variations, newquip_quotes<->projects, claims self-ref) are broken by name; safe because FK checks are off in replica mode and re-verified afterwards. */
export function fkOrder(tables, fks) {
  const set = new Set(tables), deps = new Map(tables.map(t => [t, new Set()]))
  for (const f of fks) { const c = f.child.replace(/^public\./, ''), p = f.parent.replace(/^public\./, ''); if (set.has(c) && set.has(p) && c !== p) deps.get(c).add(p) }
  const out = [], done = new Set(), cyc = []
  const visit = (t, stack) => {
    if (done.has(t)) return
    if (stack.includes(t)) { cyc.push([...stack.slice(stack.indexOf(t)), t].join('>')); return }
    stack.push(t); for (const d of [...deps.get(t)].sort()) visit(d, stack); stack.pop()
    if (!done.has(t)) { done.add(t); out.push(t) }
  }
  for (const t of [...tables].sort()) visit(t, [])
  return { order: out, cycles: [...new Set(cyc)] }
}

export async function tableChecksum(db, t, whereSql, params) {
  const r = (await db.query(`select count(*)::int n, coalesce(md5(string_agg(h, '' order by h)), md5('')) ck from (select md5(to_jsonb(x)::text) h from ${qi(t)} x ${whereSql ? 'where ' + whereSql : ''}) s`, params)).rows[0]
  return { n: r.n, ck: r.ck }
}

export async function schemaParity(source, target, tables) {
  const problems = []
  for (const t of tables) {
    const a = JSON.stringify(await columns(source, t)), b = JSON.stringify(await columns(target, t))
    if (a !== b) problems.push(`column list/type mismatch on ${t}`)
  }
  return problems
}

export async function fkOrphans(target, tables, fks) {
  const set = new Set(tables), out = []
  for (const f of fks) {
    const c = f.child.replace(/^public\./, ''), p = f.parent.replace(/^public\./, '')
    if (!set.has(c)) continue
    if (!set.has(p) && !/^auth\./.test(f.parent)) {
      // parent table is NOT part of this copy: any non-null reference would dangle in the target -> report it
      const nn0 = f.ccols.map(cc => `c.${qi(cc)} is not null`).join(' and ')
      const n0 = (await target.query(`select count(*)::int n from ${qi(c)} c where ${nn0}`)).rows[0].n
      if (n0) out.push({ child: c, parent: p, cols: f.ccols.join(','), orphans: n0, note: 'parent table not copied' })
      continue
    }
    const on = f.ccols.map((cc, i) => `p.${qi(f.pcols[i])} = c.${qi(cc)}`).join(' and ')
    const nn = f.ccols.map(cc => `c.${qi(cc)} is not null`).join(' and ')
    const ptab = /^auth\./.test(f.parent) ? f.parent : qi(p)
    const n = (await target.query(`select count(*)::int n from ${qi(c)} c where ${nn} and not exists (select 1 from ${ptab} p where ${on})`)).rows[0].n
    if (n) out.push({ child: c, parent: p, cols: f.ccols.join(','), orphans: n })
  }
  return out
}

/**
 * options: { orgId, withCacheSmall, withCacheLarge, authUsers: 'require'|'copy-from-source', batch, dryRunOnly }
 * authUsers 'require'  (REAL RUN): every org_members.user_id must already exist in target auth.users (created via the auth plan with the SAME uuid).
 * authUsers 'copy-from-source' (TEST ONLY): copy id/email rows of this org's members into the target auth.users stub.
 */
export async function copyOrg(source, target, opts) {
  const { orgId, withCacheSmall = false, withCacheLarge = false, authUsers = 'require', batch = 500 } = opts
  const report = { orgId, startedAt: new Date().toISOString(), tables: [], preflight: {}, timings: {} }
  const T0 = now()

  // ── preflight (read-only) ──────────────────────────────────────────────
  const srcTables = await listPublicTables(source), tgtTables = await listPublicTables(target)
  const unclassified = srcTables.filter(t => !classified().has(t))
  if (unclassified.length) throw new Error('unclassified public tables (update manifest.mjs): ' + unclassified.join(', '))
  if (JSON.stringify(srcTables) !== JSON.stringify(tgtTables)) throw new Error('source/target table lists differ')
  const wanted = selectedTables({ withCacheSmall, withCacheLarge })
  const missing = wanted.filter(t => !srcTables.includes(t))
  if (missing.length) throw new Error('manifest lists tables absent from schema: ' + missing.join(', '))
  const parity = await schemaParity(source, target, wanted)
  if (parity.length) throw new Error('schema parity failed: ' + parity.join('; '))
  const fks = await fkList(source)
  const { order, cycles } = fkOrder(wanted, fks)
  report.preflight = { tables: wanted.length, cycles, schemaParity: 'ok', unclassified: 0 }
  for (const t of srcTables) {
    const n = (await target.query(`select count(*)::int n from ${qi(t)}`)).rows[0].n
    if (n) throw new Error(`target is not empty: ${t} has ${n} rows`)
  }
  const org = (await source.query(`select count(*)::int n from organizations where id=$1`, [orgId])).rows[0].n
  if (org !== 1) throw new Error('organisation not found in source')
  const members = (await source.query(`select user_id from org_members where org_id=$1`, [orgId])).rows.map(r => r.user_id)
  report.preflight.members = members.length
  report.timings.preflightMs = Math.round(now() - T0)

  // ── copy: consistent source snapshot, single atomic target transaction ──
  await source.exec('begin isolation level repeatable read read only')
  await target.exec('begin')
  try {
    await target.exec(`set local session_replication_role = replica`) // skips user triggers (immutability guards, touch triggers) and FK enforcement; FKs re-verified below
    const tc = now()
    if (authUsers === 'copy-from-source') {
      const rows = (await source.query(`select coalesce(jsonb_agg(to_jsonb(u)),'[]'::jsonb) j from auth.users u where id = any($1::uuid[])`, [members])).rows[0].j
      await target.query(`insert into auth.users select * from jsonb_populate_recordset(null::auth.users, $1::jsonb)`, [JSON.stringify(rows)])
    } else {
      const have = (await target.query(`select id from auth.users where id = any($1::uuid[])`, [members])).rows.length
      if (have !== members.length) throw new Error(`auth precondition failed: ${members.length - have} of ${members.length} org members missing from target auth.users`)
    }
    for (const t of order) {
      const ts = now()
      const where = orgFilter(t)
      const pk = await pkCols(source, t)
      const orderBy = pk.length ? pk.map(qi).join(',') : 'to_jsonb(x)::text'
      let copied = 0
      for (let off = 0; ; off += batch) {
        const j = (await source.query(`select coalesce(jsonb_agg(to_jsonb(s)),'[]'::jsonb) j from (select x.* from ${qi(t)} x where ${where} order by ${orderBy} limit ${batch} offset ${off}) s`, [orgId])).rows[0].j
        if (!j.length) break
        await target.query(`insert into ${qi(t)} select * from jsonb_populate_recordset(null::${qi(t)}, $1::jsonb)`, [JSON.stringify(j)])
        copied += j.length
        if (j.length < batch) break
      }
      report.tables.push({ table: t, rows: copied, ms: Math.round(now() - ts) })
    }
    report.timings.copyMs = Math.round(now() - tc)
    if (opts.afterCopy) await opts.afterCopy(target) // test hook only: lets the dry run tamper to prove verification catches it

    // ── verify inside the transaction; commit only if everything matches ──
    const tv = now()
    const problems = []
    for (const r of report.tables) {
      const s = await tableChecksum(source, r.table, orgFilter(r.table), [orgId])
      const d = await tableChecksum(target, r.table)
      r.srcRows = s.n; r.tgtRows = d.n; r.checksum = s.ck === d.ck ? 'match' : 'MISMATCH'
      if (s.n !== d.n || s.ck !== d.ck) problems.push(`${r.table}: source ${s.n}/${s.ck} vs target ${d.n}/${d.ck}`)
    }
    const orphans = await fkOrphans(target, wanted, fks)
    report.orphans = orphans
    if (orphans.length) problems.push('FK orphans: ' + JSON.stringify(orphans))
    // not-selected tables must be empty in target
    for (const t of tgtTables.filter(x => !wanted.includes(x))) {
      const n = (await target.query(`select count(*)::int n from ${qi(t)}`)).rows[0].n
      if (n) problems.push(`non-selected table ${t} received ${n} rows`)
    }
    report.timings.verifyMs = Math.round(now() - tv)
    if (problems.length) { report.problems = problems; throw new Error('verification failed: ' + problems.join(' | ')) }
    await target.exec('commit')
    report.committed = true
  } catch (e) {
    try { await target.exec('rollback') } catch {}
    report.committed = false; report.error = String(e.message || e)
    await source.exec('rollback').catch(() => {})
    report.timings.totalMs = Math.round(now() - T0)
    const err = new Error(report.error); err.report = report; throw err
  }
  await source.exec('rollback') // end the read-only snapshot
  report.timings.totalMs = Math.round(now() - T0)
  report.totalRows = report.tables.reduce((a, r) => a + r.rows, 0)
  return report
}

/** Post-copy isolation proof. Every org-scoped table in target must contain only `orgId`; no row text may contain a forbidden marker. */
export async function leakReport(target, { orgId, forbiddenOrgIds = [], canaries = [] }) {
  const out = { orgScopedTablesChecked: 0, foreignOrgRows: [], canaryHits: [], orgRows: 0, orgMembersOk: true, authUsersOk: true }
  const tabs = (await target.query(`select c.relname t, exists(select 1 from pg_attribute a where a.attrelid=c.oid and a.attname='org_id' and not a.attisdropped) has_org from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r' order by 1`)).rows
  for (const { t, has_org } of tabs) {
    if (has_org) {
      out.orgScopedTablesChecked++
      const n = (await target.query(`select count(*)::int n from ${qi(t)} where org_id <> $1`, [orgId])).rows[0].n
      if (n) out.foreignOrgRows.push({ table: t, rows: n })
    }
    for (const c of canaries) {
      const n = (await target.query(`select count(*)::int n from ${qi(t)} x where x::text like $1`, ['%' + c + '%'])).rows[0].n
      if (n) out.canaryHits.push({ table: t, canary: c, rows: n })
    }
    for (const fid of forbiddenOrgIds) {
      const n = (await target.query(`select count(*)::int n from ${qi(t)} x where x::text like $1`, ['%' + fid + '%'])).rows[0].n
      if (n) out.canaryHits.push({ table: t, canary: fid, rows: n })
    }
  }
  out.orgRows = (await target.query(`select count(*)::int n from organizations`)).rows[0].n
  const foreignMembers = (await target.query(`select count(*)::int n from org_members where org_id <> $1`, [orgId])).rows[0].n
  out.orgMembersOk = foreignMembers === 0
  const extraUsers = (await target.query(`select count(*)::int n from auth.users u where not exists (select 1 from org_members m where m.user_id = u.id and m.org_id = $1)`, [orgId])).rows[0].n
  out.authUsersOk = extraUsers === 0
  out.extraAuthUsers = extraUsers
  out.clean = !out.foreignOrgRows.length && !out.canaryHits.length && out.orgRows === 1 && out.orgMembersOk && out.authUsersOk
  return out
}
