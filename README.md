# refhub api

> // netlify_functions backend for refhub.io

versioned `/api/v1` backend for api-key access to refhub vaults. single function entrypoint dispatched by path segment. reads and writes the existing refhub data model directly — no parallel store.

---

## // routes

### public — no token

```
GET    /api/v1/routes                   ← the route list: method, path, auth, scope, deprecation
GET    /api/v1/openapi.json             ← the API described as OpenAPI 3.1: every route's input and output schemas
```

### management routes — supabase session jwt

These routes are for the logged-in refhub frontend and reject `rhk_...` API keys.

```
GET    /api/v1/keys
POST   /api/v1/keys
PATCH  /api/v1/keys/:keyId              ← rename or describe; scopes, expiry and vault limits never change
POST   /api/v1/keys/:keyId/revoke
DELETE /api/v1/keys/:keyId

GET    /api/v1/oauth/requests/:requestId         ← the consent page: a chat app's sign-in request
POST   /api/v1/oauth/requests/:requestId/approve ← { scopes, vault_ids }: the app gets an API key with these
POST   /api/v1/oauth/requests/:requestId/deny

GET    /api/v1/provider-keys            ← your own semantic scholar / openalex keys, and llm keys for bibbi
POST   /api/v1/provider-keys/:provider
DELETE /api/v1/provider-keys/:provider

POST   /api/v1/semantic-scholar/*    ← discovery: also takes a session (see the data routes)

GET    /api/v1/bibbi/settings           ← bibbi, refhub's research assistant (docs/API_USAGE.md#bibbi)
PUT    /api/v1/bibbi/settings
GET    /api/v1/bibbi/models?provider=
GET    /api/v1/bibbi/conversations
POST   /api/v1/bibbi/conversations
GET    /api/v1/bibbi/conversations/:id
PATCH  /api/v1/bibbi/conversations/:id
DELETE /api/v1/bibbi/conversations/:id
GET    /api/v1/bibbi/conversations/:id/export?format=markdown|json
POST   /api/v1/bibbi/conversations/:id/tool-calls/:callId
POST   /api/v1/bibbi/proposals/:id/approve
POST   /api/v1/bibbi/proposals/:id/reject
POST   /api/v1/bibbi/conversations/:id/proposals/approve
POST   /bibbi/turn                      ← streaming relay (functions/bibbi-turn.mjs), NDJSON

GET    /api/v1/google-drive
POST   /api/v1/google-drive/connect
POST   /api/v1/google-drive/folder
DELETE /api/v1/google-drive
GET    /api/v1/google-drive/callback  ← oauth callback, no bearer token
POST   /api/v1/google-drive/vaults/:vaultId/items/:itemId/pdf
POST   /api/v1/google-drive/vaults/:vaultId/items/:itemId/pdf/session
POST   /api/v1/google-drive/vaults/:vaultId/items/:itemId/pdf/complete
POST   /api/v1/publications/:publicationId/pdf/session
POST   /api/v1/publications/:publicationId/pdf/complete

GET    /api/v1/audit
```

### data routes — `rhk_...` api key

```
POST   /mcp                                         ← the MCP server for AI apps (see // mcp below); api key, or oauth from chat apps
GET    /.well-known/oauth-protected-resource        ← oauth discovery for /mcp (see // mcp below)
GET    /.well-known/oauth-authorization-server
GET    /.well-known/openai-apps-challenge           ← openai's domain check for the chatgpt plugin (REFHUB_OPENAI_APPS_CHALLENGE)
POST   /oauth/register                              ← chat apps register themselves
GET    /oauth/authorize                             ← sends the browser to refhub.io's consent page
POST   /oauth/token                                 ← the code and pkce verifier for an api key
GET    /api/v1/vaults
POST   /api/v1/vaults
GET    /api/v1/vaults/:vaultId
PATCH  /api/v1/vaults/:vaultId
DELETE /api/v1/vaults/:vaultId
POST   /api/v1/vaults/:vaultId/archive
PATCH  /api/v1/vaults/:vaultId/visibility
GET    /api/v1/vaults/:vaultId/shares
POST   /api/v1/vaults/:vaultId/shares
PATCH  /api/v1/vaults/:vaultId/shares/:shareId
DELETE /api/v1/vaults/:vaultId/shares/:shareId
GET    /api/v1/vaults/:vaultId/items
POST   /api/v1/vaults/:vaultId/items
GET    /api/v1/vaults/:vaultId/items/:itemId
PATCH  /api/v1/vaults/:vaultId/items/state         ← star and reading status in bulk
PATCH  /api/v1/vaults/:vaultId/items/:itemId
DELETE /api/v1/vaults/:vaultId/items/:itemId
POST   /api/v1/vaults/:vaultId/items/upsert
POST   /api/v1/vaults/:vaultId/items/import-preview
POST   /api/v1/vaults/:vaultId/items/:itemId/pdf
POST   /api/v1/vaults/:vaultId/items/:itemId/pdf/session
POST   /api/v1/vaults/:vaultId/items/:itemId/pdf/complete
GET    /api/v1/vaults/:vaultId/items/:itemId/pdf/content
GET    /api/v1/vaults/:vaultId/items/:itemId/pdf/outline   ← the stored PDF's sections and pages
GET    /api/v1/vaults/:vaultId/items/:itemId/pdf/text      ← part of its text, by section or pages
GET    /api/v1/vaults/:vaultId/items/:itemId/references    ← the papers it cites, from Semantic Scholar
GET    /api/v1/vaults/:vaultId/tags
POST   /api/v1/vaults/:vaultId/tags
PATCH  /api/v1/vaults/:vaultId/tags/:tagId
DELETE /api/v1/vaults/:vaultId/tags/:tagId
POST   /api/v1/vaults/:vaultId/tags/attach
POST   /api/v1/vaults/:vaultId/tags/detach
POST   /api/v1/vaults/:vaultId/tags/apply
GET    /api/v1/vaults/:vaultId/sections
POST   /api/v1/vaults/:vaultId/sections
POST   /api/v1/vaults/:vaultId/sections/arrange
PATCH  /api/v1/vaults/:vaultId/sections/:sectionId
DELETE /api/v1/vaults/:vaultId/sections/:sectionId
GET    /api/v1/vaults/:vaultId/relations
POST   /api/v1/vaults/:vaultId/relations
PATCH  /api/v1/vaults/:vaultId/relations/:relationId
DELETE /api/v1/vaults/:vaultId/relations/:relationId
POST   /api/v1/vaults/:vaultId/import/doi
POST   /api/v1/vaults/:vaultId/import/bibtex
POST   /api/v1/vaults/:vaultId/import/url
GET    /api/v1/search                   ← all papers you can read (a vault-limited key: its vaults)
GET    /api/v1/vaults/:vaultId/search
POST   /api/v1/vaults/:vaultId/expand                ← cascading citation expansion: one source per call (references | citing | similar), ≤ 50 seeds; owners only
GET    /api/v1/vaults/:vaultId/stats
GET    /api/v1/vaults/:vaultId/changes
GET    /api/v1/vaults/:vaultId/export
GET    /api/v1/vaults/:vaultId/audit
GET    /api/v1/inbox
POST   /api/v1/inbox
POST   /api/v1/inbox/:itemId/accept
POST   /api/v1/inbox/:itemId/reject
POST   /api/v1/inbox/:itemId/merge
POST   /api/v1/inbox/:itemId/postpone
DELETE /api/v1/inbox/:itemId
GET    /api/v1/extension/google-drive-status
POST   /api/v1/pdf-metadata
POST   /api/v1/semantic-scholar/recommendations   ← discovery; these also take a session
POST   /api/v1/semantic-scholar/related
POST   /api/v1/semantic-scholar/references
POST   /api/v1/semantic-scholar/citations
POST   /api/v1/semantic-scholar/cited-by
POST   /api/v1/semantic-scholar/lookup
POST   /api/v1/semantic-scholar/doi-metadata
POST   /api/v1/semantic-scholar/search
```

