/**
 * Resilient knowledge-base client for the AntiAlienate MCP Server.
 *
 * Resolves manifest.json, per-collection indexes, and individual entries from
 * a configurable primary base URL (`KNOWLEDGE_BASE_URL`) with automatic
 * failover to `KNOWLEDGE_FALLBACK_URL` (defaulting to canonical raw GitHub
 * `https://raw.githubusercontent.com/antialienated/knowledge/main`) whenever
 * the primary returns HTTP redirects (3xx), non-200 errors (404/522/5xx),
 * HTML error pages, invalid JSON, or network/timeout errors.
 */

export const CANONICAL_RAW_KB_URL =
  "https://raw.githubusercontent.com/antialienated/knowledge/main";
export const HOSTED_KB_URL = "https://knowledge.antialienate.com";
export const DEFAULT_FETCH_TIMEOUT_MS = 8000;

const KNOWN_KB_PREFIXES = [
  HOSTED_KB_URL,
  CANONICAL_RAW_KB_URL,
  "https://raw.githubusercontent.com/AntiAlienate/knowledge/main",
  "https://antialienate-knowledge.web.app",
];

const RESERVED_MANIFEST_KEYS = new Set([
  "manifest_version",
  "version",
  "repository",
  "repo",
  "license",
  "generated",
  "generated_at",
  "updated_at",
  "schemas",
  "id_format",
  "cross_link_format",
  "consumption",
  "counts",
  "indexes",
  "collections",
  "sections",
  "entries",
  "files",
  "base_url",
  "source",
  "sources",
]);

const KNOWN_SECTIONS = new Set([
  "case_law",
  "case_studies",
  "practitioners",
  "practitioners_therapists",
  "practitioners_lawyers",
  "jurisdictions",
  "evidence",
  "playbooks",
  "statutes",
  "clinical",
  "templates",
  "research",
  "posts",
  "comparative",
  "resources",
  "glossary",
]);

export class KnowledgeFetchError extends Error {
  /**
   * @param {string} message
   * @param {{ resource?: string, attempts?: Array<{ url: string, status: number | null, reason: string }> }} [details]
   */
  constructor(message, { resource = "", attempts = [] } = {}) {
    super(message);
    this.name = "KnowledgeFetchError";
    this.resource = resource;
    this.attempts = attempts;
  }

  toJSON() {
    return {
      error: this.message,
      resource: this.resource,
      attempts: this.attempts,
    };
  }
}

/**
 * Normalize a configured base URL (trim, strip trailing /manifest.json and /).
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeBaseUrl(raw) {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return null;
  if (!/^https?:\/\//i.test(value)) return null;
  value = value.replace(/\/manifest\.json\/?$/i, "");
  value = value.replace(/\/+$/, "");
  return value || null;
}

/**
 * Resolve ordered, deduplicated knowledge-base base URLs from Worker env.
 *
 * - Primary: `env.KNOWLEDGE_BASE_URL` or canonical `antialienated/knowledge` raw URL.
 * - Fallback(s): `env.KNOWLEDGE_FALLBACK_URL` (comma-separated allowed) or
 *   canonical `https://raw.githubusercontent.com/antialienated/knowledge/main`.
 *
 * @param {Record<string, unknown>} [env]
 * @returns {string[]}
 */
export function resolveBaseUrls(env = {}) {
  const urls = [];
  const primary = normalizeBaseUrl(env?.KNOWLEDGE_BASE_URL) || CANONICAL_RAW_KB_URL;
  urls.push(primary);

  const rawFallback =
    typeof env?.KNOWLEDGE_FALLBACK_URL === "string" ? env.KNOWLEDGE_FALLBACK_URL.trim() : "";

  if (rawFallback) {
    for (const part of rawFallback.split(",")) {
      const normalized = normalizeBaseUrl(part);
      if (normalized && !urls.includes(normalized)) urls.push(normalized);
    }
  } else if (!urls.includes(CANONICAL_RAW_KB_URL)) {
    urls.push(CANONICAL_RAW_KB_URL);
  }

  return urls;
}

/**
 * Normalize a collection identifier (e.g. "case-law" -> "case_law").
 * @param {unknown} name
 * @returns {string}
 */
export function normalizeCollectionKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/**
 * Check if a collection key matches a user-provided `type` filter.
 * @param {string} collectionKey
 * @param {string | undefined} requestedType
 * @returns {boolean}
 */
