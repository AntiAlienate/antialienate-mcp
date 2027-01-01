import { describe, it } from "node:test";
import assert from "node:assert/strict";

import worker, { TOOLS, handleRpc } from "../worker.js";
import {
  CANONICAL_RAW_KB_URL,
  HOSTED_KB_URL,
  KnowledgeFetchError,
  getEntry,
  loadManifest,
  parseKnowledgePath,
  resolveBaseUrls,
  searchKnowledge,
} from "../src/knowledge.js";

const EXPANDED_MANIFEST = {
  manifest_version: "2.0",
  repository: "antialienated/knowledge",
  license: "CC-BY-4.0",
  generated: "2027-01-01T12:00:00Z",
  counts: {
    case_law: 2,
    case_studies: 1,
    practitioners_therapists: 1,
    practitioners_lawyers: 1,
    jurisdictions: 1,
    evidence: 1,
    playbooks: 2,
    statutes: 1,
    clinical: 1,
    templates: 1,
  },
  indexes: {
    case_law: "https://knowledge.antialienate.com/case-law/index.json",
    case_studies: "case-studies/index.json",
    practitioners_therapists: "practitioners/therapists/index.json",
    practitioners_lawyers: "practitioners/lawyers/index.json",
  },
  jurisdictions: [
    {
      id: "belgium",
      title: "Belgium Parental Alienation Guide",
      path: "knowledge/jurisdictions/belgium.md",
      html_url: "https://antialienate.com/knowledge/jurisdictions/belgium",
    },
  ],
  evidence: [
    {
      id: "standard-of-proof",
      title: "Standard of Proof in Family Court",
      path: "knowledge/evidence/standard-of-proof.md",
    },
  ],
  playbooks: [
    {
      id: "first-90-days",
      slug: "first-90-days",
      title: "First 90 Days Survival Playbook",
      path: "knowledge/playbooks/first-90-days.md",
      summary: "Immediate documentation, BIFF communication, and court preparation.",
    },
    {
      id: "court-prep-checklist",
      slug: "court-prep-checklist",
      title: "Court Preparation Checklist",
      path: "knowledge/playbooks/court-prep-checklist.md",
    },
  ],
  statutes: [
    {
      id: "brussels-iib-2019-1111",
      title: "Brussels II-ter Regulation (EU) 2019/1111",
      path: "knowledge/statutes/brussels-iib-2019-1111.md",
    },
  ],
  clinical: [
    {
      id: "bernet-five-factor",
      title: "Bernet Five-Factor Model Clinical Framework",
      path: "knowledge/clinical/bernet-five-factor.md",
    },
  ],
  templates: [
    {
      id: "astreintes-application",
      title: "Belgian Astreintes Application Template",
      path: "knowledge/templates/astreintes-application.md",
    },
  ],
};

const CASE_LAW_INDEX = {
  type: "case-law",
  jurisdictions: {
    echr: [
      {
        jurisdiction: "echr",
        slug: "strand-lobben-v-norway-2019",
        title: "Strand Lobben v. Norway (ECHR Grand Chamber, 2019)",
        path: "case-law/echr/strand-lobben-v-norway-2019.json",
      },
    ],
    "united-states": [
      {
        jurisdiction: "united-states",
        slug: "troxel-v-granville-2000",
        title: "Troxel v. Granville, 530 U.S. 57 (2000)",
        path: "case-law/united-states/troxel-v-granville-2000.md",
      },
    ],
  },
};

const CASE_STUDIES_INDEX = {
  type: "case-study",
  cases: [
    {
      slug: "cass-p-23-0945-f-2023-belgium",
      caption: "Cour de cassation de Belgique P.23.0945.F (2023)",
      jurisdiction_code: "BE",
      path: "case-studies/cass-p-23-0945-f-2023-belgium.json",
    },
  ],
};

const THERAPISTS_INDEX = {
  type: "therapists",
  countries: [
    {
      country: "Germany",
      country_code: "DE",
      path: "practitioners/therapists/germany.json",
      entry_ids: ["de.zimmermann-walper-fichtner"],
    },
  ],
};

