#!/usr/bin/env node
// Writes expected-security.json from a LOCAL PGlite replay of the manifest on the Supabase shim. No hosted access. PGLITE_DIR required.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, loadSource } from "./apply-remaining.mjs";
import { securitySnapshot } from "./lib/security-snapshot.mjs";
import { newDb } from "../newquip-db-rehearsal/lib/pglite.mjs";

const db = await newDb();
await db.exec(readFileSync(join(REPO, "scripts/newquip-db-rehearsal/shim/supabase-compat.sql"), "utf8"));
for (const m of loadSource()) await db.exec(m.sql);
await db.exec("reset all");
const snapshot = await securitySnapshot(db);
writeFileSync(join(REPO, "scripts/newquip-uat-bootstrap/expected-security.json"), JSON.stringify(snapshot, null, 1) + "\n");
console.log(Object.fromEntries(Object.entries(snapshot).map(([k, v]) => [k, v.length])));