export function matchesCollectionFilter(collectionKey, requestedType) {
  const filter = normalizeCollectionKey(requestedType);
  if (!filter || filter === "all") return true;
  const col = normalizeCollectionKey(collectionKey);
  if (col === filter) return true;
  if (filter === "practitioners" && col.startsWith("practitioners_")) return true;
  if (filter === "evidence" && col === "evidence_pages") return true;
  return false;
}

/**
 * Validate and extract a safe relative path (JSON or Markdown) from a raw path
 * or an allowed knowledge-base URL. Rejects path traversal and disallowed hosts.
 *
 * @param {unknown} input
 * @param {string[]} [allowedBaseUrls]
 * @returns {{ relativePath: string, format: "json" | "markdown" } | null}
 */
export function parseKnowledgePath(input, allowedBaseUrls = []) {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  let relativePath = null;
  if (/^https?:\/\//i.test(trimmed)) {
    const prefixes = [
      ...allowedBaseUrls.map((u) => normalizeBaseUrl(u)).filter(Boolean),
      ...KNOWN_KB_PREFIXES,
    ];
    for (const prefix of prefixes) {
      if (trimmed.startsWith(`${prefix}/`)) {
        relativePath = trimmed.slice(prefix.length + 1);
        break;
      }
    }
    if (relativePath === null) return null;
  } else {
    if (trimmed.startsWith("//") || trimmed.includes("://")) return null;
    relativePath = trimmed.replace(/^\/+/, "");
  }

  if (!relativePath || /[?#\\]/.test(relativePath)) return null;

  const segments = relativePath.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === ".." || !/^[A-Za-z0-9._-]+$/.test(seg))) {
    return null;
  }

  const lower = relativePath.toLowerCase();
  if (lower.endsWith(".json")) return { relativePath, format: "json" };
  if (lower.endsWith(".md")) return { relativePath, format: "markdown" };
  return null;
}

/**
 * @param {string} contentType
 * @returns {boolean}
 */