`tests/readme-routes.test.js` fails when this list and the router disagree.

---

## // mcp: refhub in AI apps

`POST https://refhub-api.netlify.app/mcp` is a remote MCP server (Streamable HTTP, stateless): refhub's 34 agent tools (`src/tools/`) for AI apps. Auth is a refhub API key (`Authorization: Bearer rhk_…`). Its scopes decide which tools are listed, and a vault-limited key reaches only its vaults. Add `?tools=read` to the address to serve read tools only.

- **Every tool call is a real API request** with the key (`src/tools/execute.js` → `handler`): scopes, vault limits, input checks, RLS, the rate limit and the audit log all apply. Audit entries note `via: "mcp"`, the client and the tool.
- **Asking first:** permanent or exposing actions refuse until called again with `confirm: true`. That covers removing papers, deleting a tag, a relation or a share, rejecting, merging or deleting an inbox item, removing sections, making a vault public or protected, letting people a vault is shared with use bibbi in it, sharing a vault, and making someone an editor. Arguments are checked against each tool's input first.
- **Never tools:** deleting or archiving a vault (web app and CLI only). Every route's place is listed in `NOT_TOOLS` and in the OpenAPI description (`x-refhub-tools` / `x-refhub-not-a-tool`).
- **Results:** capped at 50 000 characters, with paging pointers. `export_vault` returns only small vaults whole.
- **bibbi's tools are a subset** of the same registry (`src/tools/registry.js`), with bibbi's own wording (pinned by `tests/bibbi-tool-definitions.test.js`).
- **Resources** (`src/mcp/resources.js`): `refhub://vaults`, each vault (`refhub://vaults/{vault_id}`: its details, tags and up to 500 papers in short form, read 100 a page) and a paper (`refhub://vaults/{vault_id}/papers/{item_id}`), for an app to list and attach (Claude Code's `@` mentions, Claude Desktop's attach menu). They're read through the same tools as calls, so the key's scopes and vault limits apply; audit entries name the resource.
- **Prompts** (`src/mcp/prompts.js`), started by the person (slash commands in Claude): `summarize_vault`, `find_gaps`, `related_work`, `tidy_vault` and `triage_inbox`. Each takes a vault by name (completed as you type) or id, attaches it, and carries the guardrails; the two that change things ask first. A prompt is listed only for a key with every tool it needs.

