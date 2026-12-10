#!/usr/bin/env node
// Procedure check before ANY execution: the worktree is clean, HEAD equals the SHA the independent reviewer approved, and the manifest verifies.
// Usage: node check-checkout.mjs <approved-full-sha>      (exit 1 on any failure; read-only)
import { spawnSync } from "node:child_process";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const want = process.argv[2];
if (!want || !/^[0-9a-f]{40}$/.test(want)) { console.error("usage: check-checkout.mjs <40-char approved sha>"); process.exit(2); }
const git = (...a) => spawnSync("git", a, { cwd: ROOT, encoding: "utf8" }).stdout.trim();
const problems = [];
const head = git("rev-parse", "HEAD");
if (head !== want) problems.push(`HEAD ${head} != approved ${want}`);
const dirty = git("status", "--porcelain");
if (dirty) problems.push("worktree not clean: " + dirty.split("\n").slice(0, 5).join(" | "));
const v = spawnSync("node", [join(ROOT, "scripts/newquip-uat-bootstrap/verify-manifest.mjs")], { cwd: ROOT, encoding: "utf8" });
if (v.status !== 0) problems.push("verify-manifest failed");
console.log(JSON.stringify({ ok: !problems.length, head, problems }, null, 2));
process.exit(problems.length ? 1 : 0);
