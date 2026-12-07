#!/usr/bin/env node
// Completes the NewQuip UAT test-project bootstrap (bsjxshhpsvdecwtevrer ONLY) by sending the manifest's SQL files byte-for-byte.
//   node apply-remaining.mjs --sha <approved commit>           dry run: read-only checks, prints what would be applied
//   node apply-remaining.mjs --sha <approved commit> --execute --confirm bsjxshhpsvdecwtevrer
// Each migration is one transaction holding both its SQL and its ledger row, so a migration is recorded if and only if it committed.
// Stops at the first problem. Never deletes, repairs or marks anything. Safe to re-run: it starts at the first unapplied migration.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { REF, connectionConfig, loadPg } from "./lib/target.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, "..", "..");
export const MANIFEST_DIGEST = "a6473c9df244e274d5532034ed081a9b1fcdd374409a1f24796c730269270e0f";
/** State already on the target before this script existed (applied by apply_migration on 2026-12-07). */
export const APPLIED_BEFORE = 65;
export const FIRST_VERSION = "20261207080656";
export const LOCK_KEY = "newquip-uat-bootstrap";
const hash = (alg, data) => createHash(alg).update(data).digest("hex");

/** Reads every manifest file and verifies it against its checksum. The text sent to the database is exactly the file's bytes. */
export function loadSource(repo = REPO) {
  const manifest = JSON.parse(readFileSync(join(repo, "scripts/newquip-uat-bootstrap/manifest.json"), "utf8"));
  if (manifest.digestSha256 !== MANIFEST_DIGEST) throw new Error("manifest digest differs from the approved manifest");
  // The stored digest field proves nothing on its own: recompute it from the entries being applied.
  const digest = hash("sha256", manifest.migrations.map((e) => `${e.version}\t${e.name}\t${e.sha256}\n`).join(""));
  if (digest !== MANIFEST_DIGEST) throw new Error("manifest entries differ from the approved manifest");
  return manifest.migrations.map((m) => {
    const bytes = readFileSync(join(repo, "supabase/migrations", m.file));
    if (hash("sha256", bytes) !== m.sha256) throw new Error(`checksum mismatch: ${m.file}`);
    const sql = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!Buffer.from(sql, "utf8").equals(bytes)) throw new Error(`not a byte-exact UTF-8 round trip: ${m.file}`);
    return { file: m.file, name: m.name, sql, md5: hash("md5", bytes) };
  });
}

/** The ledger must be an exact prefix of the manifest: same names, same order, and stored SQL identical to the source file. */
export async function checkLedger(client, source, { appliedBefore, firstVersion }) {
  const { rows } = await client.query(
    "select version, name, created_by, cardinality(statements) as n, md5(array_to_string(statements, '')) as md5 from supabase_migrations.schema_migrations order by version",
  );
  if (rows.length < appliedBefore) throw new Error(`ledger has ${rows.length} rows, expected at least ${appliedBefore}`);
  if (rows.length > source.length) throw new Error(`ledger has ${rows.length} rows, more than the manifest's ${source.length}`);
  if (firstVersion && rows[0].version !== firstVersion) throw new Error(`first ledger version ${rows[0].version} is not this project's ${firstVersion}: wrong database`);
  rows.forEach((r, i) => {
    const want = source[i];
    if (r.name !== want.name) throw new Error(`ledger position ${i + 1} is '${r.name}', manifest says '${want.name}'`);
    if (Number(r.n) !== 1 || r.md5 !== want.md5) throw new Error(`ledger position ${i + 1} (${r.name}): stored SQL differs from ${want.file}`);
  });
  return rows;
}

export async function checkEnvironment(client) {
  const users = (await client.query("select count(*)::int as n from auth.users")).rows[0].n;
  if (users !== 0) throw new Error(`auth.users has ${users} rows: this is not the empty bootstrap target`);
  const busy = (await client.query(
    "select pid, application_name, state from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and usename = current_user and state <> 'idle'",
  )).rows;
  if (busy.length) throw new Error(`another session is active on the database: ${JSON.stringify(busy)}`);
}