function isHtmlContentType(contentType) {
  const ct = String(contentType || "").toLowerCase();
  return ct.includes("text/html") || ct.includes("application/xhtml");
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function looksLikeHtml(text) {
  const sample = String(text || "").trimStart().slice(0, 256).toLowerCase();
  return (
    sample.startsWith("<!doctype html") ||
    sample.startsWith("<html") ||
    sample.startsWith("<head") ||
    sample.startsWith("<body") ||
    (sample.startsWith("<!--") && sample.includes("<html"))
  );
}

/**
 * Fetch a single URL and strictly validate status, redirects, content-type,
 * and JSON/Markdown body structure.
 *
 * @param {string} url
 * @param {{ expect?: "json" | "markdown", fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 */
async function fetchSingleUrl(url, { expect = "json", fetchImpl = fetch, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;

  let response;
  try {
    response = await fetchImpl(url, {
      redirect: "manual",
      headers: {
        Accept:
          expect === "json"
            ? "application/json, text/plain;q=0.9"
            : "text/markdown, text/plain;q=0.9",
      },
      signal: controller.signal,
      // Cloudflare Workers cache hint (ignored cleanly by Node fetch):
      // cache only 2xx responses and never cache 3xx/4xx/5xx error responses.
      cf: {
        cacheTtlByStatus: {
          "200-299": 3600,
          "300-599": 0,
        },
      },
    });
  } catch (err) {
    const reason =
      err?.name === "AbortError"
        ? `Request timed out after ${timeoutMs}ms`
        : err?.message || String(err);
    return { ok: false, attempt: { url, status: null, reason } };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }

  const status = response.status;
  if (status >= 300 && status < 400) {
    const location = response.headers?.get?.("location") || "";
    const reason = location ? `HTTP ${status} redirect to ${location}` : `HTTP ${status} redirect`;
    return { ok: false, attempt: { url, status, reason } };
  }

  if (!response.ok) {
    return { ok: false, attempt: { url, status, reason: `HTTP ${status}` } };
  }

  const contentType = response.headers?.get?.("content-type") || "";
  if (isHtmlContentType(contentType)) {
    return {
      ok: false,
      attempt: { url, status, reason: `Unexpected HTML response (${contentType})` },
    };
  }

  let text;
  try {
    text = await response.text();
  } catch (err) {
    return {
      ok: false,
      attempt: { url, status, reason: `Failed reading response body: ${err?.message || err}` },
    };
  }

  if (looksLikeHtml(text)) {
    return {
      ok: false,
      attempt: { url, status, reason: "Unexpected HTML error page body" },
    };
  }

  if (expect === "json") {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return { ok: false, attempt: { url, status, reason: "Invalid JSON response" } };
    }
    if (data === null || typeof data !== "object") {
      return {
        ok: false,
        attempt: { url, status, reason: "Expected JSON object or array" },
      };
    }
    return { ok: true, data, url, contentType: contentType || "application/json" };
  }

  return { ok: true, data: text, url, contentType: contentType || "text/markdown" };
}

/**
 * Fetch a knowledge-base resource across primary and fallback base URLs.
 *
 * @param {string} relativePath
 * @param {{
 *   baseUrls: string[],
 *   preferredBaseUrl?: string | null,
 *   expect?: "json" | "markdown",
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number
 * }} options
 */
export async function fetchKnowledgeResource(
  relativePath,
  {
    baseUrls,
    preferredBaseUrl = null,
    expect = "json",
    fetchImpl = fetch,
    timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  }
) {
  const orderedBases = [];
  if (preferredBaseUrl) orderedBases.push(preferredBaseUrl);
  for (const base of baseUrls) {
    if (!orderedBases.includes(base)) orderedBases.push(base);
  }

  const attempts = [];
  for (let i = 0; i < orderedBases.length; i += 1) {
    const baseUrl = orderedBases[i];
    const url = `${baseUrl}/${relativePath}`;
    const result = await fetchSingleUrl(url, { expect, fetchImpl, timeoutMs });
    if (result.ok) {
      return {
        data: result.data,
        url: result.url,
        baseUrl,
        contentType: result.contentType,
        fallbackUsed: baseUrl !== baseUrls[0],
        attempts,
      };
    }
    attempts.push(result.attempt);
  }

  const summary = attempts
    .map((a) => `${a.url} (${a.reason})`)
    .join("; ");
  throw new KnowledgeFetchError(
    `Failed to load ${relativePath} from all knowledge sources: ${summary}`,
    { resource: relativePath, attempts }
  );
}

/**
 * Load and validate `manifest.json` from primary or fallback base URLs.
 *
 * @param {Record<string, unknown>} [env]
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 */
export async function loadManifest(env = {}, options = {}) {
  const baseUrls = resolveBaseUrls(env);
  const timeoutMs =
    Number(env?.KNOWLEDGE_FETCH_TIMEOUT_MS) > 0
      ? Number(env.KNOWLEDGE_FETCH_TIMEOUT_MS)
      : options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;

  const res = await fetchKnowledgeResource("manifest.json", {
    baseUrls,
    expect: "json",
    fetchImpl: options.fetchImpl ?? fetch,
    timeoutMs,
  });

  if (Array.isArray(res.data)) {
    throw new KnowledgeFetchError("manifest.json must be a JSON object", {
      resource: "manifest.json",
      attempts: [{ url: res.url, status: 200, reason: "Manifest root was a JSON array" }],
    });
  }

  return {
    manifest: res.data,
    sourceUrl: res.url,
    activeBaseUrl: res.baseUrl,
    fallbackUsed: res.fallbackUsed,
    baseUrls,
    timeoutMs,
  };
}

/**
 * Infer a normalized collection name from an entry's metadata or path.
 * @param {Record<string, unknown>} entry
 * @returns {string}
 */
function inferCollectionFromEntry(entry) {
  const explicit = entry?.collection || entry?.section || entry?.type;
  if (typeof explicit === "string" && explicit.trim()) {
    return normalizeCollectionKey(explicit);
  }
  const pathVal = String(entry?.path || entry?.json_url || entry?.md_url || "");
  const clean = pathVal.replace(/^https?:\/\/[^/]+\//i, "").replace(/^\/+/, "");
  const segments = clean.split("/");
  if (segments[0] === "knowledge" && segments[1]) {
    const candidate = normalizeCollectionKey(segments[1]);
    if (KNOWN_SECTIONS.has(candidate)) return candidate;
  }
  if (segments[0] === "practitioners" && segments[1]) {
    return normalizeCollectionKey(`practitioners_${segments[1]}`);
  }
  if (segments[0]) {
    const candidate = normalizeCollectionKey(segments[0]);
    if (KNOWN_SECTIONS.has(candidate)) return candidate;
  }
  return "general";
}

/**
 * Extract all collections (inline entries and/or remote index references) from
 * either legacy v1.0 or expanded `manifest.json` formats.
 *
 * Supports:
 * - `manifest.indexes`: `{ [collection]: "path/index.json" | "https://..." | { index|url|path } }`
 * - `manifest.collections` / `manifest.sections`: `{ [collection]: Array | { entries|items|files, index|index_url|url } }`
 * - Top-level arrays or objects on `manifest`: `manifest.playbooks`, `manifest.statutes`,
 *   `manifest.clinical`, `manifest.templates`, `manifest.evidence`, `manifest.jurisdictions`, etc.
 * - Flat `manifest.entries` / `manifest.files` arrays grouped by entry `section`/`collection`/`path`.
 *
 * @param {Record<string, unknown>} manifest
 * @returns {Map<string, { entries: Array<Record<string, unknown>>, indexRefs: string[] }>}
 */
export function extractManifestCollections(manifest) {
  /** @type {Map<string, { entries: Array<Record<string, unknown>>, indexRefs: string[] }>} */
  const collections = new Map();

  const ensure = (rawKey) => {
    const key = normalizeCollectionKey(rawKey);
    if (!collections.has(key)) {
      collections.set(key, { entries: [], indexRefs: [] });
    }
    return collections.get(key);
  };

  const addIndexRef = (rawKey, ref) => {
    if (typeof ref !== "string" || !ref.trim()) return;
    const bucket = ensure(rawKey);
    if (!bucket.indexRefs.includes(ref.trim())) bucket.indexRefs.push(ref.trim());
  };

  const addEntries = (rawKey, arr) => {
    if (!Array.isArray(arr) || !arr.length) return;
    const bucket = ensure(rawKey);
    for (const item of arr) {
      if (item && typeof item === "object") bucket.entries.push(item);
    }
  };

  if (manifest.indexes && typeof manifest.indexes === "object" && !Array.isArray(manifest.indexes)) {
    for (const [key, val] of Object.entries(manifest.indexes)) {
      if (typeof val === "string") addIndexRef(key, val);
      else if (val && typeof val === "object") {
        addIndexRef(key, val.index || val.index_url || val.url || val.path);
      }
    }
  }

  for (const containerKey of ["collections", "sections"]) {
    const container = manifest[containerKey];
    if (container && typeof container === "object" && !Array.isArray(container)) {
      for (const [key, val] of Object.entries(container)) {
        if (Array.isArray(val)) {
          addEntries(key, val);
        } else if (val && typeof val === "object") {
          addEntries(key, val.entries || val.items || val.files);
          addIndexRef(key, val.index || val.index_url || val.url || val.path);
        }
      }
    }
  }

  for (const [key, val] of Object.entries(manifest)) {
    if (RESERVED_MANIFEST_KEYS.has(key)) continue;
    if (Array.isArray(val)) {
      addEntries(key, val);
    } else if (val && typeof val === "object") {
      if (Array.isArray(val.entries) || Array.isArray(val.items) || Array.isArray(val.files)) {
        addEntries(key, val.entries || val.items || val.files);
      }
      if (typeof val.index === "string" || typeof val.index_url === "string") {
        addIndexRef(key, val.index || val.index_url);
      }
    }
  }

  for (const flatKey of ["entries", "files"]) {
    if (Array.isArray(manifest[flatKey])) {
      for (const item of manifest[flatKey]) {
        if (item && typeof item === "object") {
          addEntries(inferCollectionFromEntry(item), [item]);
        }
      }
    }
  }

  return collections;
}

/**
 * Flatten an index JSON document into an array of entry objects.
 * Supports top-level arrays, `{ cases: [...] }`, `{ countries: [...] }`,
 * `{ entries: [...] }`, and nested maps such as `{ jurisdictions: { us: [...] } }`.
 *
 * @param {unknown} idx
 * @returns {Array<Record<string, unknown>>}
 */
export function flattenIndexEntries(idx) {
  if (Array.isArray(idx)) {
    return idx.filter((item) => item && typeof item === "object");
  }
  if (!idx || typeof idx !== "object") return [];

  const entries = [];
  for (const val of Object.values(idx)) {
    if (Array.isArray(val)) {
      for (const item of val) {
        if (item && typeof item === "object") entries.push(item);
      }
    } else if (val && typeof val === "object") {
      for (const nested of Object.values(val)) {
        if (Array.isArray(nested)) {
          for (const item of nested) {
            if (item && typeof item === "object") entries.push(item);
          }
        }
      }
    }
  }
  return entries;
}

/**
 * Derive a `get_entry`-compatible relative path from an entry object if present.
 * @param {Record<string, unknown>} entry
 * @param {string[]} allowedBaseUrls
 * @returns {string | null}
 */
export function deriveEntryPath(entry, allowedBaseUrls = []) {
  if (!entry || typeof entry !== "object") return null;
  const candidates = [entry.path, entry.json_path, entry.md_path, entry.json_url, entry.md_url];
  for (const candidate of candidates) {
    const parsed = parseKnowledgePath(candidate, allowedBaseUrls);
    if (parsed) return parsed.relativePath;
  }
  return null;
}

/**
 * Load all entries for collections matching `type` from a loaded manifest.
 *
 * @param {{
 *   manifest: Record<string, unknown>,
 *   activeBaseUrl: string,
 *   baseUrls: string[],
 *   timeoutMs: number
 * }} loaded
 * @param {string | undefined} type
 * @param {{ fetchImpl?: typeof fetch }} [options]
 */
async function collectEntriesForType(loaded, type, options = {}) {
  const collections = extractManifestCollections(loaded.manifest);
  const matchingKeys = [...collections.keys()].filter((key) =>
    matchesCollectionFilter(key, type)
  );

  const fetchImpl = options.fetchImpl ?? fetch;
  let totalIndexRefs = 0;
  let successfulIndexLoads = 0;
  let totalInlineEntries = 0;
  let lastIndexError = null;

  const perCollection = await Promise.all(
    matchingKeys.map(async (key) => {
      const bucket = collections.get(key);
      const collected = [...bucket.entries];
      totalInlineEntries += bucket.entries.length;

      for (const ref of bucket.indexRefs) {
        const parsed = parseKnowledgePath(ref, loaded.baseUrls);
        if (!parsed) continue;
        totalIndexRefs += 1;
        try {
          const res = await fetchKnowledgeResource(parsed.relativePath, {
            baseUrls: loaded.baseUrls,
            preferredBaseUrl: loaded.activeBaseUrl,
            expect: "json",
            fetchImpl,
            timeoutMs: loaded.timeoutMs,
          });
          successfulIndexLoads += 1;
          collected.push(...flattenIndexEntries(res.data));
        } catch (err) {
          // Isolate individual index failures so healthy collections remain searchable.
          lastIndexError = err;
        }
      }

      // Deduplicate within a collection by derived path / URL / composite id.
      const seen = new Set();
      const deduped = [];
      for (const entry of collected) {
        const dedupeKey =
          entry.path ||
          entry.json_url ||
          entry.md_url ||
          entry.html_url ||
          (entry.jurisdiction && entry.slug ? `${entry.jurisdiction}/${entry.slug}` : null) ||
          entry.id ||
          entry.slug ||
          null;
        if (dedupeKey) {
          const token = String(dedupeKey);
          if (seen.has(token)) continue;
          seen.add(token);
        }
        deduped.push(entry);
      }

      return { key, entries: deduped };
    })
  );

  if (
    totalIndexRefs > 0 &&
    successfulIndexLoads === 0 &&
    totalInlineEntries === 0 &&
    lastIndexError
  ) {
    throw lastIndexError;
  }

  return perCollection;
}

/**
 * Search the knowledge base across all (or filtered) manifest collections.
 *
 * @param {string} query
 * @param {string | undefined} type
 * @param {Record<string, unknown>} [env]
 * @param {{ fetchImpl?: typeof fetch, limit?: number, timeoutMs?: number }} [options]
 */
export async function searchKnowledge(query, type, env = {}, options = {}) {
  const terms = String(query || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!terms.length) return [];

  const loaded = await loadManifest(env, options);
  const collections = await collectEntriesForType(loaded, type, options);
  const limit = Math.min(Math.max(Number(options.limit) || 12, 1), 50);

  const results = [];
  for (const { key, entries } of collections) {
    for (const entry of entries) {
      const hay = JSON.stringify(entry).toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (hay.includes(term)) score += 1;
      }
      if (score <= 0) continue;

      const primaryText = [
        entry.id,
        entry.slug,
        entry.title,
        entry.caption,
        entry.country,
        entry.jurisdiction,
        entry.name,
      ]
        .filter((v) => typeof v === "string")
        .join(" ")
        .toLowerCase();

      let boost = 0;
      for (const term of terms) {
        if (primaryText.includes(term)) boost += 0.25;
      }

      const path = deriveEntryPath(entry, loaded.baseUrls);
      const resultItem = path
        ? { collection: key, score: score + boost, path, entry }
        : { collection: key, score: score + boost, entry };
      results.push(resultItem);
    }
  }

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit);
}