Connecting (a key from the web app's API keys page):

```bash
# Claude Code
claude mcp add --transport http refhub https://refhub-api.netlify.app/mcp --header "Authorization: Bearer rhk_…"
```

```json
// Claude Desktop (claude_desktop_config.json), through the mcp-remote bridge
{ "mcpServers": { "refhub": { "command": "npx", "args": ["mcp-remote", "https://refhub-api.netlify.app/mcp", "--header", "Authorization:${REFHUB_AUTH}"], "env": { "REFHUB_AUTH": "Bearer rhk_…" } } } }
```

```json
// Cursor (.cursor/mcp.json)
{ "mcpServers": { "refhub": { "url": "https://refhub-api.netlify.app/mcp", "headers": { "Authorization": "Bearer rhk_…" } } } }
```

**Chat websites sign in with OAuth** (claude.ai custom connectors, ChatGPT connectors, and any client that does MCP authorization). Add `https://refhub-api.netlify.app/mcp` as a connector with no key. The app finds refhub's OAuth server from `/mcp`'s 401, registers itself and sends you to refhub.io to choose what it may do: read only, or read and write, optionally managing vaults, on every vault or chosen ones. Approving gives the app **an API key** with exactly that (listed in the web app under connected apps; revoking it disconnects the app). The app never holds a Supabase token.

- **Discovery:** `GET /.well-known/oauth-protected-resource` (also `…/mcp`) and `GET /.well-known/oauth-authorization-server` (RFC 9728, RFC 8414). They name the deploy's own address (`REFHUB_API_BASE_URL`, else Netlify's `URL`), never the request's Host.
- **`POST /oauth/register`:** dynamic client registration (RFC 7591), public clients only: 1 to 10 redirect addresses, https or http on localhost, matched exactly later.
- **`GET /oauth/authorize`:** the code flow with **PKCE S256 required**. Any mistake gets an error page, never a redirect (registration is open, so an app's redirect is unverified). Otherwise the sign-in is stored for 10 minutes and the browser goes to `refhub.io/oauth/consent`.
- **`POST /oauth/token`:** the code with the PKCE verifier, form or JSON. A code works once, is stored only as a hash and lasts 10 minutes. The access token is the new key's secret; no refresh token, it lasts until revoked. Approving the same app again replaces its key.
- **Limits per IP:** registration 10, authorize 30, token 30 a minute. They refuse even in `log` mode; only `off` disables them. Bodies are capped at 16 KB.
- **Names aren't trusted:** the consent page marks an app verified only by its return host (claude.ai, chatgpt.com); keys are labelled with the host.
- **The consent page's routes** (`/api/v1/oauth/requests/…`) take a signed-in session, never a key.

## // structure

```
.netlify/
  functions/
    api-v1.js          ← the netlify function: web Request → handler event → Response
    pdf-content.mjs    ← streams a drive pdf for a signed download link
  src/
    handler.js         ← authenticates, routes and maps errors for every /api/v1 request
    router.js          ← the route table: method, path, scope, rls or service role
    auth.js            ← api-key parsing, hashing, verification, scope checks
    config.js          ← required env vars and runtime knobs
    export.js          ← json and bibtex export helpers
    http.js            ← shared http/error/json helpers
    google-drive.js    ← google oauth, drive folder, pdf upload helpers
    semantic-scholar.js← semantic scholar proxy normalization/helpers
    bibtex.js          ← bibtex parsing/serialization helpers
    routes/            ← vaults/items/tags/relations/search/import/audit handlers
  netlify.toml         ← function settings
  package.json
```

all `/api/v1/*` traffic goes to the `api-v1` function, at the paths in its `config` (Netlify's current function format, refhub-io/.netlify#68). `functions/api-v1.js` converts the web `Request` to the event `src/handler.js` reads, and its result back to a `Response`.

---

## // auth

two modes — never mix them.

**api key** (all data routes):
```
Authorization: Bearer rhk_<publicId>_<secret>
X-API-Key: rhk_<publicId>_<secret>
```

**session jwt** (management routes only):
```
Authorization: Bearer <supabase-session-jwt>
```

sending an api key to a management route returns `401 refhub_api_key_not_supported`.

key storage rules:
- only `key_hash` is stored — plaintext key material is never reconstructed
- `key_prefix` stores `rhk_<publicId>` for lookup
- `scopes` is a text array
- optional vault restrictions live in `api_key_vaults`
- `last_used_at` updated best-effort
- request outcomes written best-effort to `api_request_audit_logs`

---

## // scopes

| scope | grants |
|---|---|
| `vaults:read` | list/read vaults, search, stats, changes, audit |
| `vaults:write` | add/update/delete items, tags, relations, import |
| `vaults:export` | export vault as json or bibtex |
| `vaults:admin` | create/update/delete vaults, visibility, shares |

---

## // env vars

required:

```
SUPABASE_URL
SUPABASE_SERVICE_ROLE_KEY
REFHUB_API_KEY_PEPPER          ← used when hashing presented keys before comparison
```

optional:

```
SEMANTIC_SCHOLAR_API_KEY       ← recommended for stable upstream rate limits
SEMANTIC_SCHOLAR_RATE_LIMIT_MAX_REQUESTS ← cap on the shared semantic scholar key, across all users, defaults to 60
SEMANTIC_SCHOLAR_MIN_INTERVAL_MS ← spacing of calls on the shared semantic scholar key, across all users (take_semantic_scholar_slot), defaults to 1100
SEMANTIC_SCHOLAR_MAX_SLOT_WAIT_MS ← the longest a call waits for its slot before it's refused with the wait, defaults to 2000
SEMANTIC_SCHOLAR_RATE_LIMIT_WINDOW_MS    ← rate-limit window, defaults to 60000
SEMANTIC_SCHOLAR_TIMEOUT_MS              ← upstream timeout, defaults to 8000
REFHUB_API_MAX_BULK_ITEMS      ← defaults to 50
REFHUB_API_MAX_BODY_BYTES      ← defaults to 52428800
REFHUB_APP_BASE_URL            ← the web app's address, for the oauth consent page and drive's return; defaults to the first allowed origin
REFHUB_OPENAI_APPS_CHALLENGE   ← the token openai's plugin form gives for domain verification, served at /.well-known/openai-apps-challenge
REFHUB_API_BASE_URL            ← the API's public address in oauth documents; defaults to netlify's URL, then the request's
REFHUB_API_ALLOWED_ORIGINS     ← comma-separated browser origins; defaults to https://refhub.io plus localhost dev ports 3000, 5173, 8080, and 8081
REFHUB_API_AUDIT_DISABLED      ← defaults to false
REFHUB_API_RATE_LIMIT_MODE     ← per-key/per-user limits (#70): log (default: count and log, refuse nothing), enforce, or off
REFHUB_API_RATE_LIMIT_READ     ← GETs per window, defaults to 600
REFHUB_API_RATE_LIMIT_WRITE    ← other writes per window, defaults to 120
REFHUB_API_RATE_LIMIT_HEAVY    ← imports, exports, upserts and pdf transfers per window, defaults to 20
REFHUB_API_RATE_LIMIT_WINDOW_MS ← defaults to 60000
SUPABASE_PUBLISHABLE_KEY       ← with SUPABASE_JWT_SIGNING_KEY: read routes query as the key's owner, under RLS
SUPABASE_JWT_SIGNING_KEY       ← the private ES256 JWK imported into Supabase as its current signing key (secret)
```

google drive (only when using drive storage flow):

```
GOOGLE_DRIVE_CLIENT_ID
GOOGLE_DRIVE_CLIENT_SECRET
GOOGLE_DRIVE_REDIRECT_URI
GOOGLE_DRIVE_STATE_SECRET
GOOGLE_DRIVE_TOKEN_SECRET
GOOGLE_DRIVE_FOLDER_NAME       ← defaults to "refhub"
GOOGLE_DRIVE_MAX_UPLOAD_BYTES  ← defaults to 26214400
```

users' own semantic scholar / openalex keys (optional; the feature is off without it):

```
PROVIDER_KEY_SECRET            ← encrypts the keys users save; changing it makes every saved key unreadable (they fall back to the shared keys until re-saved)
BIBBI_LLM_BASE_URL_OVERRIDE    ← local integration tests only: points every bibbi llm provider at one base url (a fake provider). takes effect only when SUPABASE_URL and the override are both local addresses, so it can't apply in production
BIBBI_TURN_DEADLINE_MS         ← how long a bibbi turn may stream before it stops itself (default 50000); keep it under the site's function limit
```

for local dev, the backend loads from `.env.local` then `.env` before `process.env`.

---

## // data model

reads and writes existing tables — no parallel api store:

```
vaults
vault_shares
vault_publications
publications
tags
publication_tags
publication_relations
vault_sections
```

write flow for new items:
1. insert canonical row in `publications`
2. insert vault-specific copy in `vault_publications`
3. attach `publication_tags` against `vault_publication_id`

---

## // security

the function uses the supabase service-role key — rls is not the primary enforcement layer for this path. access control is enforced in-function by:

- api-key hash verification
- scope checks
- explicit vault restriction checks via `api_key_vaults`
- owner/share permission checks before read, write, or export

if this backend moves away from the service-role key, keep these checks and validate rls separately.

---

## // endpoint contracts

### input, errors and responses

every route checks its input against its schema before the handler runs (the schemas are in `src/schemas/`, published at `GET /api/v1/openapi.json`):

- a field the route doesn't take answers `400 unknown_field`, naming it in `error.details.fields` (e.g. `body.items.0.titel`); reads ignore query params they don't know
- a malformed id in the path answers its own code: `invalid_vault_id`, `invalid_item_id`, `invalid_tag_id`, …
- a value of the wrong type or out of range answers the route's code (`invalid_body`, `invalid_query`, `invalid_limit`, …) with `error.details.fields`: `[{ "field": "body.year", "problem": "must be integer,null" }]`. `year: "2024"` is refused, not converted
- a fetched object can always be sent back to its update route: the fields it can't change are accepted and ignored

every response carries every property its object has. papers, wherever a response has them (read, list, search, changes, the vault read, add, upsert, imports, inbox accept), carry `tag_ids` (`[]` when none), `drive_pdf_url` (`null` when none), `updated_by` and `detached_at`. `tests/complete-responses.test.js` pins each response's columns to the generated database schema.

### `GET /api/v1/keys`

auth: supabase session jwt. returns api keys owned by the authenticated user.

```json
{
  "data": [
    {
      "id": "uuid",
      "label": "research_sync_bot",
      "description": "local sync job",
      "key_prefix": "rhk_a1b2c3d4e5f6",
      "scopes": ["vaults:read"],
      "expires_at": null,
      "revoked_at": null,
      "last_used_at": null,
      "created_at": "2026-03-24T08:30:00Z",
      "owner_user_id": "uuid",
      "created_by": "uuid",
      "vault_ids": ["uuid"]
    }
  ],
  "meta": { "request_id": "uuid" }
}
```

### `POST /api/v1/keys`

auth: supabase session jwt.

```json
{
  "label": "research_sync_bot",
  "description": "local sync job",
  "scopes": ["vaults:read", "vaults:write"],
  "expires_at": "2026-06-22T08:30:00.000Z",
  "vault_ids": ["uuid"]
}
```

rules:
- `label` required
- `scopes` must be a non-empty subset of valid scopes, and include `vaults:read`: every key can read
- `expires_at` optional; must be a future iso-8601 timestamp when present
- `vault_ids` optional; every vault must be accessible to the authenticated user
- response returns plaintext key once as `secret` — only the hash is stored

### `PATCH /api/v1/keys/:keyId`

auth: supabase session jwt. renames a key or changes its description: `{ "label"?: "...", "description"?: "..." | null }`. a key's scopes, expiry and vault limits never change: a *different* `scopes`, `expires_at` or `vault_ids` answers `400 immutable_field`, naming them (make a new key). a fetched key sent back whole is fine: unchanged values and its read-only fields are accepted and ignored.

### `POST /api/v1/keys/:keyId/revoke`

auth: supabase session jwt. revokes a key owned by the authenticated user. record is soft-revoked via `revoked_at` — not deleted from storage.

### `DELETE /api/v1/keys/:keyId`

auth: supabase session jwt. permanently deletes a key owned by the authenticated user. deleting an active key removes the stored credential record, so it can no longer authenticate and no longer appears in key-management lists.

### `POST /api/v1/semantic-scholar/recommendations` · `…/references` · `…/citations`

auth: an api key (`vaults:read`) or a signed-in supabase session.

proxies semantic scholar server-side. applies lightweight per-user rate limiting; may return `429 rate_limit_exceeded`. upstream failures returned as sanitized errors.

```json
{ "paper_id": "DOI:10.1101/2020.02.20.958025", "limit": 10 }
```

- `paper_id` required — semantic scholar paper id or `DOI:<doi>`
- `limit` optional, `1`–`25`
- successful responses cached briefly in-process to reduce duplicate upstream calls

response shape (recommendations · references · citations):

```json
{
  "data": [
    {
      "paper_id": "52cdb6ed946dfed25113bd194d5e2bb843c66331",
      "external_ids": { "DOI": "10.1101/2020.11.04.367797" },
      "title": "example paper",
      "abstract": "...",
      "year": 2020,
      "venue": "bioRxiv",
      "url": "https://www.semanticscholar.org/paper/...",
      "citation_count": 42,
      "open_access_pdf_url": "https://...",
      "authors": [{ "author_id": "12345", "name": "example author" }]
    }
  ],
  "meta": { "request_id": "uuid", "paper_id": "DOI:10.1101/...", "limit": 10 }
}
```

`POST /api/v1/semantic-scholar/citations` — same request/response shape as references; returns papers citing the seed paper. `related` and `cited-by` are aliases of `recommendations` and `citations`.

### `POST /api/v1/semantic-scholar/lookup`

auth: an api key (`vaults:read`) or a signed-in supabase session.

resolves a DOI or title to a Semantic Scholar paper id. DOI lookups are normalized to `DOI:<doi>` locally; title lookups proxy Semantic Scholar paper search.

```json
{ "doi": "10.1145/3544548.3580907" }
```

```json
{ "title": "attention is all you need" }
```

response:

```json
{
  "data": { "paper_id": "DOI:10.1145/3544548.3580907" },
  "meta": { "request_id": "uuid", "query_type": "doi" }
}
```

### `POST /api/v1/semantic-scholar/search`

auth: an api key (`vaults:read`) or a signed-in supabase session.

server-side Semantic Scholar topic/paper search for empty-vault discovery. Uses Semantic Scholar `/graph/v1/paper/search/bulk` with compact paper fields and `citationCount:desc` sorting. Applies the same per-user Semantic Scholar rate limit, timeout, cache, stale-cache fallback on upstream 429, and sanitized error shape as the other Semantic Scholar routes.

```json
{ "query": "visual analytics provenance", "limit": 25 }
```

- `query` required, minimum 2 characters
- `limit` optional, `1`–`25`
- successful responses use the normalized paper shape shown above
- `SEMANTIC_SCHOLAR_API_KEY` is optional but recommended; unauthenticated Semantic Scholar traffic uses a shared public pool and can return upstream `429`

### `POST /api/v1/semantic-scholar/doi-metadata`

auth: an api key (`vaults:read`) or a signed-in supabase session.

resolves a DOI against CrossRef, then OpenAlex, then Semantic Scholar, and returns structured metadata, with `volume`, `issue` and `pages` when the provider has them; `meta.provider` says which answered. applies per-user rate limiting; may return `429 rate_limit_exceeded`. results cached briefly in-process.

```json
{ "doi": "10.1145/3544548.3580907" }
```

- `doi` required — a `https://doi.org/` or `doi:` prefix is stripped

```json
{
  "data": {
    "title": "example paper",
    "authors": ["author one", "author two"],
    "year": 2023,
    "journal": "CHI",
    "doi": "10.1145/3544548.3580907",
    "url": "https://doi.org/10.1145/3544548.3580907",
    "abstract": "...",
    "type": "inproceedings"
  },
  "meta": { "request_id": "uuid", "doi": "10.1145/3544548.3580907" }
}
```

`data` is `null` when no provider has the DOI. `type` is one of `article` · `inproceedings` · `book` · `thesis` · `report`.

### Google Drive routes

auth: supabase session jwt only unless noted.

- `GET /api/v1/google-drive` — linked status, folder status, folder id/name.
- `POST /api/v1/google-drive/connect` — returns a Google OAuth `authorization_url`; accepts optional `return_to`.
- `GET /api/v1/google-drive/callback` — OAuth callback target, no bearer token; redirects back to the configured refhub UI.
- `POST /api/v1/google-drive/folder` — ensure/recreate the managed Drive folder; `409 google_drive_not_linked` when the account has no Drive linked.
- `DELETE /api/v1/google-drive` — disconnect stored Drive credentials and best-effort revoke the refresh token.
- `GET /api/v1/extension/google-drive-status` — compact status shape for the browser extension/data route auth path.

### PDF metadata and upload routes

`POST /api/v1/pdf-metadata` accepts `{ "source_url": "https://...pdf" }` plus optional `cookie_header`/`referer`, fetches the PDF server-side, and returns best-effort DOI/title/authors/year/journal metadata. It returns empty metadata with a `fetch_skipped` note when the source PDF is not server-accessible instead of throwing a hard 500.

`POST /api/v1/vaults/:vaultId/items/:itemId/pdf` uploads or fetches a PDF for a vault item and stores it in linked Google Drive. Body must be JSON with `source_url` plus optional `cookie_header`/`referer` — the backend fetches the PDF server-side (e.g. using institutional-access cookies), so this is not subject to any client-payload size limit. **Raw `application/pdf` request bodies are no longer accepted on this route** — any client that already holds the PDF bytes locally must use the resumable session flow below instead, regardless of file size. A raw PDF/octet-stream body sent here returns `410 raw_pdf_upload_removed`.

`POST /api/v1/vaults/:vaultId/items/:itemId/pdf/session` creates a Google Drive resumable upload session — the **only** way to upload PDF bytes a client already holds locally, for any file size. The client PUTs the PDF bytes directly to the returned `upload_url`, then calls `/pdf/complete`. When used from browsers, the API forwards the validated request `Origin` to Google when creating the session so browser-direct PUTs receive matching Drive CORS headers. If `REFHUB_API_ALLOWED_ORIGINS` is set explicitly (including on any deployed Netlify site, which does not inherit the code defaults from a local `.env`), include every dev/frontend origin you use, e.g. `http://localhost:8080` (this repo's actual frontend dev port) or `http://localhost:8081`; arbitrary origins are not reflected.

`POST /api/v1/vaults/:vaultId/items/:itemId/pdf/complete` records a client-completed Drive upload. Body must include `file_id`; `web_view_link` and `source_url` are optional.

All upload routes on this page return the stored Drive link as `driveUrl` in their response `data` (previously `pdfUrl`) — renamed to stop colliding in name with the unrelated `pdf_url` publication field (the publisher-hosted link). Matches the corresponding rename in the refhub frontend, CLI, and skill clients.

Uploads via either PDF route only ever write to `publication_pdf_assets` — never to the item's own `pdf_url` column. `pdf_url` is bibliographic metadata (the publisher-hosted link, matching the refhub frontend's `publisher_pdf` field) and is shared across every vault the underlying publication appears in; a Drive file is a storage asset scoped to the uploading user's own Drive account. Folding the two together would silently overwrite `pdf_url` and leak one user's private Drive link into a field every vault collaborator sees. Instead, item read responses (`GET /vaults/:vaultId`, `GET /vaults/:vaultId/items/:itemId`, and the refreshed row returned by `PATCH .../items/:itemId`) include a separate `drive_pdf_url` field — the same `stored_pdf_url` the frontend reads directly from `publication_pdf_assets` (vault-specific copy first, falling back to a same-publication asset from another vault), surfaced here for API-key clients that don't have direct Supabase access.

### PDF reading routes

for a paper whose PDF you stored in your Google Drive (`vaults:read`):

- `GET …/items/:itemId/pdf/content` — the PDF itself: a redirect to a short-lived download link
- `GET …/items/:itemId/pdf/outline` — its sections and page count, read from the PDF once and kept
- `GET …/items/:itemId/pdf/text?section=<id>` or `?pages=<from>-<to>` — part of its text
- `GET …/items/:itemId/references` — the papers it cites, matched through Semantic Scholar (up to 100)

### Publication-level PDF upload

auth: supabase session jwt only. Uploads a PDF for a publication the authenticated user owns directly (not scoped to a specific vault item) and stores it in their linked Google Drive. Records the asset in `publication_pdf_assets`. Mirrors the vault-item resumable flow exactly — there is no raw-bytes variant of this route.

`POST /api/v1/publications/:publicationId/pdf/session` creates the resumable upload session.

`POST /api/v1/publications/:publicationId/pdf/complete` records a client-completed Drive upload. Body must include `file_id`; `web_view_link` and `source_url` are optional.

- publication must be owned by the authenticated user
- google drive must be linked for the account
- file size capped at `GOOGLE_DRIVE_MAX_UPLOAD_BYTES` (default 26 MB)

```json
{
  "data": {
    "attempted": true,
    "stored": true,
    "provider": "google_drive",
    "fileId": "1BcnjrInjOGsnM142vNlg4KNMriooAc9u",
    "folderId": "1-HxdtCdUxv03KEN-syenBc18fvnRl9EW",
    "folderName": "refhub",
    "driveUrl": "https://drive.google.com/file/d/.../view?usp=drivesdk",
    "sourceUrl": null
  },
  "meta": { "request_id": "uuid" }
}
```

errors: `404 publication_not_found` · `503 drive_not_linked` · `502 drive_upload_failed`.

**requires migration** `013_publication_pdf_assets_library_uploads.sql` (in refhub.io's `supabase/migrations/`) — drops the NOT NULL constraint on `vault_publication_id` and adds the partial unique index `(publication_id, storage_provider) WHERE publication_id IS NOT NULL AND vault_publication_id IS NULL`.

### pagination
every list endpoint pages the same way:

```
?page=2&per_page=50
```

- `page`: from `1`; default `1`
- `per_page`: rows per page, at least `1`; a missing value uses the endpoint's default, larger values are capped at its maximum, and a zero or malformed one answers `400 invalid_query`
- `limit`: deprecated alias for `per_page`, still accepted; `per_page` wins when both are sent

| endpoint | default | max |
|---|---|---|
| `GET /api/v1/vaults/:vaultId/items` · `GET /api/v1/vaults/:vaultId/search` | 25 | 100 |
| `GET /api/v1/audit` · `GET /api/v1/vaults/:vaultId/audit` | 25 | 100 |
| `GET /api/v1/inbox` | 50 | 200 |
| `GET /api/v1/vaults/:vaultId/changes` | 1000 | 1000 |

responses report `meta.page` and `meta.per_page`; items, search, changes and audit also report `meta.total`. `GET /api/v1/search` pages by cursor instead (below). a page past the end returns an empty `data` with the real total. `GET /api/v1/inbox` repeats `per_page` as `meta.limit` for older clients.

### `GET /api/v1/vaults`

scope: `vaults:read`. returns vaults accessible through ownership or explicit share, narrowed by `api_key_vaults` when set.

```json
{
  "data": [
    {
      "id": "uuid",
      "name": "ai reading list",
      "visibility": "private",
      "permission": "owner",
      "item_count": 12,
      "updated_at": "2026-03-23T18:00:00Z"
    }
  ],
  "meta": { "request_id": "uuid" }
}
```

### `GET /api/v1/vaults/:vaultId`

scope: `vaults:read`. returns vault metadata + `vault_publications` + vault-scoped `tags` + `publication_tags` + `publication_relations`. each publication is complete, as every paper response is (`tag_ids`, `drive_pdf_url`; see "input, errors and responses").

### vault and organization routes

`POST /api/v1/vaults`, `PATCH /api/v1/vaults/:vaultId`, `DELETE /api/v1/vaults/:vaultId`, `PATCH /api/v1/vaults/:vaultId/visibility`, and `/shares` routes require `vaults:admin` or an authenticated management user with owner/admin access.

Tag, relation, search, stats, changes, import, and audit routes are implemented under `src/routes/*`. They use the same vault access resolver and scope model:

- read/search/stats/changes/audit: `vaults:read`
- add/update/delete items, tags, relations, imports: `vaults:write`
- export: `vaults:export`
- vault CRUD/visibility/shares: `vaults:admin`

create and update take every property a vault can have: `name`, `description`, `color`, `category`, `abstract`, `bibbi_allowed`, and `visibility` / `public_slug` (by the visibility route's rules: `public` needs a slug, `private` clears it). share update takes `role` and/or `name` (the name shown for them).

`GET /api/v1/vaults/:vaultId/changes?since=<iso-8601>`: the papers updated after that time, oldest first, paged up to 1000 at a time with `meta.total`; read the pages until you have `meta.total`.

### `POST /api/v1/vaults/:vaultId/items`

scope: `vaults:write` · permission: editor.

```json
{
  "items": [
    {
      "title": "attention is all you need",
      "authors": ["ashish vaswani"],
      "year": 2017,
      "publication_type": "article",
      "doi": "10.48550/arXiv.1706.03762",
      "tag_ids": ["uuid"]
    }
  ]
}
```

- bulk insert supported; a paper without a title (or a blank one) answers `400 invalid_item`
- `tag_ids` must already exist in the vault — no implicit tag creation
- the curation fields (`section_id`, `section_position`, `featured`, `featured_note`) are accepted here and on upsert, with the same **owner** rule as on update (below). upsert applies `tag_ids` too (a created paper gets them, an updated one has them replaced), and reports a paper without a title in its `errors` instead of refusing the request
- requests above `REFHUB_API_MAX_BODY_BYTES` rejected with `413`
- pre-validates full batch and attempts rollback on insert failure

### `PATCH /api/v1/vaults/:vaultId/items/:itemId`

scope: `vaults:write` · permission: editor. partial update. if `tag_ids` is present it replaces the full tag set.

bibliographic fields (everything in the publication field set except `notes`) are rolled up atomically to the canonical `publications` row and every sibling `vault_publications` copy of the same paper in other vaults — matching the refhub frontend's own propagation rule. `notes` and `tag_ids` are vault-local and never propagate. The bibliographic rollup itself is all-or-nothing: on failure, none of its fields are applied anywhere and the response is `502 publication_rollup_failed` with the underlying database error in `details.postgres_message` — never a partial rollup reported as success. This atomicity guarantee covers only the rollup; `tag_ids` replacement is a separate step that runs after it and can succeed or fail independently (e.g. an invalid tag ID can leave a bibliographic change already applied while the tag update fails) — a request that touches both should check the response code rather than assume all-or-nothing across both concerns.

`section_id`, `section_position`, `featured`, and `featured_note` are vault-local, curation-only fields (#196) — grouping and highlighting items for display on public vault pages. They are never part of the bibliographic rollup. Setting any of them requires **owner**-level access, not just editor — enforced by an explicit `resolveVaultAccess(..., "owner")` check in this handler (mirroring the `enforce_vault_section_owner_only` DB trigger that also guards these same four columns). An editor-only share attempting to set them gets `403 insufficient_vault_access` with the message "Only the vault owner can change section/featured state", even though the same editor could update bibliographic fields on the same request. Setting `section_id` to a section that doesn't belong to this vault returns `400 invalid_body`.

### `POST /api/v1/vaults/:vaultId/import/doi` · `.../import/bibtex` · `.../import/url`

Each creates papers in the vault (editor access, `vaults:write`) and returns 201.

- `import/doi`: `{ "doi": "10.1038/nature14539", "tag_ids"?: [...] }`. The DOI's metadata comes from CrossRef, falling back to OpenAlex; `404 doi_not_found` when neither knows it.
- `import/bibtex`: `{ "content": "@article{...}", "tag_ids"?: [...] }`, one or more entries. `bibtex` is accepted in place of `content` (older refhub-cli and refhub-skill versions send that); `content` wins when both are sent. Returns `{ created, errors, skipped_fields }`: an entry that fails is listed in `errors` while the rest are still created, and `skipped_fields` lists the BibTeX fields refhub has no place for.
- `import/url`: `{ "url": "https://...", "title"?: "...", "tag_ids"?: [...] }`. Creates a `misc` paper titled with `title`, or the URL's host name.

`tag_ids` tags every paper the request creates. Every tag must belong to the vault: an unknown one is `400 invalid_tag_ids`, and `tag_ids` that isn't an array of strings is `400 invalid_body`; both are checked before anything is imported.

Imports don't create a paper the vault already has. The rule is the web app's: the same DOI, compared without its `https://doi.org/` or `doi:` prefix and ignoring case, is the same paper; for an entry without a DOI, the same BibTeX key.

- `import/doi` answers `409 duplicate_doi`, with the existing paper's `item_id` and `title` in `error.details`. It checks before looking the DOI up.
- `import/bibtex` skips such entries, and an entry repeated within the file, and lists them in `data.duplicates` (`{ bibtex_key, title, doi, item_id }`, `item_id` being the paper already there), so importing a file twice is safe.
- `import/url` doesn't check: a URL alone doesn't identify a paper.

### `GET /api/v1/vaults/:vaultId/search`

Lists the vault's papers matching every filter given, `vaults:read`. `q`: words — papers with every word (filler words ignored, parts of words match) in the title, abstract, venue, authors or keywords: the same matching as the web app's vault view (refhub.io's `vault_paper_matches`), so both list the same papers. `author`: part of one author's name, in any case and word order, accents ignored (`smith` and `john smith` find "Smith, John"). `year`. `doi`: the DOI, ignoring case and any `https://doi.org/` or `doi:` prefix (a DOI containing `*` is matched exactly). `tag` (or `tag_id`): papers with that tag. `type`: the publication type. Paged with `page` and `per_page` (or `limit`): 25 by default, at most 100. `sort` (`created_at`, `updated_at`, `year`, `title`) and `order` (`asc`, else descending).

### `GET /api/v1/search`

Searches every paper you can read, `vaults:read`: your library, your vaults and vaults shared with you, one entry per paper (the web app's All papers, through refhub.io's `list_library_papers`). Each entry carries the paper's fields, `is_library_record` (your own library paper, or a vault copy standing in for one you can't read), `vaults` (`{ id, name }` of each vault holding a copy), `copies` (`{ id, vault_id }`: the item ids to use with the vault routes), `tag_ids` and `relation_count`.

- filters as the vault search: `q` (papers with every word in the title, abstract, venue, authors or keywords, as in the web app), `author` (each word must appear among the authors, any order), `year`, `doi` (case and a `https://doi.org/` or `doi:` prefix ignored), `tag`, `type`;
- `sort` (`created_at`, `year`, `title`) and `order` (`asc`, else descending);
- paged by cursor: `per_page` (25 by default, at most 100), then `cursor=<meta.next_cursor>` for the next page until `meta.next_cursor` is `null`. `meta.total` counts every match;
- `meta.scope` says what was searched: `{ "vaults": "all" }`, or for a key limited to some vaults `{ "vault_ids": [...], "note": "..." }`. Such a key sees only the copies in its vaults: never a library record, a paper in no vault, or another vault's id.

The function reads as you, so the route needs the server's user-scoped client; without it (`SUPABASE_JWT_SIGNING_KEY` unset) it answers `503 search_unavailable` rather than an empty list.

### `POST /api/v1/vaults/:vaultId/tags/apply`

Adds and removes tags on 1–50 of a vault's papers in one go (`vaults:write`, editor), through refhub.io's `tag_papers`: all of it happens, or none.

```json
{ "item_ids": ["<item id>", "<item id>"], "add": ["<tag id>"], "add_names": ["user study"], "remove": ["<tag id>"] }
```

- Give at least one of `add` (the vault's tag ids), `add_names` or `remove`; at most 10 tags to add (ids and names together) and 10 to remove.
- A name matches the vault's tag in any case and spacing. One the vault lacks is created there, in the same transaction.
- Adding a tag a paper already has is fine. Removing a tag a paper doesn't have does nothing.
- Answers `{ item_ids, added_tag_ids, removed_tag_ids, created: [{ id, name }], links_added, links_removed }`.
- Errors: `404 item_not_found` (a paper isn't in this vault), `400 invalid_tag_ids` (a tag to add isn't the vault's), `400 invalid_body`, `403 insufficient_vault_access`, `409 vault_archived`, and `503 writes_unavailable` when the server can't act as you (these writes read who is acting).

`POST .../tags/attach` and `.../tags/detach` (one paper) go through the same function, 10 tags a call: a longer list goes in batches of 10, each all or nothing. Attaching tags a paper partly has now adds the rest (API 3.22.0; before, it added none and still answered 200). Their requests and answers are as before; error messages changed wording (e.g. `404`: "A paper isn't in this vault"; `400 invalid_tag_ids` no longer lists the ids).

### `POST /api/v1/vaults/:vaultId/sections/arrange`

The owner's sections in one go (`vaults:admin`, owner), through refhub.io's `arrange_sections`: all of it happens, or none.

```json
{
  "sections": [
    { "name": "methods", "description": "how it was done", "item_ids": ["<item id>"] },
    { "section_id": "<section id>", "name": "results" }
  ],
  "remove_section_ids": ["<section id>"]
}
```

- `sections` are in their new order (at most 12, at most 300 papers across them). One without `section_id` is created. One with it is renamed, and described when `description` is given.
- With `item_ids`, those papers are filed there in that order, and the section's other papers leave it. Without, its papers stay.
- Sections in `remove_section_ids` are deleted and their papers leave them. Sections not mentioned keep their order after the listed ones. With sections to remove, `sections` may be empty or left out.
- Answers `{ section_ids, placed, emptied, removed }`.
- Errors: `404 section_not_found`, `404 item_not_found`, `400 invalid_body` (e.g. a paper listed twice, or a section both kept and removed), `403` for anyone but the owner, `503 writes_unavailable` when the server can't act as you.

### `GET /api/v1/vaults/:vaultId/sections` · `POST /api/v1/vaults/:vaultId/sections` · `PATCH .../sections/:sectionId` · `DELETE .../sections/:sectionId`

Curated sections group a vault's items for display on public vault pages (#196). List is viewer-level (`vaults:read`); create/update/delete are **owner**-level (`vaults:admin`), matching the "Vault owners can manage their vault's sections" RLS policy — editor shares can view sections but not create, rename, reorder, or delete them.

```json
{ "name": "Methods", "description": "Core methodology papers", "position": 0 }
```

- `name` required (non-empty string) on create; optional on update, but must be a non-empty string when present
- `position` optional integer; defaults to `0` via the column default when omitted on create
- `PATCH` accepts any subset of `name` / `description` / `position`; returns `400 invalid_body` if the body has none of them, `404 section_not_found` if the section doesn't exist in this vault
- `DELETE` unfiles the section's items rather than deleting them — `vault_publications.section_id` is `ON DELETE SET NULL`

response shape (create/update — a single section object; list returns the same shape as an array in `data`):

```json
{
  "data": { "id": "uuid", "vault_id": "uuid", "name": "Methods", "description": null, "position": 0, "created_at": "...", "updated_at": "..." },
  "meta": { "request_id": "uuid", "vault_id": "uuid" }
}
```

### `GET /api/v1/vaults/:vaultId/export?format=json|bibtex`

scope: `vaults:export` · permission: viewer. supported formats: `json` · `bibtex`.

bibtex keys and escaping match the web app's export (pinned by `tests/fixtures/bibtex-golden.json`, shared with refhub.io):
- a stored `bibtex_key` is used as written; only characters a BibTeX key can't contain (whitespace and `" # % ' ( ) , = { } \ ~`) are dropped
- otherwise the key is `<first author's last name><year or nd><first title word>`, lowercased with accents stripped
- values convert Unicode to LaTeX and escape `& % $ # _`; balanced braces such as `{GPU}` are kept, unmatched braces become `\textbraceleft{}` / `\textbraceright{}`, and line breaks become spaces

### relations: `relation_type`

`POST` and `PATCH /api/v1/vaults/:vaultId/relations[/:relationId]` accept one of `cites`, `extends`, `builds_on`, `contradicts`, `reviews` or `related` (the default on create). anything else returns `400 invalid_relation_type`, with the allowed values in `error.details.allowed`. the database enforces the same list.

`PATCH` takes `relation_type` and/or `publication_id` / `related_publication_id` (at least one): a changed paper moves the relation, with create's checks (both papers in the vault, not the same paper, `409 relation_exists` for a pair that already has one).

two items have at most one relation in each direction, whatever its type: creating a second one for the same `publication_id` → `related_publication_id` returns `409 relation_exists`, with the existing relation's `relation_id` and `relation_type` in `error.details` (change its type with `PATCH`). the reverse direction is a separate pair.

---

## // audit logging

each request writes one audit row with:

```
api_key_id • owner_user_id • vault_id • method • path
response_status • request_id • latency • caller_ip • user_agent
```

best-effort — must not block successful api responses. failures emitted to function logs only.

read it back with `GET /api/v1/audit` (session: every request made with the user's keys) or `GET /api/v1/vaults/:vaultId/audit` (the vault owner's api key). both take `page` and `per_page` (25 by default, at most 100), `since` and `until` (ISO timestamps), and `status` (a response status); the global log also takes `vault_id`, and `key_id` for one api key's requests (refhub-io/refhub.io#271), which must be a uuid (`400 invalid_query` otherwise). entries are newest first.
