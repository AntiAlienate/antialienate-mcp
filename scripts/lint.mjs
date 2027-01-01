import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const JS_FILES = [
  "worker.js",
  "src/knowledge.js",
  "test/worker.test.js",
  "scripts/lint.mjs",
  "scripts/typecheck.mjs",
];

let failed = false;

for (const rel of JS_FILES) {
  const full = path.join(ROOT, rel);
  try {
    execFileSync(process.execPath, ["--check", full], { stdio: "pipe" });
  } catch (err) {
    failed = true;
    console.error(`[lint] Syntax error in ${rel}:\n${err.stderr?.toString() || err.message}`);
  }
}

for (const jsonRel of ["package.json", "playbook.json"]) {
  const full = path.join(ROOT, jsonRel);
  try {
    JSON.parse(readFileSync(full, "utf8"));
  } catch (err) {
    failed = true;
    console.error(`[lint] Invalid JSON in ${jsonRel}: ${err.message}`);
  }
}

// Validate wrangler.jsonc (strip single-line // comments before parsing).
try {
  const raw = readFileSync(path.join(ROOT, "wrangler.jsonc"), "utf8");
  const stripped = raw.replace(/^\s*\/\/.*$/gm, "");
  const parsed = JSON.parse(stripped);
  if (!parsed.main || !parsed.vars?.KNOWLEDGE_BASE_URL || !parsed.vars?.KNOWLEDGE_FALLBACK_URL) {
    failed = true;
    console.error(
      "[lint] wrangler.jsonc must define main, vars.KNOWLEDGE_BASE_URL, and vars.KNOWLEDGE_FALLBACK_URL"
    );
  }
} catch (err) {
  failed = true;
  console.error(`[lint] Invalid wrangler.jsonc: ${err.message}`);
}

if (failed) {
  process.exit(1);
}

console.log(`[lint] OK (${JS_FILES.length} JS modules + JSON/JSONC configs validated)`);
