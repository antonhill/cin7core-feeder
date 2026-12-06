// Builds SYNTHETIC data (no real customer data) for two orgs in a bootstrapped PGlite DB, with realistic volumes for org A.
// Org B carries the canary marker ORGB-CANARY in text fields so a leak into the target is detectable by a text scan.
// Seeds under session_replication_role=replica (skips the repo's immutability/guard triggers and FK checks) but CHECK constraints still apply.
import { listPublicTables } from './copy-org.mjs'
import { fkOrder } from './copy-org.mjs'

export const IDS = {
  orgA: '11111111-1111-4111-8111-111111111111',
  orgB: '22222222-2222-4222-8222-222222222222',
  userA: i => `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`,
  userB: i => `bbbbbbbb-0000-4000-8000-${String(i).padStart(12, '0')}`,
}
export const CANARY = 'ORGB-CANARY'
const uuid = (p, i) => `${p}-0000-4000-8000-${String(i).padStart(12, '0')}`
const hex64 = i => (String(i).padStart(4, '0') + 'ab').repeat(11).slice(0, 64)
const qi = n => '"' + n.replace(/"/g, '""') + '"'

export const DEFAULT_VOLUMES = { quotes: 20, customers: 52, approvals: 88, approvalEvents: 170, claims: 17, projects: 20, activity: 60 }

export async function seedSynthetic(db, { volumes = DEFAULT_VOLUMES } = {}) {
  const v = { ...DEFAULT_VOLUMES, ...volumes }
  const stats = { hand: {}, generic: {}, genericSkipped: {} }
  const x = async (sql, params) => db.query(sql, params)
  await db.exec('begin; set local session_replication_role = replica;')
  try {
    // users: A has 5 members, B has 3, user A#3 is ALSO a member of B (shared account) -> must be copied; B-only users must not be.
    const usersA = [1, 2, 3, 4, 5].map(IDS.userA), usersB = [1, 2, 3].map(IDS.userB)
    for (const [i, u] of usersA.entries()) await x(`insert into auth.users (id,email,encrypted_password) values ($1,$2,$3)`, [u, `a${i + 1}@neworgA.test`, 'x-hash-' + i])
    for (const [i, u] of usersB.entries()) await x(`insert into auth.users (id,email,encrypted_password) values ($1,$2,$3)`, [u, `b${i + 1}@${CANARY.toLowerCase()}.test`, 'x-hash-b' + i])
    await x(`insert into organizations (id,name) values ($1,'Synthetic NewQuip-like Org'),($2,$3)`, [IDS.orgA, IDS.orgB, 'Synthetic Other Org ' + CANARY])
    const roles = ['owner', 'admin', 'member', 'member', 'member']
    for (const [i, u] of usersA.entries()) await x(`insert into org_members (org_id,user_id,role) values ($1,$2,$3)`, [IDS.orgA, u, roles[i]])
    for (const [i, u] of usersB.entries()) await x(`insert into org_members (org_id,user_id,role) values ($1,$2,$3)`, [IDS.orgB, u, roles[i]])
    await x(`insert into org_members (org_id,user_id,role) values ($1,$2,'member')`, [IDS.orgB, usersA[2]])
    const instA = uuid('cccccccc', 1), instB = uuid('dddddddd', 1)
    // credential columns: opaque ciphertext-shaped strings (never decrypted by the copier). Not real keys.
    await x(`insert into cin7_instances (id,org_id,name,account_id,application_key_encrypted,application_key_encrypted_uat) values ($1,$2,'Synthetic Cin7','acct-A',$3,$4),($5,$6,$7,'acct-B',$8,null)`,
      [instA, IDS.orgA, 'v1:SYNTHETIC-CIPHERTEXT-AAAAAAAAAAAAAAAAAAAAAAAAAAAA==', 'v1:SYNTHETIC-UAT-CIPHERTEXT-BBBBBBBBBBBBBBBB==', instB, IDS.orgB, 'Cin7 ' + CANARY, 'v1:' + CANARY + '-CIPHERTEXT'])
    const roleNames = ['REP', 'ESTIMATOR', 'MANAGER', 'PROJECT_MANAGER', 'PROCUREMENT', 'ADMINISTRATOR']
    for (let i = 0; i < 8; i++) await x(`insert into org_functional_roles (org_id,user_id,user_email,role,assigned_by_email) values ($1,$2,$3,$4,'a1@neworgA.test')`, [IDS.orgA, usersA[i % 5], `a${(i % 5) + 1}@neworgA.test`, roleNames[i % 6]])
    for (let i = 0; i < 3; i++) await x(`insert into org_functional_roles (org_id,user_id,user_email,role,assigned_by_email) values ($1,$2,$3,$4,$5)`, [IDS.orgB, usersB[i], `b${i + 1}@${CANARY}.test`, roleNames[i], `b1@${CANARY}.test`])
    stats.hand.org_functional_roles = 11
    // customers (Cin7 cache): 52 for A, 40 for B
    for (let i = 0; i < v.customers; i++) await x(`insert into customers (org_id,name) values ($1,$2)`, [IDS.orgA, `Synthetic Customer A${i}`])
    for (let i = 0; i < 40; i++) await x(`insert into customers (org_id,name) values ($1,$2)`, [IDS.orgB, `${CANARY} Customer ${i}`])
    // projects
    const proj = (o, i) => uuid(o === 'A' ? 'eeeeeeea' : 'eeeeeeeb', i)
    const nProj = { A: v.projects, B: 10 }
    for (const o of ['A', 'B']) for (let i = 1; i <= nProj[o]; i++) {
      const org = o === 'A' ? IDS.orgA : IDS.orgB
      await x(`insert into projects (id,org_id,project_reference,name,customer_name,original_contract_cents,instance_id) values ($1,$2,$3,$4,$5,$6,$7)`,
        [proj(o, i), org, `${o}-PRJ-${i}`, o === 'A' ? `Project ${i}` : `${CANARY} Project ${i}`, o === 'A' ? `Synthetic Customer A${i}` : `${CANARY} Customer ${i}`, 100000 * i, o === 'A' ? instA : instB])
      for (let s = 1; s <= 3; s++) await x(`insert into project_stages (id,org_id,project_id,sort_order,name,value_cents) values ($1,$2,$3,$4,$5,$6)`, [uuid(o === 'A' ? 'fffffffa' : 'fffffffb', i * 10 + s), org, proj(o, i), s, `Stage ${s}`, 10000 * s])
    }
    // claims (A: v.claims, B: 6). status DRAFT keeps CHECK constraints trivial.
    for (const o of ['A', 'B']) for (let i = 1; i <= (o === 'A' ? v.claims : 6); i++) {
      const org = o === 'A' ? IDS.orgA : IDS.orgB
      await x(`insert into project_claims (id,org_id,project_id,claim_seq,claim_number,claim_date,tax_rate_bps,subtotal_cents,tax_cents,total_cents,snapshot_hash,baseline_hash,idempotency_key,author_email)
        values ($1,$2,$3,1,$4,current_date,1000,1000,100,1100,$5,$5,$6,$7)`, [uuid(o === 'A' ? '99999999' : '9999999b', i), org, proj(o, i), `${o}-CLM-${i}`, hex64(i), `idem-${o}-${i}`, o === 'A' ? 'a1@neworgA.test' : `b1@${CANARY}.test`])
    }
    // newquip_quotes
    for (const o of ['A', 'B']) for (let i = 1; i <= (o === 'A' ? v.quotes : 8); i++) {
      const org = o === 'A' ? IDS.orgA : IDS.orgB
      await x(`insert into newquip_quotes (id,org_id,quote_ref) values ($1,$2,$3)`, [uuid(o === 'A' ? '88888888' : '8888888b', i), org, o === 'A' ? `NQ-Q-${String(i).padStart(4, '0')}` : `${CANARY}-${i}`])
    }
    // approvals: A = v.approvals requests / v.approvalEvents events, B = 30 / 50
    for (const o of ['A', 'B']) {
      const nReq = o === 'A' ? v.approvals : 30, nEv = o === 'A' ? v.approvalEvents : 50, org = o === 'A' ? IDS.orgA : IDS.orgB
      const em = o === 'A' ? 'a1@neworgA.test' : `b1@${CANARY}.test`
      const ids = [], nDocs = o === 'A' ? v.quotes : 8
      for (let i = 1; i <= nReq; i++) {
        // doc d gets revisions 1..n; only the LAST revision of a document may be PENDING (approval_requests_one_pending_idx)
        const d = ((i - 1) % nDocs) + 1, rev = Math.floor((i - 1) / nDocs) + 1, isLast = i > nReq - nDocs
        const id = uuid(o === 'A' ? '77777777' : '7777777b', i), docId = uuid(o === 'A' ? '88888888' : '8888888b', d)
        ids.push([id, docId, rev, d])
        const approved = !isLast || i % 2 === 0
        await x(`insert into approval_requests (id,org_id,doc_type,doc_id,doc_ref,revision,digest,amount_cents,prepared_by_email,status,closed_at,decided_by_email,decided_at)
          values ($1,$2,'QUOTE',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [id, org, docId, `${o}-DOC-${d}`, rev, hex64(i), 1000 * i, em, approved ? 'APPROVED' : 'PENDING', approved ? new Date().toISOString() : null, approved ? em : null, approved ? new Date().toISOString() : null])
      }
      for (let k = 0; k < nEv; k++) {
        const [rid, docId, rev, d] = ids[k % ids.length]
        await x(`insert into approval_events (id,org_id,request_id,doc_type,doc_id,doc_ref,revision,action,actor_email,digest) values ($1,$2,$3,'QUOTE',$4,$5,$6,$7,$8,$9)`,
          [uuid(o === 'A' ? '66666666' : '6666666b', k + 1), org, rid, docId, `${o}-DOC-${d}`, rev, ['SUBMITTED', 'VIEWED', 'APPROVED'][k % 3], em, hex64(rev)])
      }
    }
    stats.hand = { auth_users: 8, organizations: 2, org_members: 9, cin7_instances: 2, org_functional_roles: 11, customers: v.customers + 40, projects: v.projects + 10, project_stages: 3 * (v.projects + 10), project_claims: v.claims + 6, newquip_quotes: v.quotes + 8, approval_requests: v.approvals + 30, approval_events: v.approvalEvents + 50 }
    await db.exec('commit')
  } catch (e) { await db.exec('rollback').catch(() => {}); throw e }

  // ── generic filler for every other org-scoped table (one row per org where a trivially valid row can be built) ──
  const q = async (sql, p) => (await db.query(sql, p)).rows
  const tabs = (await q(`select c.relname t from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r' and exists (select 1 from pg_attribute a where a.attrelid=c.oid and a.attname='org_id' and not a.attisdropped)`)).map(r => r.t)
  const fks = (await q(`select c.conrelid::regclass::text child, c.confrelid::regclass::text parent,
      (select array_agg(a.attname order by k.ord) from unnest(c.conkey) with ordinality k(attnum, ord) join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum) ccols,
      (select array_agg(a.attname order by k.ord) from unnest(c.confkey) with ordinality k(attnum, ord) join pg_attribute a on a.attrelid=c.confrelid and a.attnum=k.attnum) pcols
      from pg_constraint c where c.contype='f' and c.connamespace='public'::regnamespace`))
  const { order } = fkOrder(tabs, fks)
  const done = new Set(Object.keys(stats.hand))
  for (const t of order) {
    if (done.has(t)) continue
    const cols = await q(`select a.attname n, format_type(a.atttypid,a.atttypmod) ty, a.attnotnull nn, pg_get_expr(d.adbin,d.adrelid) def, ty.typtype, a.atttypid
      from pg_attribute a join pg_type ty on ty.oid=a.atttypid left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum where a.attrelid=$1::regclass and a.attnum>0 and not a.attisdropped`, ['public.' + qi(t)])
    const checks = (await q(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid=$1::regclass and contype='c'`, ['public.' + qi(t)])).map(r => r.d)
    let seededAny = false, lastErr = null
    for (const [org, tag] of [[IDS.orgA, 'ORGA'], [IDS.orgB, CANARY]]) {
      const vals = {}
      let ok = true
      for (const c of cols) {
        if (c.n === 'org_id') { vals[c.n] = `'${org}'`; continue }
        const fk = fks.find(f => f.child.replace(/^public\./, '') === t && f.ccols.includes(c.n))
        if (fk) {
          const p = fk.parent.replace(/^public\./, ''), pc = fk.pcols[fk.ccols.indexOf(c.n)]
          const hasOrg = tabs.includes(p)
          const r = await q(`select ${qi(pc)} v from ${/^auth\./.test(p) ? p : qi(p)} ${hasOrg ? `where org_id='${org}'` : ''} limit 1`)
          if (r.length) { vals[c.n] = `'${String(r[0].v).replace(/'/g, "''")}'`; continue }
          if (c.nn && !c.def) { ok = false; break }
          continue
        }
        if (!c.nn || c.def) continue
        const ck = checks.find(d => d.includes(`(${c.n} = ANY`) || d.includes(`${c.n} = ANY`))
        const m = ck && ck.match(/ANY \(ARRAY\['([^']+)'/)
        if (m) { vals[c.n] = `'${m[1]}'`; continue }
        if (/hash|digest/.test(c.n)) { vals[c.n] = `'${hex64(7)}'`; continue }
        const ty = c.ty
        if (c.typtype === 'e') { const l = await q(`select enumlabel from pg_enum where enumtypid=${c.atttypid} order by enumsortorder limit 1`); vals[c.n] = `'${l[0].enumlabel}'`; continue }
        if (/\[\]$/.test(ty)) vals[c.n] = `'{}'`
        else if (ty === 'uuid') vals[c.n] = `gen_random_uuid()`
        else if (/^(text|character|citext)/.test(ty)) vals[c.n] = /email/.test(c.n) ? `'u@${tag.toLowerCase()}.test'` : `'syn-${t}-${c.n}-${tag}'`
        else if (/^(integer|bigint|smallint|numeric|real|double)/.test(ty)) vals[c.n] = '1'
        else if (ty === 'boolean') vals[c.n] = 'false'
        else if (ty === 'date') vals[c.n] = 'current_date'
        else if (/^timestamp/.test(ty)) vals[c.n] = 'now()'
        else if (/^jsonb?$/.test(ty)) vals[c.n] = `'{}'`
        else if (ty === 'interval') vals[c.n] = `'1 day'`
        else { ok = false; break }
      }
      if (!ok) { lastErr = 'unresolvable column/parent'; continue }
      await db.exec(`begin; set local session_replication_role = replica; savepoint s1;`)
      try {
        const names = Object.keys(vals)
        await db.exec(`insert into ${qi(t)} (${names.map(qi).join(',')}) values (${names.map(n => vals[n]).join(',')}); release savepoint s1; commit;`)
        seededAny = true
      } catch (e) { lastErr = String(e.message).slice(0, 120); await db.exec('rollback').catch(() => {}) }
    }
    if (seededAny) stats.generic[t] = 1; else stats.genericSkipped[t] = lastErr
  }
  return stats
}
