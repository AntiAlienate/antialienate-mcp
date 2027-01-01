/**
 * AntiAlienate MCP Server — open-source knowledge network for parental alienation.
 * Streamable-HTTP MCP (JSON-RPC 2.0). Attach from Claude:
 *   claude mcp add antialienate --transport http https://mcp.antialienate.com
 * Canonical knowledge source: antialienated/knowledge (CC-BY-4.0), configurable
 * via KNOWLEDGE_BASE_URL with automatic fallback to raw.githubusercontent.com.
 * Principle: expose patterns, never people.
 */
import PLAYBOOK_RAW from "./playbook.json" with { type: "json" };
import {
  CANONICAL_RAW_KB_URL,
  KnowledgeFetchError,
  computeManifestCounts,
  extractManifestCollections,
  getEntry,
  loadManifest,
  lookupPlaybookBySlug,
  searchKnowledge,
} from "./src/knowledge.js";

const PLAYBOOK = typeof PLAYBOOK_RAW === "string" ? JSON.parse(PLAYBOOK_RAW) : PLAYBOOK_RAW;

export const PROTOCOL = "2024-11-05";
export const SERVER_VERSION = "1.1.0";

export const TOOLS = [
  {
    name: "search_knowledge",
    description:
      "Search the open-source AntiAlienate knowledge base across case law, jurisdictions, case studies, vetted practitioners, playbooks, statutes, clinical frameworks, templates, and evidence/documentation guides (CC-BY-4.0). Returns matching entries with paths/ids for get_entry.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords to search for" },
        type: {
          type: "string",
          enum: [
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
            "research",
            "all",
          ],
          description: "Restrict to one collection (default all)",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Maximum number of results to return (default 12)",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "get_entry",
    description:
      "Fetch a full knowledge-base entry (JSON or Markdown) by the path or URL returned from search_knowledge.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Entry path from search results" } },
      required: ["path"],
    },
  },
  {
    name: "get_playbook",
    description:
      "The Alienation Playbook: returns the 5 recurring tactic patterns (access interference, gatekeeping, therapeutic manipulation, narrative control, child instrumentalization) with recognition signs, documentation counters, and first-72-hours guidance. Optionally pass a knowledge-base playbook slug (e.g. 'first-90-days') to fetch a full playbook from playbooks/.",
    inputSchema: {
      type: "object",
      properties: {
        slug: {
          type: "string",
          description:
            "Optional playbook slug or core pattern id to retrieve (omit for the default 5-pattern playbook)",
        },
      },
    },
  },
  {
    name: "about_network",
    description:
      "About the AntiAlienate open-source network: what it is, live manifest counts, how to contribute, and next steps for a parent who needs help.",
    inputSchema: { type: "object", properties: {} },
  },
];

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

async function buildAboutNetwork(env, options) {
  const base = {
    network: "AntiAlienate Open Knowledge Network",
    what: "Open-source knowledge base dedicated to parental alienation covering case law, statutes, jurisdiction guides, anonymized case studies, vetted practitioners, clinical frameworks, playbooks, templates, and evidence guides. License CC-BY-4.0.",
    principle: "Expose patterns, never people. Private records stay private until court.",
    attach: "claude mcp add antialienate --transport http https://mcp.antialienate.com",
    next_steps: {
      assessment: "https://antialienate.com/assessment (free, 2 minutes)",
      knowledge: "https://antialienate.com/knowledge",
      repository: "https://github.com/antialienated/knowledge",
      platform: "https://antialienate.com — Liena AI companion, evidence vault, court-ready reports",
    },
    contribute:
      "Anonymized pattern reports and KB corrections — human-moderated. Source (MIT): https://get.antialienate.com/mcp/antialienate-mcp.tar.gz",
  };

  try {
    const loaded = await loadManifest(env, options);
    const collections = [...extractManifestCollections(loaded.manifest).keys()];
    return {
      ...base,
      repository: loaded.manifest.repository || "antialienated/knowledge",
      manifest_version: loaded.manifest.manifest_version || null,
      manifest_generated: loaded.manifest.generated || loaded.manifest.generated_at || null,
      manifest_source: loaded.sourceUrl,
      fallback_used: loaded.fallbackUsed,
      counts: computeManifestCounts(loaded.manifest),
      collections,
    };
  } catch (err) {
    return {
      ...base,
      repository: "antialienated/knowledge",
      manifest_source: CANONICAL_RAW_KB_URL,
      source_status: "unavailable",
      source_error: err instanceof KnowledgeFetchError ? err.toJSON() : { error: err?.message || String(err) },
      counts: null,
    };
  }
}

export async function handleRpc(msg, env = {}, options = {}) {
  const { id, method, params } = msg || {};
  switch (method) {
    case "initialize":
      return rpcResult(id, {
        protocolVersion: params?.protocolVersion || PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: {
          name: "antialienate",
          version: SERVER_VERSION,
          description:
            "Open-source parental-alienation knowledge network covering case law, statutes, jurisdictions, case studies, clinical frameworks, playbooks, templates, and practitioners. Expose patterns, never people.",
        },
      });
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: TOOLS });
    case "tools/call": {
      const { name, arguments: args = {} } = params || {};
      try {
        let payload;
        if (name === "search_knowledge") {
          payload = await searchKnowledge(args.query || "", args.type, env, {
            ...options,
            limit: args.limit,
          });
        } else if (name === "get_entry") {
          payload = await getEntry(args.path, env, options);
        } else if (name === "get_playbook") {
          payload = args.slug
            ? await lookupPlaybookBySlug(args.slug, PLAYBOOK, env, options)
            : PLAYBOOK;
        } else if (name === "about_network") {
          payload = await buildAboutNetwork(env, options);
        } else {
          return rpcError(id, -32602, `unknown tool: ${name}`);
        }
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        });
      } catch (e) {
        const text =
          e instanceof KnowledgeFetchError
            ? JSON.stringify(e.toJSON(), null, 2)
            : `Error: ${e?.message || String(e)}`;
        return rpcResult(id, {
          content: [{ type: "text", text }],
          isError: true,
        });
      }
    }
    default:
      if (String(method || "").startsWith("notifications/")) return null; // ack-only
      return rpcError(id, -32601, `method not found: ${method}`);
  }
}

export default {
  async fetch(request, env = {}) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, Mcp-Session-Id",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (request.method === "GET")
      return new Response(
        "AntiAlienate MCP server. Attach: claude mcp add antialienate --transport http https://mcp.antialienate.com",
        { headers: { ...cors, "content-type": "text/plain" } }
      );
    if (request.method !== "POST")
      return new Response("method not allowed", { status: 405, headers: cors });
    let body;
    try {
      body = await request.json();
    } catch {
      return new Response(JSON.stringify(rpcError(null, -32700, "parse error")), {
        status: 400,
        headers: { ...cors, "content-type": "application/json" },
      });
    }
    const messages = Array.isArray(body) ? body : [body];
    const responses = [];
    for (const m of messages) {
      const r = await handleRpc(m, env);
      if (r !== null && m.id !== undefined) responses.push(r);
    }
    if (!responses.length) return new Response(null, { status: 202, headers: cors });
    const out = Array.isArray(body) ? responses : responses[0];
    return new Response(JSON.stringify(out), {
      headers: { ...cors, "content-type": "application/json" },
    });
  },
};
