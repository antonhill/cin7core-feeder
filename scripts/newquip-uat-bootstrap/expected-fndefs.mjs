#!/usr/bin/env node
// Replays the manifest on PGlite and writes expected-fndefs.json: { "<regprocedure>": md5(pg_get_functiondef) } for every public function.
// Usage: PGLITE_DIR=/scratch/pg REHEARSAL_EXTRA_REF=none node scripts/newquip-uat-bootstrap/expected-fndefs.mjs   (never touches a hosted DB)
import { writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { newDb, bootstrap } from "../newquip-db-rehearsal/lib/pglite.mjs";
const HERE = dirname(fileURLToPath(import.meta.url));
const db = await newDb();
await bootstrap(db, { order: "bytewise", exclude: ["0095"], log: () => {} });
const r = await db.query(`select p.oid::regprocedure::text as sig, md5(pg_get_functiondef(p.oid)) as h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind in ('f','p') order by 1`);
const out = Object.fromEntries(r.rows.map((x) => [x.sig, x.h]));
writeFileSync(resolve(HERE, "expected-fndefs.json"), JSON.stringify(out, null, 1) + "\n");
console.log(Object.keys(out).length + " functions hashed");
