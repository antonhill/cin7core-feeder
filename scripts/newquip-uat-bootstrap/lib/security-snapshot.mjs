// What the client roles can actually do, as sorted lines. Run on the local replay to produce expected-security.json and on the
// target to compare: any difference (wider OR narrower) fails verification.
const ROLES = "(values ('anon'),('authenticated')) r(role)";
export const SECURITY_QUERIES = {
  policies: `select concat_ws(' | ', schemaname||'.'||tablename, policyname, permissive, array_to_string(roles, ','), cmd, coalesce(qual,'-'), coalesce(with_check,'-')) as l
    from pg_policies where schemaname in ('public','storage')`,
  rls: `select n.nspname||'.'||c.relname||' | '||c.relrowsecurity::text as l from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where (n.nspname='public' and c.relkind in ('r','p')) or (n.nspname='storage' and c.relname in ('objects','buckets'))`,
  tableGrants: `select c.relname||' | '||r.role||' | '||p.priv as l from pg_class c join pg_namespace n on n.oid=c.relnamespace, ${ROLES},
    (values ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(priv)
    where n.nspname='public' and c.relkind in ('r','p','v','m') and has_table_privilege(r.role, c.oid, p.priv)`,
  columnGrants: `select c.relname||'.'||a.attname||' | '||r.role||' | '||p.priv as l from pg_class c join pg_namespace n on n.oid=c.relnamespace
    join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped, ${ROLES}, (values ('SELECT'),('INSERT'),('UPDATE')) p(priv)
    where n.nspname='public' and c.relkind in ('r','p','v','m') and not has_table_privilege(r.role, c.oid, p.priv) and has_column_privilege(r.role, c.oid, a.attnum, p.priv)`,
  sequenceGrants: `select c.relname||' | '||r.role as l from pg_class c join pg_namespace n on n.oid=c.relnamespace, ${ROLES}
    where n.nspname='public' and c.relkind='S' and has_sequence_privilege(r.role, c.oid, 'USAGE,SELECT,UPDATE')`,
  functions: `select concat_ws(' | ', p.oid::regprocedure::text, pg_get_userbyid(p.proowner), p.prosecdef::text, coalesce(array_to_string(p.proconfig, ','),'-'),
    'anon='||has_function_privilege('anon', p.oid, 'execute')::text, 'authenticated='||has_function_privilege('authenticated', p.oid, 'execute')::text) as l
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'`,
  schemaCreate: `select r.role||' can create in public' as l from ${ROLES} where has_schema_privilege(r.role, 'public', 'CREATE')`,
};

export async function securitySnapshot(client) {
  const out = {};
  for (const [kind, sql] of Object.entries(SECURITY_QUERIES)) out[kind] = (await client.query(sql)).rows.map((r) => r.l).sort();
  return out;
}