const LAWYERS_INDEX = {
  type: "lawyers",
  countries: [
    {
      country: "Belgium",
      country_code: "BE",
      path: "practitioners/lawyers/belgium.json",
      entry_ids: ["be.keyser-advocaten"],
    },
  ],
};

function jsonResponse(data, status = 200, contentType = "application/json; charset=utf-8") {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": contentType },
  });
}

function textResponse(body, status = 200, contentType = "text/plain; charset=utf-8") {
  return new Response(body, {
    status,
    headers: { "content-type": contentType },
  });
}

function makeFixtureFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (Object.prototype.hasOwnProperty.call(routes, url)) {
      const handler = routes[url];
      return typeof handler === "function" ? handler(url, init) : handler.clone();
    }
    return textResponse("Not Found", 404);
  };
  return { fetchImpl, calls };
}

describe("resolveBaseUrls and parseKnowledgePath", () => {
  it("defaults to canonical antialienated/knowledge raw URL", () => {
    assert.deepEqual(resolveBaseUrls({}), [CANONICAL_RAW_KB_URL]);
  });

  it("pairs hosted KNOWLEDGE_BASE_URL with canonical raw fallback", () => {
    assert.deepEqual(resolveBaseUrls({ KNOWLEDGE_BASE_URL: `${HOSTED_KB_URL}/` }), [
      HOSTED_KB_URL,
      CANONICAL_RAW_KB_URL,
    ]);
    assert.deepEqual(
      resolveBaseUrls({ KNOWLEDGE_BASE_URL: `${HOSTED_KB_URL}/manifest.json` }),
      [HOSTED_KB_URL, CANONICAL_RAW_KB_URL]
    );
  });

  it("accepts safe relative JSON/MD paths and canonical URLs while blocking traversal/SSRF", () => {
    assert.deepEqual(parseKnowledgePath("case-studies/foo.json"), {
      relativePath: "case-studies/foo.json",
      format: "json",
    });
    assert.deepEqual(parseKnowledgePath("/knowledge/playbooks/first-90-days.md"), {
      relativePath: "knowledge/playbooks/first-90-days.md",
      format: "markdown",
    });
    assert.deepEqual(
      parseKnowledgePath("https://knowledge.antialienate.com/case-law/echr/case.json"),
      { relativePath: "case-law/echr/case.json", format: "json" }
    );
    assert.equal(parseKnowledgePath("../secrets.json"), null);
    assert.equal(parseKnowledgePath("case-law/../../etc/passwd.md"), null);
    assert.equal(parseKnowledgePath("https://evil.example/manifest.json"), null);
    assert.equal(parseKnowledgePath("scripts/hack.js"), null);
  });
});