/**
 * Fetch a full knowledge-base entry (JSON or Markdown) by path or allowed URL.
 *
 * @param {string} pathInput
 * @param {Record<string, unknown>} [env]
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number, preferredBaseUrl?: string | null }} [options]
 */
export async function getEntry(pathInput, env = {}, options = {}) {
  const baseUrls = resolveBaseUrls(env);
  const parsed = parseKnowledgePath(pathInput, baseUrls);
  if (!parsed) throw new Error("invalid path");

  const timeoutMs =
    Number(env?.KNOWLEDGE_FETCH_TIMEOUT_MS) > 0
      ? Number(env.KNOWLEDGE_FETCH_TIMEOUT_MS)
      : options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;

  const res = await fetchKnowledgeResource(parsed.relativePath, {
    baseUrls,
    preferredBaseUrl: options.preferredBaseUrl ?? null,
    expect: parsed.format,
    fetchImpl: options.fetchImpl ?? fetch,
    timeoutMs,
  });

  if (parsed.format === "json") {
    return res.data;
  }

  return {
    path: parsed.relativePath,
    url: res.url,
    format: "markdown",
    content: res.data,
  };
}

/**
 * Look up a specific playbook from the manifest's `playbooks` collection (or
 * fallback to matching a bundled core pattern ID).
 *
 * @param {string} slug
 * @param {Record<string, unknown>} bundledPlaybook
 * @param {Record<string, unknown>} [env]
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 */
export async function lookupPlaybookBySlug(slug, bundledPlaybook, env = {}, options = {}) {
  const normalizedTarget = String(slug || "")
    .trim()
    .toLowerCase()
    .replace(/\.(md|json)$/i, "");

  if (!normalizedTarget) return bundledPlaybook;

  const loaded = await loadManifest(env, options);
  const collections = await collectEntriesForType(loaded, "playbooks", options);
  const playbookEntries = collections.flatMap((c) => c.entries);

  const match = playbookEntries.find((entry) => {
    const candidates = [
      entry.slug,
      entry.id,
      entry.name,
      entry.title,
      typeof entry.path === "string"
        ? entry.path.split("/").pop()?.replace(/\.(md|json)$/i, "")
        : null,
    ]
      .filter((v) => typeof v === "string")
      .map((v) => v.trim().toLowerCase());
    return candidates.includes(normalizedTarget);
  });

  if (match) {
    const entryPath = deriveEntryPath(match, loaded.baseUrls);
    if (entryPath) {
      const content = await getEntry(entryPath, env, {
        ...options,
        preferredBaseUrl: loaded.activeBaseUrl,
      });
      return {
        slug: normalizedTarget,
        path: entryPath,
        entry: match,
        content,
      };
    }
    return {
      slug: normalizedTarget,
      entry: match,
    };
  }

  // Fallback to core 5-pattern playbook ID match (e.g. "access-interference").
  const corePattern = Array.isArray(bundledPlaybook?.patterns)
    ? bundledPlaybook.patterns.find(
        (p) => String(p?.id || "").toLowerCase() === normalizedTarget
      )
    : null;
  if (corePattern) {
    return {
      slug: normalizedTarget,
      source: "core-playbook",
      pattern: corePattern,
      first_72_hours: bundledPlaybook.first_72_hours,
    };
  }

  const available = playbookEntries
    .map(
      (e) =>
        e.slug ||
        e.id ||
        (typeof e.path === "string"
          ? e.path.split("/").pop()?.replace(/\.(md|json)$/i, "")
          : null)
    )
    .filter(Boolean);

  throw new Error(
    `Playbook not found: ${slug}` +
      (available.length ? `. Available playbooks: ${available.join(", ")}` : "")
  );
}

/**
 * Compute live collection counts from a loaded manifest without stale hardcoded numbers.
 * @param {Record<string, unknown>} manifest
 * @returns {Record<string, number>}
 */
export function computeManifestCounts(manifest) {
  /** @type {Record<string, number>} */
  const counts = {};
  if (manifest?.counts && typeof manifest.counts === "object" && !Array.isArray(manifest.counts)) {
    for (const [k, v] of Object.entries(manifest.counts)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        counts[normalizeCollectionKey(k)] = v;
      }
    }
  }

  const collections = extractManifestCollections(manifest || {});
  for (const [key, bucket] of collections.entries()) {
    if (bucket.entries.length > 0 && counts[key] === undefined) {
      counts[key] = bucket.entries.length;
    }
  }

  return counts;
}