/** The working tree must be clean and HEAD exactly the approved commit: scripts, tests and rollback files are not in the manifest. */
export function checkApprovedCheckout(args) {
  const i = args.indexOf("--sha");
  const sha = i > -1 ? args[i + 1] : "";
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("--sha <approved 40-character commit> is required");
  try { execFileSync(process.execPath, [join(HERE, "check-checkout.mjs"), sha], { stdio: "pipe" }); }
  catch (error) { throw new Error(`checkout is not the approved commit:\n${error.stdout}`); }
  return args.filter((_, n) => n !== i && n !== i + 1);
}

async function applyOne(client, migration, position) {
  await client.query("begin");
  try {
    await client.query("set local lock_timeout = '15s'");
    await client.query("set local statement_timeout = '10min'");
    // Blocks any other ledger writer until this transaction ends, then re-checks that nobody got there first.
    await client.query("lock table supabase_migrations.schema_migrations in exclusive mode");
    const head = (await client.query("select count(*)::int as n, max(version) as v from supabase_migrations.schema_migrations")).rows[0];
    if (head.n !== position) throw new Error(`ledger changed underneath this run: ${head.n} rows, expected ${position}`);
    const owner = (await client.query("select created_by from supabase_migrations.schema_migrations order by version desc limit 1")).rows[0].created_by;
    const xact = (await client.query("select pg_current_xact_id()::text as x")).rows[0].x;
    await client.query(migration.sql); // no parameters: simple protocol, the whole file as written
    const after = (await client.query("select pg_current_xact_id()::text as x")).rows[0].x;
    if (after !== xact) throw new Error("the migration ended its own transaction: outcome must be inspected by hand");
    // Same row shape apply_migration writes: UTC timestamp version (kept strictly increasing), one statement, same created_by.
    const stored = (await client.query(
      `insert into supabase_migrations.schema_migrations (version, name, statements, created_by)
       values (greatest(to_char(clock_timestamp() at time zone 'utc', 'YYYYMMDDHH24MISS')::bigint, $1::bigint + 1)::text, $2, array[$3]::text[], $4)
       returning md5(array_to_string(statements, '')) as md5`,
      [head.v, migration.name, migration.sql, owner],
    )).rows[0].md5;
    if (stored !== migration.md5) throw new Error("stored SQL would not match the source file");
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  }
  await client.query("reset all");
}

export async function run({ client, source, execute, appliedBefore = APPLIED_BEFORE, firstVersion = FIRST_VERSION, log = console.log }) {
  const lock = (await client.query("select pg_try_advisory_lock(hashtext($1)) as ok", [LOCK_KEY])).rows[0].ok;
  if (!lock) throw new Error("another bootstrap executor holds the lock");
  try {
    await checkEnvironment(client);
    const applied = (await checkLedger(client, source, { appliedBefore, firstVersion })).length;
    log(`ledger OK: ${applied}/${source.length} applied and identical to source`);
    const todo = source.slice(applied);
    if (!execute) {
      log(todo.length ? `dry run: would apply ${todo.length}, from ${todo[0].file} to ${todo.at(-1).file}` : "dry run: nothing to apply");
      return { applied, remaining: todo.length };
    }
    for (const [i, migration] of todo.entries()) {
      const position = applied + i;
      try {
        await applyOne(client, migration, position);
      } catch (error) {
        const e = new Error(`STOPPED at ${position + 1}/${source.length} ${migration.file}: ${error.code ?? ""} ${error.message}`.trim());
        e.cause = error;
        throw e;
      }
      log(`applied ${position + 1}/${source.length} ${migration.file}`);
    }
    await checkLedger(client, source, { appliedBefore: source.length, firstVersion });
    log(`complete: ${source.length}/${source.length}, ledger identical to source`);
    return { applied: source.length, remaining: 0 };
  } finally {
    await client.query("select pg_advisory_unlock(hashtext($1))", [LOCK_KEY]).catch(() => {});
  }
}

async function main() {
  const args = checkApprovedCheckout(process.argv.slice(2));
  const execute = args.includes("--execute");
  const known = execute ? ["--execute", "--confirm", REF] : [];
  if (args.join(" ") !== known.join(" ")) throw new Error(`usage: apply-remaining.mjs --sha <approved> [--execute --confirm ${REF}]`);
  const source = loadSource();
  const config = connectionConfig();
  const { Client } = await loadPg();
  const client = new Client(config);
  await client.connect();
  try {
    console.log(`target: ${REF} (${execute ? "EXECUTE" : "dry run"})`);
    await run({ client, source, execute });
  } finally {
    await client.end().catch(() => {});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exit(1); });
}
