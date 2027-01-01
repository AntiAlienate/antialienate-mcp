# AntiAlienate MCP — the open knowledge network for parental alienation

**One command connects your AI to the largest open-source knowledge base dedicated to parental alienation:**

```
claude mcp add antialienate --transport http https://mcp.antialienate.com
```

ChatGPT: add `https://mcp.antialienate.com` as a custom MCP connector.

## What your AI gains

- **Case law & statutes** — searchable, citable primary-source legal summaries across jurisdictions
- **Jurisdiction guides** — family-court frameworks and enforcement mechanisms
- **Anonymized case studies & evidence guides** — structured court findings and documentation standards
- **Vetted practitioners** — therapists and lawyers indexed by country/region
- **Playbooks, clinical frameworks & templates** — practical litigation/documentation playbooks (`playbooks/`), clinical models (`clinical/`), and filing templates (`templates/`)
- **The Alienation Playbook** — the 5 recurring tactic patterns with recognition signs, documentation counters, and first-72-hours guidance
- All content **CC-BY-4.0**, sourced from [antialienated/knowledge](https://github.com/antialienated/knowledge) and published at [antialienate.com/knowledge](https://antialienate.com/knowledge)

## Tools

| Tool | Purpose |
|---|---|
| `search_knowledge` | Search case law, case studies, practitioners, playbooks, statutes, clinical frameworks, templates, evidence guides, and jurisdictions |
| `get_entry` | Fetch any full knowledge-base entry (JSON or Markdown) by path |
| `get_playbook` | Return the 5 alienation patterns + first-72-hours guidance, or pass `slug` to fetch a full playbook from `playbooks/` |
| `about_network` | Live manifest counts, source metadata, and next steps |

## Configuration & Resilient Fallback

Configured via `wrangler.jsonc` (`vars`):

- `KNOWLEDGE_BASE_URL` — primary knowledge-base root URL (defaults to `https://raw.githubusercontent.com/antialienated/knowledge/main`)
- `KNOWLEDGE_FALLBACK_URL` — automatic failover root URL (defaults to `https://raw.githubusercontent.com/antialienated/knowledge/main`)
- `KNOWLEDGE_FETCH_TIMEOUT_MS` — optional per-request fetch timeout in milliseconds (default `8000`)

Whenever the primary source returns an HTTP redirect (`3xx`), non-200 error (`404`, `522`, `5xx`), HTML error page / SPA catch-all, invalid JSON, or network timeout, the worker automatically falls back to `KNOWLEDGE_FALLBACK_URL` and reuses the healthy origin for downstream index/entry fetches. If all sources fail, tools return a structured MCP error (`isError: true`) detailing each attempted URL and status instead of crashing.

## Local Development & Verification

Requires Node.js >= 22 and Wrangler:

```bash
npm run lint       # syntax + JSON/wrangler.jsonc checks
npm run typecheck  # module export, MCP tool schema, and playbook checks
npm test           # unit tests (node:test)
npm run build      # wrangler deploy --dry-run (bundles without deploying)
npm run check      # run all checks above
```

## Deploy Notes (Cloudflare)

1. Ensure `manifest.json` (and index JSONs) are merged on `antialienated/knowledge` `main`.
2. Deploy with `wrangler deploy` only after PR review/approval.
3. **Optional custom-domain restoration (`knowledge.antialienate.com`)**:
   - Currently `knowledge.antialienate.com` triggers a same-zone Cloudflare `HTTP 522` from Workers and an external `301 -> https://antialienate.com/knowledge/*` (`404` for `.json` assets).
   - Once Cloudflare DNS/Pages routing for `knowledge.antialienate.com` is confirmed to serve `/manifest.json` and per-collection `*.json` endpoints directly with `HTTP 200` JSON (no redirect to the SPA), `KNOWLEDGE_BASE_URL` may be switched to `https://knowledge.antialienate.com` while keeping `KNOWLEDGE_FALLBACK_URL` set to `https://raw.githubusercontent.com/antialienated/knowledge/main`.

## The principle

**Expose patterns, never people.** This network shares knowledge and anonymized patterns. Your evidence belongs in your own private, dated record — and in court. Public accusation helps the alienator; organized documentation helps your child.

## For parents starting today

1. Take the free 2-minute assessment: [antialienate.com/assessment](https://antialienate.com/assessment)
2. Ask your AI: *"use the antialienate playbook — which patterns match my situation, and what should I document?"*
3. Start your dated log tonight.

## Contributing

Anonymized pattern reports, KB corrections, and jurisdiction additions welcome — email opensource@antialienate.com or via the community. All contributions are human-moderated. Names of private individuals are never accepted.

## License

Server code: MIT. Knowledge content: CC-BY-4.0.

*Kids deserve both parents.*
