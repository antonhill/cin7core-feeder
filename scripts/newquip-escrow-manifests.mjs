#!/usr/bin/env node
// Generates the NewQuip escrow manifests from a filtered export tree (see newquip-export-dry-run.mjs):
//   env-catalogue.json / .md   every environment variable NAME the exported application reads (never values)
//   secrets-manifest.md        which of those are secrets, where they live, who rotates them (owner fields are TBD placeholders)
//   sbom.cdx.json              CycloneDX 1.5 software bill of materials from package-lock.json
//   licences.md                licence inventory and copyleft / unknown flags
// Names only. This script never reads .env files or any secret value.
// Usage: node scripts/newquip-escrow-manifests.mjs --tree <export tree> --out <dir>
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const argOf = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const TREE = argOf("--tree"), OUT = argOf("--out");
if (!TREE || !OUT) { console.error("usage: --tree <export tree> --out <dir>"); process.exit(2); }
mkdirSync(OUT, { recursive: true });

// ---- curated classification (kind: secret | config | public | platform). Unlisted names are reported UNCLASSIFIED.
const K = {
  DEPLOYMENT_PROFILE: ["config", "required", "Selects the deployment profile. Must be `newquip` for a dedicated NewQuip deployment; unknown values stop the app (fail closed)."],
  NEWQUIP_ORG_IDS: ["config", "required", "Comma-separated NewQuip organisation uuid(s). Unset/malformed => no organisation is NewQuip (fail closed)."],
  NEWQUIP_CIN7_INSTANCE_ID: ["config", "required", "uuid of the NewQuip Cin7 instance row the acceptance proofs may use."],
  NEWQUIP_OPERATIONAL_CUSTOMER_DENYLIST: ["config", "optional", "Comma-separated customer-name substrings that proof projects must never use."],
  SUPABASE_URL: ["config", "required", "Project URL of the NewQuip Supabase project."],
  NEXT_PUBLIC_SUPABASE_URL: ["public", "required", "Same URL, exposed to the browser; also drives the CSP."],
  NEXT_PUBLIC_SUPABASE_ANON_KEY: ["public", "required", "Supabase anon (publishable) key; public by design, RLS protects data."],
  SUPABASE_SERVICE_ROLE_KEY: ["secret", "required", "Bypasses RLS. Server-side only. Rotate in Supabase dashboard."],
  ENCRYPTION_KEY: ["secret", "required", "AES-GCM key (32 random bytes, base64) protecting stored Cin7 credentials. NEVER deposited; see credential re-encryption plan."],
  CRON_SECRET: ["secret", "required", "Bearer secret for scheduled/internal routes."],
  CIN7_CREDENTIAL_STORE: ["config", "required", "`uat` selects the UAT credential column; anything else uses production credentials."],
  NEWQUIP_CIN7_WRITES_ENABLED: ["config", "safety-flag", "Cin7 writes from Projects. OFF unless exactly `true` AND other gates pass (src/lib/projects/write-flag.ts)."],
  NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED: ["config", "safety-flag", "Toolbox Quote -> Cin7 write switch for the NewQuip org. OFF unless exactly `true` (src/newquip/toolbox-quote-write.ts)."],
  NEWQUIP_PRODUCTION_EMAIL_ENABLED: ["config", "safety-flag", "Production customer email. OFF unless exactly `true`."],
  NEWQUIP_CIN7_DIAGNOSTIC_ENABLED: ["config", "safety-flag", "Enables the read-only Cin7 diagnostic."],
  RESEND_API_KEY: ["secret", "optional", "Email provider key. A key alone never enables production email."],
  RESEND_FROM_EMAIL: ["config", "optional", "Sender address on a verified domain."],
  RATE_LIMIT_RPS: ["config", "optional", "Cin7 API limiter refill rate (clamped <= 0.9)."],
  CIN7_RATE_LIMIT_BURST: ["config", "optional", "Limiter burst (clamped <= 10)."],
  CIN7_SCHEDULED_PUSH_INSTANCE_IDS: ["config", "safety-flag", "Default-deny allowlist of instances the scheduled job may push to. Empty = none."],
  CIN7_MANUAL_PUSH_PROTECTED_INSTANCE_IDS: ["config", "safety-flag", "Instances no actor may push master data to."],
  NEWQUIP_PRESENTER_ACCESS_KEY: ["secret", "optional", "Access key for the presenter/demo view."],
  NEWQUIP_ROLE_SWITCH_EMAILS: ["config", "optional", "Allowlist of emails that may use the POC role switch."],
  NEWQUIP_UAT_TEST_CUSTOMER_EMAIL: ["config", "optional", "Test recipient used in UAT."],
  NEWQUIP_DEMO_QUOTE_ID: ["config", "optional", "Demo quote reference."],
  NEXT_PUBLIC_NEWQUIP_APPROVALS_DISABLED: ["public", "optional", "UI flag."],
  NEXT_PUBLIC_BUILD_SHA: ["platform", "build", "Set by next.config from the git SHA."],
  NEXT_PUBLIC_BUILD_REF: ["platform", "build", "Set by next.config from the git ref."],
  VERCEL_ENV: ["platform", "platform", "Provided by Vercel (production/preview/development)."],
  VERCEL_GIT_COMMIT_SHA: ["platform", "platform", "Provided by Vercel."],
  VERCEL_GIT_COMMIT_REF: ["platform", "platform", "Provided by Vercel."],
  NODE_ENV: ["platform", "platform", "Node runtime mode."], LANG: ["platform", "platform", "Locale."], LC_ALL: ["platform", "platform", "Locale."],
  LEMONSQUEEZY_STORE_ACTIVE: ["config", "not-needed", "Spark SaaS billing; unused by the dedicated profile (billing overlay)."],
  LEMONSQUEEZY_STORE_SLUG: ["config", "not-needed", "Spark SaaS billing."], LEMONSQUEEZY_BUY_LINK_ID: ["config", "not-needed", "Spark SaaS billing."], LEMONSQUEEZY_WEBHOOK_SECRET: ["secret", "not-needed", "Spark SaaS billing."], LEMONSQUEEZY_API_KEY: ["secret", "not-needed", "Spark SaaS billing."],
};
const walk = (d, acc = []) => { for (const n of readdirSync(d)) { if (n === "node_modules" || n === ".next") continue; const p = join(d, n); statSync(p).isDirectory() ? walk(p, acc) : acc.push(p); } return acc; };
const files = ["src", "portal", "next.config.ts", "vercel.json"].flatMap((r) => { try { return statSync(join(TREE, r)).isDirectory() ? walk(join(TREE, r)) : [join(TREE, r)]; } catch { return []; } }).filter((f) => /\.(ts|tsx|mjs|js|json)$/.test(f) && !/__tests__|\.test\./.test(f));
const used = new Map();
const note = (n, f) => { if (!used.has(n)) used.set(n, new Set()); used.get(n).add(f.slice(TREE.length + 1)); };
for (const f of files) {
  const s = readFileSync(f, "utf8");
  for (const m of s.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)) note(m[1], f);
  for (const m of s.matchAll(/process\.env\[\s*["']([A-Z][A-Z0-9_]+)["']/g)) note(m[1], f);
  for (const m of s.matchAll(/["'`]((?:NEWQUIP|CIN7|DEPLOYMENT|SUPABASE|RESEND|RATE_LIMIT)_[A-Z0-9_]{3,})["'`]/g)) if (K[m[1]]) note(m[1], f);
}
for (const n of Object.keys(K)) if (/^NEWQUIP_|^DEPLOYMENT_/.test(n) && !used.has(n)) note(n, "(documented; read indirectly)");
const rows = [...used.entries()].sort().map(([name, fs]) => { const c = K[name]; return { name, kind: c?.[0] ?? "UNCLASSIFIED", requirement: c?.[1] ?? "UNCLASSIFIED", purpose: c?.[2] ?? "", files: [...fs].sort() }; });
writeFileSync(join(OUT, "env-catalogue.json"), JSON.stringify(rows, null, 2) + "\n");
const unclassified = rows.filter((r) => r.kind === "UNCLASSIFIED").map((r) => r.name);
const tbl = (rs) => rs.map((r) => `| \`${r.name}\` | ${r.kind} | ${r.requirement} | ${r.purpose.replace(/\|/g, "/")} | ${r.files.length} |`).join("\n");
writeFileSync(join(OUT, "env-catalogue.md"), `# NewQuip environment variable catalogue (names only)\n\nGenerated from the filtered export. No values are recorded here or anywhere in the deposit.\n\n| Name | Kind | Requirement | Purpose | Files |\n|---|---|---|---|---|\n${tbl(rows)}\n\n${unclassified.length ? "UNCLASSIFIED (needs a human decision): " + unclassified.join(", ") : "All names classified."}\n`);
const secrets = rows.filter((r) => r.kind === "secret" && r.requirement !== "not-needed");
writeFileSync(join(OUT, "secrets-manifest.md"), `# NewQuip secrets manifest (names only)\n\nSecret VALUES are never placed in the escrow deposit, repository, reports or tickets. This lists what a recovering operator must be able to supply.\n\n| Secret | Requirement | Purpose | Held in (to confirm) | Generated/rotated by | Rotation procedure |\n|---|---|---|---|---|---|\n${secrets.map((r) => `| \`${r.name}\` | ${r.requirement} | ${r.purpose.replace(/\|/g, "/")} | TBD: NewQuip secret store | TBD (named owner) | ${r.name === "ENCRYPTION_KEY" ? "Re-encrypt stored Cin7 credentials under a NewQuip-owned key (plan: docs/newquip/architecture/db-rehearsal.md)" : "Regenerate at provider, update deployment env, redeploy"} |`).join("\n")}\n\nExternal accounts needed (no credentials recorded): Supabase project (dedicated NewQuip), Vercel project, Cin7 Core API account (NewQuip's own), email provider, GitHub repository.\n`);

// ---- SBOM + licences from package-lock.json
const lock = JSON.parse(readFileSync(join(TREE, "package-lock.json"), "utf8"));
const comps = Object.entries(lock.packages ?? {}).filter(([k]) => k.startsWith("node_modules/")).map(([k, v]) => ({ name: k.replace(/^.*node_modules\//, ""), version: v.version, license: v.license ?? null, dev: !!v.dev, optional: !!v.optional, integrity: v.integrity ?? null, resolved: v.resolved ?? null }));
const purl = (c) => `pkg:npm/${c.name.replace("@", "%40")}@${c.version}`;
const sbom = { bomFormat: "CycloneDX", specVersion: "1.5", version: 1, metadata: { component: { type: "application", name: lock.name ?? "newquip", version: lock.version ?? "0" } },
  components: comps.map((c) => ({ type: "library", name: c.name, version: c.version, purl: purl(c), scope: c.dev ? "excluded" : "required", licenses: c.license ? [{ expression: String(c.license) }] : [], hashes: c.integrity ? [{ alg: "SHA-512", content: Buffer.from(c.integrity.replace(/^sha512-/, ""), "base64").toString("hex") }] : [] })) };
writeFileSync(join(OUT, "sbom.cdx.json"), JSON.stringify(sbom, null, 2) + "\n");
const byLic = {}; for (const c of comps) (byLic[c.license ?? "UNKNOWN"] ??= []).push(c);
const COPYLEFT = /GPL|AGPL|LGPL|MPL|EPL|CDDL|SSPL|BUSL|CC-BY-SA/i;
const flagged = comps.filter((c) => !c.license || COPYLEFT.test(String(c.license)));
writeFileSync(join(OUT, "licences.md"), `# Third-party licence inventory\n\nSource: package-lock.json (${comps.length} installed packages; ${comps.filter((c) => !c.dev).length} runtime, ${comps.filter((c) => c.dev).length} dev-only).\n\n| Licence | Packages |\n|---|---|\n${Object.entries(byLic).sort((a, b) => b[1].length - a[1].length).map(([l, a]) => `| ${l} | ${a.length} |`).join("\n")}\n\n## Flagged for human licence review (copyleft or no declared licence)\n${flagged.length ? flagged.map((c) => `- ${c.name}@${c.version} — ${c.license ?? "UNKNOWN"}${c.dev ? " (dev only)" : ""}${c.optional ? " (optional)" : ""}`).join("\n") : "None."}\n\n## Spark-owned components in the deposit\nThe Toolbox platform code (src/lib/projects, approvals, claims, presenter, shared platform layer) is Spark-licensed to NewQuip under the licence terms still to be agreed (discussion draft only); it is listed per file in docs/newquip/architecture/generated/newquip-closure.json.\n`);
console.log(JSON.stringify({ envNames: rows.length, unclassified, secrets: secrets.length, packages: comps.length, flagged: flagged.length }));
