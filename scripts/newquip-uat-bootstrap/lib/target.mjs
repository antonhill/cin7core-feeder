// The ONLY place a hosted connection is configured. Connection details come from PG* environment variables; nothing is read from files
// in the repository, nothing is logged, and anything that is not unambiguously the NewQuip UAT test project is refused.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const REF = "bsjxshhpsvdecwtevrer";
export const PRODUCTION_REF = "pnzwjqjovxxdikxtfngq";

/** Returns a pg Client config, or throws. Error messages never include the password. */
export function connectionConfig(env = process.env) {
  const { PGHOST: host, PGUSER: user, PGPASSWORD: password, PGSSLROOTCERT: ca } = env;
  const port = env.PGPORT || "5432";
  // `pg` and the server also read other PG* variables (PGOPTIONS can switch off triggers): refuse anything not listed here.
  const allowed = ["PGHOST", "PGUSER", "PGPASSWORD", "PGSSLROOTCERT", "PGPORT", "PGDATABASE"];
  const unexpected = Object.keys(env).filter((k) => k.startsWith("PG") && !allowed.includes(k));
  if (unexpected.length) throw new Error(`refused: unset ${unexpected.join(", ")}`);
  for (const [k, v] of Object.entries(env)) {
    if ((k.startsWith("PG") || k === "DATABASE_URL") && String(v).includes(PRODUCTION_REF)) throw new Error(`refused: ${k} names the PRODUCTION project`);
  }
  if (!host || !user || !password || !ca) throw new Error("set PGHOST, PGUSER, PGPASSWORD and PGSSLROOTCERT (the Supabase CA certificate file)");
  const direct = host === `db.${REF}.supabase.co` && user === "postgres";
  const sessionPooler = /^aws-\d+-eu-west-1\.pooler\.supabase\.com$/.test(host) && user === `postgres.${REF}`;
  if (!direct && !sessionPooler) throw new Error(`refused: PGHOST/PGUSER is not the test project ${REF}`);
  if (port !== "5432") throw new Error("refused: port must be 5432 (direct or session pooler), never the transaction pooler");
  if ((env.PGDATABASE || "postgres") !== "postgres") throw new Error("refused: PGDATABASE must be postgres");
  return { host, user, password, port: 5432, database: "postgres", ssl: { ca: readFileSync(ca, "utf8"), rejectUnauthorized: true }, application_name: "newquip-uat-bootstrap" };
}

/** `pg` is deliberately not a repository dependency. NEWQUIP_PG_DIR is a folder outside the repo where `npm i pg@8.23.1` was run. */
export async function loadPg() {
  const dir = process.env.NEWQUIP_PG_DIR;
  if (!dir) throw new Error("set NEWQUIP_PG_DIR (a folder outside the repository containing node_modules/pg)");
  const mod = await import(pathToFileURL(resolve(dir, "node_modules/pg/lib/index.js")).href);
  return mod.default ?? mod;
}