describe("Manifest loading and automatic fallback", () => {
  it("loads manifest directly from primary KNOWLEDGE_BASE_URL when healthy", async () => {
    const primary = "https://knowledge.antialienate.com";
    const { fetchImpl, calls } = makeFixtureFetch({
      [`${primary}/manifest.json`]: () => jsonResponse(EXPANDED_MANIFEST),
    });

    const loaded = await loadManifest({ KNOWLEDGE_BASE_URL: primary }, { fetchImpl });
    assert.equal(loaded.sourceUrl, `${primary}/manifest.json`);
    assert.equal(loaded.fallbackUsed, false);
    assert.equal(loaded.manifest.repository, "antialienated/knowledge");
    assert.equal(calls.length, 1);
  });

  it("falls back automatically to canonical raw GitHub on HTTP 522", async () => {
    const primary = HOSTED_KB_URL;
    const { fetchImpl, calls } = makeFixtureFetch({
      [`${primary}/manifest.json`]: () =>
        textResponse("Connection timed out", 522, "text/html; charset=utf-8"),
      [`${CANONICAL_RAW_KB_URL}/manifest.json`]: () =>
        textResponse(JSON.stringify(EXPANDED_MANIFEST), 200, "text/plain; charset=utf-8"),
    });

    const loaded = await loadManifest({ KNOWLEDGE_BASE_URL: primary }, { fetchImpl });
    assert.equal(loaded.sourceUrl, `${CANONICAL_RAW_KB_URL}/manifest.json`);
    assert.equal(loaded.fallbackUsed, true);
    assert.equal(loaded.activeBaseUrl, CANONICAL_RAW_KB_URL);
    assert.equal(calls.length, 2);
  });

  it("falls back automatically on HTTP 404", async () => {
    const { fetchImpl, calls } = makeFixtureFetch({
      [`${HOSTED_KB_URL}/manifest.json`]: () => textResponse("Not Found", 404),
      [`${CANONICAL_RAW_KB_URL}/manifest.json`]: () => jsonResponse(EXPANDED_MANIFEST),
    });

    const loaded = await loadManifest({ KNOWLEDGE_BASE_URL: HOSTED_KB_URL }, { fetchImpl });
    assert.equal(loaded.fallbackUsed, true);
    assert.equal(loaded.sourceUrl, `${CANONICAL_RAW_KB_URL}/manifest.json`);
    assert.equal(calls.length, 2);
  });

  it("falls back automatically on HTTP 301 redirect", async () => {
    const { fetchImpl, calls } = makeFixtureFetch({
      [`${HOSTED_KB_URL}/manifest.json`]: () =>
        new Response(null, {
          status: 301,
          headers: { location: "https://antialienate.com/knowledge/manifest.json" },
        }),
      [`${CANONICAL_RAW_KB_URL}/manifest.json`]: () => jsonResponse(EXPANDED_MANIFEST),
    });

    const loaded = await loadManifest({ KNOWLEDGE_BASE_URL: HOSTED_KB_URL }, { fetchImpl });
    assert.equal(loaded.fallbackUsed, true);
    assert.equal(loaded.sourceUrl, `${CANONICAL_RAW_KB_URL}/manifest.json`);
    assert.equal(calls.length, 2);
  });

  it("falls back automatically on HTTP 200 HTML error page / SPA catch-all", async () => {
    const { fetchImpl, calls } = makeFixtureFetch({
      [`${HOSTED_KB_URL}/manifest.json`]: () =>
        textResponse("<!DOCTYPE html><html><body>SPA Page</body></html>", 200, "text/html"),
      [`${CANONICAL_RAW_KB_URL}/manifest.json`]: () => jsonResponse(EXPANDED_MANIFEST),
    });

    const loaded = await loadManifest({ KNOWLEDGE_BASE_URL: HOSTED_KB_URL }, { fetchImpl });
    assert.equal(loaded.fallbackUsed, true);
    assert.equal(loaded.sourceUrl, `${CANONICAL_RAW_KB_URL}/manifest.json`);
    assert.equal(calls.length, 2);
  });

  it("falls back automatically on HTML body disguised with text/plain content-type", async () => {
    const { fetchImpl } = makeFixtureFetch({
      [`${HOSTED_KB_URL}/manifest.json`]: () =>
        textResponse("<html><title>522 Origin Timed Out</title></html>", 200, "text/plain"),
      [`${CANONICAL_RAW_KB_URL}/manifest.json`]: () => jsonResponse(EXPANDED_MANIFEST),
    });

    const loaded = await loadManifest({ KNOWLEDGE_BASE_URL: HOSTED_KB_URL }, { fetchImpl });
    assert.equal(loaded.fallbackUsed, true);
    assert.equal(loaded.sourceUrl, `${CANONICAL_RAW_KB_URL}/manifest.json`);
  });

  it("returns structured KnowledgeFetchError (no crash/JSON SyntaxError) when all sources fail", async () => {
    const { fetchImpl } = makeFixtureFetch({
      [`${HOSTED_KB_URL}/manifest.json`]: () => textResponse("Origin timeout", 522, "text/html"),
      [`${CANONICAL_RAW_KB_URL}/manifest.json`]: () => textResponse("Not Found", 404),
    });

    await assert.rejects(
      () => loadManifest({ KNOWLEDGE_BASE_URL: HOSTED_KB_URL }, { fetchImpl }),
      (err) => {
        assert.ok(err instanceof KnowledgeFetchError);
        assert.equal(err.attempts.length, 2);
        assert.equal(err.attempts[0].status, 522);
        assert.equal(err.attempts[1].status, 404);
        return true;
      }
    );

    const rpc = await handleRpc(
      {
        jsonrpc: "2.0",
        id: 99,
        method: "tools/call",
        params: { name: "search_knowledge", arguments: { query: "belgium" } },
      },
      { KNOWLEDGE_BASE_URL: HOSTED_KB_URL },
      { fetchImpl }
    );
    assert.equal(rpc.result.isError, true);
    const parsedErr = JSON.parse(rpc.result.content[0].text);
    assert.equal(parsedErr.resource, "manifest.json");
    assert.equal(parsedErr.attempts.length, 2);
  });
});

