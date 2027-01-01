import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import worker, { PROTOCOL, SERVER_VERSION, TOOLS, handleRpc } from "../worker.js";
import * as knowledge from "../src/knowledge.js";

// Verify module exports and runtime contract shapes.
assert.equal(typeof worker?.fetch, "function", "worker default export must implement fetch()");
assert.equal(typeof handleRpc, "function", "handleRpc must be a function");
assert.equal(typeof PROTOCOL, "string", "PROTOCOL must be a string");
assert.equal(typeof SERVER_VERSION, "string", "SERVER_VERSION must be a string");
assert.ok(Array.isArray(TOOLS) && TOOLS.length === 4, "TOOLS must expose the 4 MCP tools");

const expectedKnowledgeExports = [
  "CANONICAL_RAW_KB_URL",
  "HOSTED_KB_URL",
  "KnowledgeFetchError",
  "normalizeBaseUrl",
  "resolveBaseUrls",
  "normalizeCollectionKey",
  "matchesCollectionFilter",
  "parseKnowledgePath",
  "fetchKnowledgeResource",
  "loadManifest",
  "extractManifestCollections",
  "flattenIndexEntries",
  "deriveEntryPath",
  "searchKnowledge",
  "getEntry",
  "lookupPlaybookBySlug",
  "computeManifestCounts",
];

for (const name of expectedKnowledgeExports) {
  assert.ok(name in knowledge, `src/knowledge.js missing export: ${name}`);
}

// Verify every MCP tool schema satisfies JSON Schema basics and preserves legacy tool names.
const toolNames = new Set(TOOLS.map((t) => t.name));
for (const requiredTool of ["search_knowledge", "get_entry", "get_playbook", "about_network"]) {
  assert.ok(toolNames.has(requiredTool), `Missing required MCP tool: ${requiredTool}`);
}

const searchTool = TOOLS.find((t) => t.name === "search_knowledge");
const typeEnum = searchTool?.inputSchema?.properties?.type?.enum || [];
for (const requiredCollection of [
  "case_law",
  "case_studies",
  "practitioners",
  "practitioners_therapists",
  "practitioners_lawyers",
  "evidence",
  "jurisdictions",
  "playbooks",
  "statutes",
  "clinical",
  "templates",
  "all",
]) {
  assert.ok(
    typeEnum.includes(requiredCollection),
    `search_knowledge type enum missing: ${requiredCollection}`
  );
}

// Verify playbook.json structure.
const playbook = JSON.parse(readFileSync(path.join(process.cwd(), "playbook.json"), "utf8"));
assert.equal(typeof playbook.name, "string");
assert.ok(Array.isArray(playbook.patterns) && playbook.patterns.length >= 5);
assert.ok(Array.isArray(playbook.first_72_hours) && playbook.first_72_hours.length >= 1);

console.log("[typecheck] OK (module contracts, exports, MCP tool schemas, and playbook.json verified)");