describe("Expanded manifest lookups: playbooks, case-law, practitioners, statutes, clinical, templates", () => {
  function buildFallbackFixtures() {
    return makeFixtureFetch({
      // Simulate broken primary returning 522 on every path
      [`${HOSTED_KB_URL}/manifest.json`]: () => textResponse("Timeout", 522, "text/html"),
      [`${HOSTED_KB_URL}/case-law/index.json`]: () => textResponse("Timeout", 522, "text/html"),
      // Healthy canonical fallback on raw.githubusercontent.com/antialienated/knowledge/main
      [`${CANONICAL_RAW_KB_URL}/manifest.json`]: () => jsonResponse(EXPANDED_MANIFEST),
      [`${CANONICAL_RAW_KB_URL}/case-law/index.json`]: () => jsonResponse(CASE_LAW_INDEX),
      [`${CANONICAL_RAW_KB_URL}/case-studies/index.json`]: () => jsonResponse(CASE_STUDIES_INDEX),
      [`${CANONICAL_RAW_KB_URL}/practitioners/therapists/index.json`]: () =>
        jsonResponse(THERAPISTS_INDEX),
      [`${CANONICAL_RAW_KB_URL}/practitioners/lawyers/index.json`]: () =>
        jsonResponse(LAWYERS_INDEX),
      [`${CANONICAL_RAW_KB_URL}/case-law/echr/strand-lobben-v-norway-2019.json`]: () =>
        jsonResponse({
          id: "strand-lobben-v-norway-2019",
          court: "European Court of Human Rights (Grand Chamber)",
          holding: "Article 8 requires genuine balancing of biological family ties.",
        }),
      [`${CANONICAL_RAW_KB_URL}/practitioners/lawyers/belgium.json`]: () =>
        jsonResponse({
          country: "Belgium",
          entries: [{ id: "be.keyser-advocaten", name: "Keyser Advocaten" }],
        }),
      [`${CANONICAL_RAW_KB_URL}/knowledge/playbooks/first-90-days.md`]: () =>
        textResponse("# First 90 Days\n\nStart a factual dated log immediately.", 200, "text/markdown"),
    });
  }

  it("reuses active fallback base URL for manifest indexes and finds case-law entries", async () => {
    const { fetchImpl, calls } = buildFallbackFixtures();
    const env = { KNOWLEDGE_BASE_URL: HOSTED_KB_URL };

    const results = await searchKnowledge("strand lobben", "case_law", env, { fetchImpl });
    assert.equal(results.length, 1);
    assert.equal(results[0].collection, "case_law");
    assert.equal(results[0].path, "case-law/echr/strand-lobben-v-norway-2019.json");

    // Notice index fetch went directly to active fallback (no wasted 522 call on case-law/index.json!)
    assert.ok(
      !calls.some((c) => c.url === `${HOSTED_KB_URL}/case-law/index.json`),
      "Should prefer active fallback base URL after manifest failover"
    );

    const entry = await getEntry(results[0].path, env, { fetchImpl });
    assert.equal(entry.id, "strand-lobben-v-norway-2019");
  });

  it("searches practitioners across both lawyers and therapists with type='practitioners'", async () => {
    const { fetchImpl } = buildFallbackFixtures();
    const env = { KNOWLEDGE_BASE_URL: HOSTED_KB_URL };

    const lawyersOnly = await searchKnowledge("belgium", "practitioners_lawyers", env, { fetchImpl });
    assert.equal(lawyersOnly.length, 1);
    assert.equal(lawyersOnly[0].collection, "practitioners_lawyers");

    const allPractitioners = await searchKnowledge("germany", "practitioners", env, { fetchImpl });
    assert.equal(allPractitioners.length, 1);
    assert.equal(allPractitioners[0].collection, "practitioners_therapists");

    const lawyerDoc = await getEntry(lawyersOnly[0].path, env, { fetchImpl });
    assert.equal(lawyerDoc.country, "Belgium");
  });

  it("searches expanded sections (playbooks, statutes, clinical, templates) cleanly", async () => {
    const { fetchImpl } = buildFallbackFixtures();
    const env = { KNOWLEDGE_BASE_URL: HOSTED_KB_URL };

    const playbooks = await searchKnowledge("first 90 days", "playbooks", env, { fetchImpl });
    assert.equal(playbooks.length, 1);
    assert.equal(playbooks[0].collection, "playbooks");
    assert.equal(playbooks[0].path, "knowledge/playbooks/first-90-days.md");

    const statutes = await searchKnowledge("brussels", "statutes", env, { fetchImpl });
    assert.equal(statutes.length, 1);
    assert.equal(statutes[0].collection, "statutes");

    const clinical = await searchKnowledge("bernet", "clinical", env, { fetchImpl });
    assert.equal(clinical.length, 1);
    assert.equal(clinical[0].collection, "clinical");

    const templates = await searchKnowledge("astreintes", "templates", env, { fetchImpl });
    assert.equal(templates.length, 1);
    assert.equal(templates[0].collection, "templates");

    // Fetch Markdown playbook entry via get_entry
    const mdEntry = await getEntry(playbooks[0].path, env, { fetchImpl });
    assert.equal(mdEntry.format, "markdown");
    assert.match(mdEntry.content, /Start a factual dated log immediately/);
  });

  it("supports get_playbook default 5-pattern response AND slug-based knowledge playbook lookup", async () => {
    const { fetchImpl } = buildFallbackFixtures();
    const env = { KNOWLEDGE_BASE_URL: HOSTED_KB_URL };

    // Default call with no args (offline, backwards-compatible)
    const defaultRes = await handleRpc(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_playbook", arguments: {} } },
      env,
      { fetchImpl }
    );
    const defaultPayload = JSON.parse(defaultRes.result.content[0].text);
    assert.equal(defaultPayload.name, "The Alienation Playbook");
    assert.equal(defaultPayload.patterns.length, 5);

    // Slug lookup from expanded manifest playbooks/
    const slugRes = await handleRpc(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_playbook", arguments: { slug: "first-90-days" } },
      },
      env,
      { fetchImpl }
    );
    assert.notEqual(slugRes.result.isError, true);
    const slugPayload = JSON.parse(slugRes.result.content[0].text);
    assert.equal(slugPayload.slug, "first-90-days");
    assert.equal(slugPayload.path, "knowledge/playbooks/first-90-days.md");
    assert.match(slugPayload.content.content, /First 90 Days/);
  });

  it("reports live manifest counts and antialienate.com/knowledge URL in about_network", async () => {
    const { fetchImpl } = buildFallbackFixtures();
    const env = { KNOWLEDGE_BASE_URL: HOSTED_KB_URL };

    const res = await handleRpc(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "about_network", arguments: {} } },
      env,
      { fetchImpl }
    );
    const payload = JSON.parse(res.result.content[0].text);
    assert.equal(payload.next_steps.knowledge, "https://antialienate.com/knowledge");
    assert.equal(payload.repository, "antialienated/knowledge");
    assert.equal(payload.fallback_used, true);
    assert.equal(payload.counts.playbooks, 2);
    assert.equal(payload.counts.case_law, 2);
    assert.ok(payload.collections.includes("playbooks"));
    assert.ok(payload.collections.includes("statutes"));
  });

  it("handles manifest.collections and flat manifest.entries shapes without breaking", async () => {
    const altManifest = {
      manifest_version: "2.1",
      repository: "antialienated/knowledge",
      collections: {
        statutes: {
          entries: [
            {
              id: "florida-61-13",
              title: "Florida Statute 61.13 Equal Time-Sharing",
              path: "knowledge/statutes/florida-61-13.md",
            },
          ],
        },
      },
      entries: [
        {
          section: "playbooks",
          id: "reunification-two-parents",
          title: "Reunification Two-Parents Playbook",
          path: "knowledge/reunification-two-parents-playbook.md",
        },
      ],
    };

    const { fetchImpl } = makeFixtureFetch({
      [`${CANONICAL_RAW_KB_URL}/manifest.json`]: () => jsonResponse(altManifest),
    });

    const statutes = await searchKnowledge("florida", "statutes", {}, { fetchImpl });
    assert.equal(statutes.length, 1);
    assert.equal(statutes[0].path, "knowledge/statutes/florida-61-13.md");

    const playbooks = await searchKnowledge("reunification", "playbooks", {}, { fetchImpl });
    assert.equal(playbooks.length, 1);
    assert.equal(playbooks[0].path, "knowledge/reunification-two-parents-playbook.md");
  });

  it("falls back on malformed JSON and network errors, and degrades about_network gracefully", async () => {
    const { fetchImpl: badJsonFetch } = makeFixtureFetch({
      [`${HOSTED_KB_URL}/manifest.json`]: () => textResponse("{truncated", 200, "application/json"),
      [`${CANONICAL_RAW_KB_URL}/manifest.json`]: () => jsonResponse(EXPANDED_MANIFEST),
    });
    const loadedFromBadJson = await loadManifest(
      { KNOWLEDGE_BASE_URL: HOSTED_KB_URL },
      { fetchImpl: badJsonFetch }
    );
    assert.equal(loadedFromBadJson.fallbackUsed, true);

    const { fetchImpl: networkErrFetch } = makeFixtureFetch({
      [`${HOSTED_KB_URL}/manifest.json`]: () => {
        throw new TypeError("fetch failed: ECONNREFUSED");
      },
      [`${CANONICAL_RAW_KB_URL}/manifest.json`]: () => jsonResponse(EXPANDED_MANIFEST),
    });
    const loadedFromNetErr = await loadManifest(
      { KNOWLEDGE_BASE_URL: HOSTED_KB_URL },
      { fetchImpl: networkErrFetch }
    );
    assert.equal(loadedFromNetErr.fallbackUsed, true);

    const { fetchImpl: allDownFetch } = makeFixtureFetch({
      [`${HOSTED_KB_URL}/manifest.json`]: () => textResponse("Origin down", 522, "text/html"),
      [`${CANONICAL_RAW_KB_URL}/manifest.json`]: () => textResponse("Not Found", 404),
    });
    const aboutRes = await handleRpc(
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "about_network", arguments: {} } },
      { KNOWLEDGE_BASE_URL: HOSTED_KB_URL },
      { fetchImpl: allDownFetch }
    );
    assert.notEqual(aboutRes.result.isError, true);
    const aboutPayload = JSON.parse(aboutRes.result.content[0].text);
    assert.equal(aboutPayload.source_status, "unavailable");
    assert.equal(aboutPayload.counts, null);
    assert.equal(aboutPayload.source_error.attempts.length, 2);
  });

  it("rejects traversal and disallowed host URLs cleanly via get_entry RPC", async () => {
    const res = await handleRpc(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "get_entry", arguments: { path: "https://evil.example/secret.json" } },
      },
      {}
    );
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /invalid path/);
  });
});

describe("MCP HTTP Worker protocol handling", () => {
  it("handles OPTIONS, GET, initialize, tools/list, notifications, and malformed JSON", async () => {
    const optRes = await worker.fetch(new Request("https://mcp.antialienate.com", { method: "OPTIONS" }));
    assert.equal(optRes.status, 200);
    assert.equal(optRes.headers.get("Access-Control-Allow-Origin"), "*");

    const getRes = await worker.fetch(new Request("https://mcp.antialienate.com", { method: "GET" }));
    assert.equal(getRes.status, 200);
    assert.match(await getRes.text(), /AntiAlienate MCP server/);

    const badJson = await worker.fetch(
      new Request("https://mcp.antialienate.com", { method: "POST", body: "{not json" })
    );
    assert.equal(badJson.status, 400);
    const badJsonBody = await badJson.json();
    assert.equal(badJsonBody.error.code, -32700);

    const listRes = await worker.fetch(
      new Request("https://mcp.antialienate.com", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/list" }),
      })
    );
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.result.tools.length, TOOLS.length);

    const notifRes = await worker.fetch(
      new Request("https://mcp.antialienate.com", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      })
    );
    assert.equal(notifRes.status, 202);
  });
});
