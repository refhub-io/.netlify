# RefHub API v1 — Usage Guide

This document explains how to use the deployed RefHub API v1 backend for:

- API key management
- listing and reading vaults
- adding and updating items
- exporting vault contents
- understanding scopes and access restrictions

Base production URL:

```text
https://refhub-api.netlify.app
```

Versioned API root:

```text
https://refhub-api.netlify.app/api/v1
```

---

## Route list and compatibility

`GET /api/v1/routes` lists every route the API serves. It needs no auth and holds nothing user-specific, and it's cached for 5 minutes. `GET /api/v1/openapi.json` (also public) describes every route as OpenAPI 3.1, with its input and output schemas. The CLI and the skill check what they send and document against the description (API 3.20.1+: routes, body fields, query params), in CI against a pinned copy and daily against the live one.

```json
{ "api_version": "3.7.0",
  "routes": [ { "method": "GET", "path": "/vaults/:vaultId/items", "auth": ["api_key"],
                "scope": "vaults:read", "deprecated": null } ] }
```

- `auth`: `session` (Supabase session JWT), `api_key`, both, or `none` (public).
- `scope`: the scope an API key needs, or `null`.
- `deprecated`: `null`, or `{ "since", "removal", "replacement"? }` (API versions) for a route that's going away. It's served until `removal`.
- Sorted by path, then method. Path parameters are written `:name`.

**Compatibility rule.** Each client declares the API versions it supports, for example `>=3.7.0 <4`. Within a major version, a route is never removed or changed without first being marked deprecated for at least one minor release. Removals happen only in a major version.

**Changing routes in this repo.** `api-routes.json` and `api-openapi.json` are the committed copies of the list and the description. After adding, changing or removing a route or a schema, run `npm run routes:snapshot`; `tests/route-list.test.js` and `tests/openapi.test.js` fail until the copies match, and `tests/readme-routes.test.js` until the README's route list does. A removed or changed route then shows up in review as a changed line, next to its CHANGELOG entry.

## Authentication model

The API has **two authentication modes**.

### 1) Management routes — Supabase session JWT
Use a normal authenticated Supabase user session JWT for:

- listing keys
- creating keys
- revoking keys
- frontend/browser account setup flows
- discovery under `/semantic-scholar/*` (it also takes an API key)

Send it as:

```http
Authorization: Bearer <supabase-session-jwt>
```

### 2) Data routes — RefHub API key
Use a generated RefHub API key for:

- listing vaults
- reading vault contents
- adding items
- updating items
- exporting vault data
- API-key Semantic Scholar discovery/enrichment routes under `/semantic-scholar/*`
- item-scoped PDF uploads after Google Drive has been connected through the normal account UI

Send it as either:

```http
Authorization: Bearer rhk_<publicId>_<secret>
```

or:

```http
X-API-Key: rhk_<publicId>_<secret>
```

---

## Scopes

API keys support exactly these scopes:

- `vaults:read`
- `vaults:write`
- `vaults:export`

### Scope meanings

- `vaults:read`
  - list accessible vaults
  - read a specific vault and its contents
  - use API-key Semantic Scholar lookup/search/recommendation/reference/citation routes
- `vaults:write`
  - add items to a vault
  - update existing items in a vault
- `vaults:export`
  - export vault contents as JSON or BibTeX

There are **no item-level scope names** such as `items:write`.
Item writes are covered by `vaults:write`.

---

## Management routes

These routes require a **Supabase session JWT**.

### Your own Semantic Scholar / OpenAlex keys, and LLM keys for bibbi

Session JWT only (signed-in users; API keys get `401 refhub_api_key_not_supported`). A saved key is used for all of that user's discovery requests (search, lookup, recommendations, references, citations, DOI metadata), from the web app and from any of their API keys, instead of refhub's shared key and without its shared rate limit or OpenAlex budget. When the provider rejects the key or it hits its own limit, the request carries on with refhub's shared key (or, for OpenAlex, Semantic Scholar), and the key's `status` becomes `failing`.

```bash
# each provider's key: null, or { hint (last 4 characters), status, last_error, last_used_at, updated_at }
curl -s -H "Authorization: Bearer $SUPABASE_JWT" https://refhub-api.netlify.app/api/v1/provider-keys

# save (checked with one request to the provider first, then stored encrypted)
curl -s -X POST -H "Authorization: Bearer $SUPABASE_JWT" -H "Content-Type: application/json" \
  https://refhub-api.netlify.app/api/v1/provider-keys/semantic_scholar -d '{"api_key": "..."}'

# remove: back to the shared key
curl -s -X DELETE -H "Authorization: Bearer $SUPABASE_JWT" https://refhub-api.netlify.app/api/v1/provider-keys/openalex
```

`provider` is `semantic_scholar`, `openalex`, or one of bibbi's LLM providers: `openai`, `mistral`, `deepseek`, `gemini` (OpenAI-style chat APIs, #103). An LLM key is checked with one `GET <provider base URL>/models` and stored the same way; discovery never uses it, and it has no shared fallback (removing it just removes it). The key is never returned. Errors: `422 provider_key_rejected` (the provider refused it), `502 provider_unreachable` (it couldn't be checked; nothing was saved), `503 provider_keys_not_configured` (the server has no `PROVIDER_KEY_SECRET`; `GET` then says `available: false`).

### Google Drive link status

`GET /api/v1/google-drive`

Returns whether the signed-in RefHub user has linked Google Drive and whether the managed `refhub` folder is ready for PDF storage.

### Start Google Drive link

`POST /api/v1/google-drive/connect`

Returns a backend-generated Google OAuth `authorization_url`.

Request body:

```json
{
  "return_to": "https://refhub.io/profile-edit?tab=storage"
}
```

### Ensure Drive folder

`POST /api/v1/google-drive/folder`

Finds or recreates the managed `refhub` folder in the linked Drive account.

### Disconnect Google Drive

`DELETE /api/v1/google-drive`

Removes the stored Drive link and best-effort revokes the linked Google refresh token.

### List API keys

```bash
curl -s \
  -H "Authorization: Bearer $JWT" \
  https://refhub-api.netlify.app/api/v1/keys
```

Example response:

```json
{
  "data": [
    {
      "id": "uuid",
      "label": "research_sync_bot",
      "description": "Local sync job",
      "key_prefix": "rhk_a1b2c3d4e5f6",
      "scopes": ["vaults:read"],
      "expires_at": null,
      "revoked_at": null,
      "last_used_at": null,
      "created_at": "2026-03-24T08:30:00Z",
      "vault_ids": ["uuid"]
    }
  ],
  "meta": {
    "request_id": "uuid"
  }
}
```

### Create API key

```bash
curl -s \
  -X POST \
  -H "Authorization: Bearer $JWT" \
  -H "Content-Type: application/json" \
  https://refhub-api.netlify.app/api/v1/keys \
  -d '{
    "label": "my-sync-bot",
    "scopes": ["vaults:read", "vaults:write"]
  }'
```

Example request body:

```json
{
  "label": "my-sync-bot",
  "description": "Local import/sync job",
  "scopes": ["vaults:read", "vaults:write"],
  "expires_at": "2026-06-01T00:00:00Z",
  "vault_ids": ["vault-uuid"]
}
```

Rules:

- `label` is required and must be non-empty
- `scopes` is required and must be a non-empty array
- allowed scopes are only:
  - `vaults:read`
  - `vaults:write`
  - `vaults:export`
  - `vaults:admin`
- `description` is optional
- `expires_at` is optional, but if present must be a future ISO-8601 timestamp
- `vault_ids` is optional; if provided, each vault must already be accessible to the authenticated user

Example success response:

```json
{
  "data": {
    "id": "58496e90-afaa-4bee-8c49-eb38bf224b67",
    "label": "test-key",
    "description": null,
    "key_prefix": "rhk_ad24e7d51571",
    "scopes": ["vaults:read"],
    "expires_at": null,
    "revoked_at": null,
    "last_used_at": null,
    "created_at": "2026-03-24T15:22:49.258562+00:00",
    "vault_ids": []
  },
  "secret": "rhk_ad24e7d51571_...",
  "meta": {
    "request_id": "294168c2-3ffa-4212-8500-c464f482d7ab"
  }
}
```

### Important: one-time secret

The plaintext API key is returned **once** as `secret` during creation.
Only the hash is stored.
If the client loses the secret, create a new key.

### Rename an API key

Requires: Supabase session JWT. Changes a key's `label` and/or `description` (API 3.13.0+):

```bash
curl -s \
  -X PATCH \
  -H "Authorization: Bearer $SUPABASE_JWT" \
  -H "Content-Type: application/json" \
  https://refhub-api.netlify.app/api/v1/keys/<KEY_ID> \
  -d '{"label": "claude agent", "description": "for the paper drafter"}'
```

A key's scopes, expiry and vault limits never change: a different `scopes`, `expires_at` or `vault_ids` answers `400 immutable_field` (make a new key instead). A fetched key sent back whole, with only its label changed, is fine.

### Revoke API key

Soft-revokes the key. The record remains visible in management lists with `revoked_at` set, but the key can no longer authenticate.

```bash
curl -s \
  -X POST \
  -H "Authorization: Bearer $JWT" \
  https://refhub-api.netlify.app/api/v1/keys/<KEY_ID>/revoke
```

### Delete API key

Permanently removes the key record owned by the authenticated user. Deleting an active key also makes it unusable because the stored credential record is gone.

```bash
curl -s \
  -X DELETE \
  -H "Authorization: Bearer $JWT" \
  https://refhub-api.netlify.app/api/v1/keys/<KEY_ID>
```

---

## Data routes

These routes require a **RefHub API key**.

A key reads the vaults its owner can open, public vaults included. In a vault the owner doesn't belong to (a public vault that isn't theirs and isn't shared with them), each paper's `notes` is `null`, `reading_state` is `"unread"` and `important` is `false`. Those are the vault members' own; `featured_note` is meant for visitors and comes through.

Set one in your shell for examples:

```bash
export RHK='rhk_<publicId>_<secret>'
```

### List accessible vaults

Requires scope: `vaults:read`

```bash
curl -s \
  -H "Authorization: Bearer $RHK" \
  https://refhub-api.netlify.app/api/v1/vaults
```

Example response:

```json
{
  "data": [
    {
      "id": "uuid",
      "name": "AI Reading List",
      "visibility": "private",
      "permission": "owner",
      "item_count": 12,
      "updated_at": "2026-03-23T18:00:00Z"
    }
  ],
  "meta": {
    "request_id": "uuid"
  }
}
```

### Read one vault

Requires scope: `vaults:read`

```bash
curl -s \
  -H "Authorization: Bearer $RHK" \
  https://refhub-api.netlify.app/api/v1/vaults/<VAULT_ID>
```

Response includes:

- vault metadata
- `vault_publications`
- vault `tags`
- `publication_tags`
- `publication_relations`

### Add items to a vault

Requires scope: `vaults:write`

Also requires the key owner to have at least **editor** access to the vault.

```bash
curl -s \
  -X POST \
  -H "Authorization: Bearer $RHK" \
  -H "Content-Type: application/json" \
  https://refhub-api.netlify.app/api/v1/vaults/<VAULT_ID>/items \
  -d '{
    "items": [
      {
        "title": "Attention Is All You Need",
        "authors": ["Ashish Vaswani", "Noam Shazeer"],
        "year": 2017,
        "publication_type": "article",
        "doi": "10.48550/arXiv.1706.03762"
      }
    ]
  }'
```

To ask the backend to copy a discovered `pdf_url` into the linked Google Drive folder during save:

```json
{
  "items": [
    {
      "title": "Some Paper",
      "pdf_url": "https://example.com/paper.pdf"
    }
  ],
  "store_pdfs_in_google_drive": true
}
```

You can also attach existing vault tags:

```json
{
  "items": [
    {
      "title": "Some Paper",
      "authors": ["A. Author"],
      "tag_ids": ["tag-uuid-1", "tag-uuid-2"]
    }
  ]
}
```

Notes:

- request body must contain a non-empty `items` array
- each item must include a `title`
- `tag_ids` must already exist in the target vault
- the backend does not create tags implicitly
- requests larger than `REFHUB_API_MAX_BODY_BYTES` are rejected
- `store_pdfs_in_google_drive` currently supports single-item saves only
- true database atomicity is not guaranteed yet; current logic prevalidates and attempts rollback on downstream failure

### Extension Google Drive status

Requires scope: `vaults:read`

```bash
curl -s \
  -H "Authorization: Bearer $RHK" \
  https://refhub-api.netlify.app/api/v1/extension/google-drive-status
```

This lightweight route lets the browser extension detect whether the RefHub account behind the API key has Drive-backed PDF storage enabled.


### Semantic Scholar discovery and enrichment

Requires scope: `vaults:read`

The namespaced routes below take either credential: an API key, or a signed-in Supabase session (Bearer JWT), which is what the web app uses. A bearer token starting `rhk_`, or an `X-API-Key` header, is treated as an API key; anything else as a session.

```bash
curl -s \
  -X POST \
  -H "Authorization: Bearer $RHK" \
  -H "Content-Type: application/json" \
  https://refhub-api.netlify.app/api/v1/semantic-scholar/search \
  -d '{"query":"visual analytics", "limit":10}'
```

Supported API-key routes:

- `POST /api/v1/semantic-scholar/lookup` with `{ "doi": "..." }` or `{ "title": "..." }`
- `POST /api/v1/semantic-scholar/doi-metadata` with `{ "doi": "..." }` (a `doi.org` or `doi:` prefix is fine): `{ title, authors, year, journal, volume, issue, pages, doi, url, abstract, type }`, empty fields left out, or `null` when no provider has the DOI. CrossRef first, then OpenAlex and Semantic Scholar; `meta.provider` says which answered. A CrossRef or DataCite record without an abstract gets the abstract alone from OpenAlex, then Semantic Scholar; `meta.abstract_provider` says where it came from (`null` when nobody has one).
- `POST /api/v1/semantic-scholar/search` with `{ "query": "...", "limit": 1..25 }`
- `POST /api/v1/semantic-scholar/recommendations` with `{ "paper_id": "...", "limit": 1..25 }`
- `POST /api/v1/semantic-scholar/related` alias for recommendations
- `POST /api/v1/semantic-scholar/references` with `{ "paper_id": "...", "limit": 1..25 }`
- `POST /api/v1/semantic-scholar/citations` with `{ "paper_id": "...", "limit": 1..25 }`
- `POST /api/v1/semantic-scholar/cited-by` alias for citations

The backend keeps any configured `SEMANTIC_SCHOLAR_API_KEY` server-side, uses the same in-process cache/stale fallback/rate-limit behavior as the frontend routes, and attributes API-key calls by the authenticated key owner/user.

### Expand a vault (cascading citation expansion)

`POST /api/v1/vaults/:vaultId/expand` runs one source of one round, for the vault's **owner** only (a fork you own counts):

```json
{ "source": "references" | "citing" | "similar", "seeds": ["<paper id>", "..."] }
```

- **Sources (all OpenAlex):** `references` are papers the seeds cite (the ones most seeds share first); `citing` are papers citing the seeds (the 150 most cited and the 50 newest); `similar` are the seeds' related works (the ones most seeds share first). Papers only: conference abstracts, non-papers (news items, project pages, paratext, errata) are left out; replies and comments (letters) stay; `similar` also leaves out works in another language than the seeds' (translations).
- **Seeds:** at most 50 paper ids you can read (more is 400 `too_many_seeds`). Left out, the vault's own papers if it has 50 or fewer (else 400 `seeds_required`). `{ "topic": "..." }` instead of seeds runs a topic search, for an empty vault's first round.
- **Each candidate:** `{ paper, links: [{ seed_id, how: "cites" | "cited_by" | "similar" }], in_vault, near_copy_of, relatedness }`. `links` says which seed led to it and how; `in_vault` is the vault paper it already is, else `null`; `near_copy_of` is a vault paper whose title it mostly holds (probably the same paper, still addable). `relatedness` (0–1, or `null`) is one score from OpenAlex: the average of its topic overlap with the seeds and the square root of the share of its references the seeds also cite (fewer than 10 references count as 10). Candidates come most related first.
- **`meta`:** `source`, `seeds_used`, `seeds_unresolved` (seeds without a DOI, or one the provider doesn't know), `provider`, `truncated` (more than 200 found), `max_seeds`.
- **Limits:** the shared OpenAlex budget and Semantic Scholar rate limit, or your own keys. A provider's refusal is this source's error (`openalex_rate_limited`, `openalex_budget_exhausted`, …); call the sources separately so the others stand. Cost class `heavy`.

### Get one item

Requires scope: `vaults:read`

```bash
curl -s \
  -H "Authorization: Bearer $RHK" \
  https://refhub-api.netlify.app/api/v1/vaults/<VAULT_ID>/items/<ITEM_ID>
```

### Search all papers

Requires scope: `vaults:read`

`GET /api/v1/search` searches every paper you can read (your library, your vaults, vaults shared with you), one entry per paper, with the vaults holding it:

```bash
curl -s -H "Authorization: Bearer $REFHUB_API_KEY" \
  "https://refhub-api.netlify.app/api/v1/search?q=graph+layout&per_page=50"
```

- Filters: `q` (every word must appear), `author`, `year`, `doi`, `tag`, `type`; `sort` (`created_at`, `year`, `title`) and `order`.
- Each entry has `vaults` (`{ id, name }`) and `copies` (`{ id, vault_id }`): use a copy's `id` as the item id in the vault routes.
- Pages by cursor: send `cursor=<meta.next_cursor>` for the next page; `null` means the last.
- A key limited to some vaults searches only those, and `meta.scope.vault_ids` lists them. Papers in no vault, and other vaults, stay hidden.

### Search/list items

Requires scope: `vaults:read`

`GET /api/v1/vaults/<VAULT_ID>/items` and `GET /api/v1/vaults/<VAULT_ID>/search` support `page`, `per_page` (or `limit` alias), `q`, `author`, `year`, `doi`, `tag` (or `tag_id` alias), `type`, `sort`, and `order`.

`q` searches by words, through refhub.io's `vault_paper_matches`, the same matching as the web app's vault view (API 3.21.0+; before, a separate function also returned "most words" matches):
- It finds papers with every word of the query, in any order, in their title, abstract, authors, venue or keywords.
- Filler words ("and", "in", "the"…) are ignored, and part of a word matches ("flash" finds FlashAttention).
- Only papers with every word come back. They sort like any list (newest first unless `sort` is given), and the other filters apply on top.

`author` matches part of one author's name, in any case and word order, accents ignored (API 3.17.1+): `smith` and `john smith` find "Smith, John". Every word must be in the same author.

### Update an item

Requires scope: `vaults:write`

Also requires the key owner to have at least **editor** access to the vault.

```bash
curl -s \
  -X PATCH \
  -H "Authorization: Bearer $RHK" \
  -H "Content-Type: application/json" \
  https://refhub-api.netlify.app/api/v1/vaults/<VAULT_ID>/items/<ITEM_ID> \
  -d '{
    "notes": "Updated through API",
    "year": 2026
  }'
```

If `tag_ids` is provided, it replaces the current tag set on the item.

### Tag several papers at once

Adds and removes tags across up to 50 papers in one go; nothing changes if any part fails (API 3.22.0+, `vaults:write`). Tags to add can be named: a name the vault lacks is created.

```bash
curl -sS -X POST -H "Authorization: Bearer $RHK" -H "Content-Type: application/json" \
  -d '{"item_ids":["'"$ITEM_A"'","'"$ITEM_B"'"],"add_names":["user study"],"remove":["'"$OLD_TAG"'"]}' \
  "https://refhub-api.netlify.app/api/v1/vaults/$VAULT_ID/tags/apply"
```

The answer says what changed: `{ item_ids, added_tag_ids, removed_tag_ids, created, links_added, links_removed }`.

### Arrange a vault's sections

The owner can make, rename, order and fill sections, and remove some, in one call; nothing changes if any part fails (API 3.22.0+, `vaults:admin`).

```bash
curl -sS -X POST -H "Authorization: Bearer $RHK" -H "Content-Type: application/json" \
  -d '{"sections":[{"name":"methods","item_ids":["'"$ITEM_A"'"]},{"section_id":"'"$SECTION"'","name":"results"}],"remove_section_ids":[]}' \
  "https://refhub-api.netlify.app/api/v1/vaults/$VAULT_ID/sections/arrange"
```

A section listed without `item_ids` keeps its papers; sections not listed keep their order after these. See the README for every rule.

### Item-scoped PDF upload

Requires scope: `vaults:write` and an already-linked Google Drive account. Google Drive connect/disconnect remains a Supabase session JWT/browser setup flow.

```bash
curl -s \
  -X POST \
  -H "Authorization: Bearer $RHK" \
  -H "Content-Type: application/pdf" \
  --data-binary @paper.pdf \
  https://refhub-api.netlify.app/api/v1/vaults/<VAULT_ID>/items/<ITEM_ID>/pdf
```

The JSON source-URL variant remains available on the same route when `Content-Type: application/json` is used. Raw PDF bodies are capped at the smallest of `REFHUB_API_MAX_BODY_BYTES`, `GOOGLE_DRIVE_MAX_UPLOAD_BYTES`, and the Netlify synchronous Function payload ceiling (6 MiB). Larger API-key clients should use the resumable Drive flow exposed at `/pdf/session` and `/pdf/complete`, which sends bytes directly from the client to Google Drive and then records the completed upload in RefHub.

### Item-scoped PDF download

Requires scope: `vaults:read` and viewer access to the vault. Downloads **your own** copy of the item's PDF, the file in your linked Google Drive, for this vault's copy of the paper or else the paper's own record. That's the same copy whose link item reads return as `drive_pdf_url`. Another member's PDF in a shared vault is in their Drive and isn't available to you.

```bash
curl -sL \
  -H "Authorization: Bearer $RHK" \
  -o paper.pdf \
  https://refhub-api.netlify.app/api/v1/vaults/<VAULT_ID>/items/<ITEM_ID>/pdf/content
```

The route answers `302` with a link valid for one minute, and the file streams from there (`-L` follows it). The body also has the link, if your client doesn't follow redirects:

```json
{ "data": { "url": "/pdf-content/…", "expires_in": 60, "filename": "Attention Is All You Need.pdf", "size_bytes": 2215244 } }
```

No Google token is ever sent to the client: the API streams the file with your Drive link, server-side.

| Status | Code | When |
| --- | --- | --- |
| `404` | `item_not_found` | No such item in the vault |
| `404` | `pdf_not_found` | The item has no PDF in your Drive, or it was deleted or trashed there |
| `409` | `google_drive_not_linked` | Your Google Drive isn't linked |
| `413` | `pdf_too_large` | Over 20 MB, the most a download can stream; `details.drive_pdf_url` links to it in Drive |
| `410` | `download_link_expired` | The link is older than a minute, or altered; request it again |

### Reading a paper's PDF: outline, text, references

These are for bibbi, and work for any API key with `vaults:read` (API 3.8.0+). The PDF is your own Google Drive copy of the paper (the vault copy's, else its library paper's), else the paper's `pdf_url`. A copy in another member's Drive is never read. The text is extracted once, split into sections by its headings, and kept for 7 days, so later reads are quick. A Drive file that changed is read again.

```bash
curl -sS -H "Authorization: Bearer $RHK" https://refhub-api.netlify.app/api/v1/vaults/$VAULT_ID/items/$ITEM_ID/pdf/outline
curl -sS -H "Authorization: Bearer $RHK" "https://refhub-api.netlify.app/api/v1/vaults/$VAULT_ID/items/$ITEM_ID/pdf/text?section=s6"
curl -sS -H "Authorization: Bearer $RHK" "https://refhub-api.netlify.app/api/v1/vaults/$VAULT_ID/items/$ITEM_ID/pdf/text?pages=3-5&part=2"
curl -sS -H "Authorization: Bearer $RHK" https://refhub-api.netlify.app/api/v1/vaults/$VAULT_ID/items/$ITEM_ID/references
```

- `GET …/pdf/outline` returns `{ item_id, source: "drive"|"link", pages, text_layer, sections: [{ id, title, level, pages: [from, to], chars }] }`.
  - Sections come from numbered headings in sequence (`3.2 Results`) and the usual unnumbered ones (Abstract, References, Appendix…), and a section includes its subsections.
  - Without readable headings, the paper is split into groups of 3 pages.
  - `text_layer: false` means a scan with no text.
- `GET …/pdf/text` reads `section=<id>`, or `pages=<from>-<to>`, as `{ title, pages, text, part, parts, next_part }`. The text marks each page as `[p.N]`. A part is at most 8,000 characters, split between lines, so ask for `part=2` and so on until `next_part` is `null`.
- `GET …/references` returns `{ source: "semantic_scholar"|"pdf", total, truncated, references: [{ title, authors, year, doi, in_vaults: [{ item_id, vault_id, vault }] }] }`, at most 120 references.
  - They come from Semantic Scholar, by DOI (an arXiv DOI goes by its arXiv id), else by title, with the same keys, rate limit and OpenAlex fallback as `/semantic-scholar/references`, up to 100.
  - Failing that, they come from the PDF's References section, each as `{ text, year, doi }`.
  - `in_vaults` lists the papers in your vaults (those bibbi may read, and within an API key's vault limits) that match by DOI or title.
- Errors:
  - `no_pdf` (404); `pdf_not_found` (404, the file is gone from your Drive or in its trash);
  - `pdf_not_reachable` (409, only another member has a copy); `google_drive_not_linked` (409);
  - `pdf_too_large` (413, over 20 MB); `pdf_unreadable` (422, damaged or encrypted); `no_text_layer` (422, `…/pdf/text` on a scan);
  - `pdf_link_failed` (502); `section_not_found` (404); `part_not_found` (400); `no_references` (404).

### Export a vault as JSON

Requires scope: `vaults:export`

```bash
curl -s \
  -H "Authorization: Bearer $RHK" \
  "https://refhub-api.netlify.app/api/v1/vaults/<VAULT_ID>/export?format=json"
```

### Export a vault as BibTeX

Requires scope: `vaults:export`

```bash
curl -s \
  -H "Authorization: Bearer $RHK" \
  "https://refhub-api.netlify.app/api/v1/vaults/<VAULT_ID>/export?format=bibtex"
```

Supported export formats:

- `json`
- `bibtex`

### List inbox items

Requires scope: `vaults:read`

Returns only your own `pending` items — not vault-scoped, no vault permission check.

```bash
curl -s \
  -H "Authorization: Bearer $RHK" \
  "https://refhub-api.netlify.app/api/v1/inbox?limit=50"
```

### Capture an inbox item

Requires scope: `vaults:write`

```bash
curl -s \
  -X POST \
  -H "Authorization: Bearer $RHK" \
  -H "Content-Type: application/json" \
  https://refhub-api.netlify.app/api/v1/inbox \
  -d '{"source_type": "doi", "source_ref": "10.48550/arXiv.1706.03762"}'
```

`source_type` is one of `doi`, `bibtex`, or `manual`. For `manual`, pass `parsed_fields: { "title": "..." }` instead of relying on lookup:

```json
{ "source_type": "manual", "source_ref": "My Paper", "parsed_fields": { "title": "My Paper" } }
```

For `bibtex`, `source_ref` is the raw BibTeX text; a multi-entry string creates one inbox item per entry, and `data` in the response is an array in that case. An entry that fails to save doesn't stop the others: the response is still `201`, `data` holds the items created, and an `errors` array lists each entry that failed, by its position in the BibTeX:

```json
{
  "data": [{ "id": "…", "source_ref": "key1" }, { "id": "…", "source_ref": "key3" }],
  "errors": [{ "index": 1, "source_ref": "key2", "error": { "code": "internal_error", "message": "Could not save this entry" } }],
  "meta": { "request_id": "…" }
}
```

`errors` is left out when every entry saved. If none saves, the request fails as a single entry does.

### Accept an inbox item into a vault

Requires scope: `vaults:write`. Also requires at least **editor** access to `vault_id`.

```bash
curl -s \
  -X POST \
  -H "Authorization: Bearer $RHK" \
  -H "Content-Type: application/json" \
  https://refhub-api.netlify.app/api/v1/inbox/<ITEM_ID>/accept \
  -d '{"vault_id": "<VAULT_ID>", "tag_ids": ["tag-uuid-1"]}'
```

This is a single atomic operation (backed by the `accept_inbox_item` database function) — either the paper is fully filed into the vault and the inbox item is marked accepted, or nothing happens at all. `tag_ids` not belonging to `vault_id` are silently dropped. It answers `{ "data": { "vault_publication_id", "publication_id", "item" } }`, `item` being the filed paper with every field (API 3.16.0+).

### Reject, merge, or postpone an inbox item

Requires scope: `vaults:write`. No request body for any of these three.

```bash
curl -s -X POST -H "Authorization: Bearer $RHK" \
  https://refhub-api.netlify.app/api/v1/inbox/<ITEM_ID>/reject
```

Replace `reject` with `merge` or `postpone` for the other two. `merge` requires the item to already have a detected duplicate (`duplicate_of_publication_id` set) — it returns `409 no_duplicate_target` otherwise; it never guesses.

### Delete an inbox item

Requires scope: `vaults:write`.

```bash
curl -s -X DELETE -H "Authorization: Bearer $RHK" \
  https://refhub-api.netlify.app/api/v1/inbox/<ITEM_ID>
```

Works regardless of the item's status (pending, accepted, rejected, merged) — this is a hard delete for cleanup, not a triage action.

Notes:

- inbox routes are the one V2 data-route family that is **not** vault-scoped — an item belongs to your account until you accept it into a specific vault
- vault/tag suggestions and duplicate detection are computed by the refhub.io web app, not this API; `suggested_vault_id`, `suggested_tag_ids`, and `duplicate_of_publication_id` reflect whatever the web app has already scored (often `null` for API-only captures)
- `reject`/`merge`/`postpone` on an item that isn't `pending` return `409 item_not_pending`

---

## Connect an AI app (MCP)

refhub is a remote MCP server at `https://refhub-api.netlify.app/mcp`: AI apps (Claude Code, Claude Desktop, Cursor and others that can send a header) can search your library, read papers and PDFs, tag, arrange sections and add papers. Make an API key in the web app (Settings → API keys): its scopes decide what the app can do, and limiting it to some vaults keeps the app to those.

```bash
claude mcp add --transport http refhub https://refhub-api.netlify.app/mcp --header "Authorization: Bearer $RHK"
```

- **Read only:** use `https://refhub-api.netlify.app/mcp?tools=read`, or a key with only `vaults:read`.
- **Asking first:** permanent or exposing changes (removing papers, deleting tags, sharing a vault, making it public…) are refused until the app asks you and calls again with `confirm: true`.
- **Deleting or archiving a vault** is never offered: use the web app or the CLI.
- **Attach a vault or a paper:** apps that show MCP resources (Claude Code's `@` mentions, Claude Desktop's attach menu) list your vaults; attaching one gives the app its papers (up to 500) without a tool call.
- **Prompts:** `summarize_vault`, `find_gaps`, `related_work`, `tidy_vault` and `triage_inbox`, as slash commands in apps that show MCP prompts. Name the vault; the app completes it as you type.
- **Logging:** each call is an ordinary API request, rate limited and logged in the vault's activity like any other.
- **Chat websites (claude.ai, ChatGPT):** they connect through OAuth, with no key to copy. In claude.ai, refhub is in the connector directory; in ChatGPT and other apps, add a custom connector with the address `https://refhub-api.netlify.app/mcp` (in claude.ai's custom form, choose OAuth and automatic registration). The app sends you to refhub to approve it: read only or read and write, optionally managing vaults, and all your vaults or only some. It gets its own API key with exactly that, listed under **API keys → connected apps**, where **disconnect** stops it at once.

## Rate limits

Each request counts against its API key (on session routes, its signed-in user), per cost class, in a one-minute window:

| Cost class | Requests | Default limit |
|---|---|---|
| `heavy` | imports, exports, `items/upsert`, PDF uploads and downloads, `pdf-metadata` | 20 / min |
| `write` | any other `POST`, `PATCH` or `DELETE` | 120 / min |
| `read` | any other `GET` | 600 / min |

Over the limit, a request gets `429 rate_limit_exceeded` with a `Retry-After` header, and `error.details` gives `retry_after_seconds`, `limit`, `window_seconds` and `cost_class`. Refused requests count too, so wait out `retry_after_seconds` rather than retrying at once. refhub-cli doesn't retry: it exits with the error, `retry_after_seconds` included.

The limits are rolled out in log-only mode first (`REFHUB_API_RATE_LIMIT_MODE=log`): requests over a limit are logged, not refused, so the limits can be checked against real traffic before they're enforced. Discovery routes have a separate, shared Semantic Scholar limit as well (see their sections).

## Vault restrictions

API keys can optionally be restricted to specific vault IDs at creation time:

```json
{
  "label": "single-vault-sync",
  "scopes": ["vaults:read", "vaults:write"],
  "vault_ids": ["vault-uuid-1"]
}
```

This narrows what the key can access even if the owning user has access to more vaults.

This is useful for:

- automation jobs
- local tools
- per-integration blast-radius reduction
- read-only or single-vault clients

---

## Access model

The API key inherits the authenticated user’s access model, then narrows further if `vault_ids` restrictions are applied.

A key can only operate on vaults the owning user can already access through:

- ownership
- explicit shares
- public viewer access (read/export routes only, when the backend allows viewer access)

Write operations require stronger permission checks than read operations.

---

## Common key patterns

### Read-only sync bot

```json
{
  "label": "obsidian-sync",
  "scopes": ["vaults:read"]
}
```

### Read/write importer

```json
{
  "label": "paper-importer",
  "scopes": ["vaults:read", "vaults:write"]
}
```

### Export-only integration

```json
{
  "label": "bibtex-export",
  "scopes": ["vaults:export"]
}
```

### Single-vault restricted key

```json
{
  "label": "local-reading-list",
  "scopes": ["vaults:read", "vaults:write"],
  "vault_ids": ["<VAULT_ID>"]
}
```

---

## Recommended manual test flow

1. Create a key using a Supabase session JWT
2. Copy the returned one-time `secret`
3. Use the generated key on `GET /api/v1/vaults`
4. Read a specific vault using `GET /api/v1/vaults/<VAULT_ID>`
5. Add an item using `POST /api/v1/vaults/<VAULT_ID>/items`
6. Export using `GET /api/v1/vaults/<VAULT_ID>/export?format=json`
7. Revoke the key
8. Confirm the revoked key no longer works

---

## Typical error cases

### Input that doesn't match the route

Every route checks its input against its schema (API 3.14.0–3.20.0, group by group): a field it doesn't take, a malformed id, or a value of the wrong type answers `400` before anything runs, naming the field:

```json
{
  "error": {
    "code": "unknown_field",
    "message": "body.items.0.titel is not a field this route takes",
    "details": { "fields": [{ "field": "body.items.0.titel", "problem": "is not a field this route takes" }] }
  }
}
```

Codes: `unknown_field`; `invalid_vault_id`, `invalid_item_id` and the other `invalid_<thing>_id` for a malformed path id; the route's own code (`invalid_body`, `invalid_query`, `invalid_limit`, …) for a bad value. Fix the field the details name; don't resend unchanged. Reads ignore query params they don't know.

### Invalid scopes

```json
{
  "error": {
    "code": "invalid_scopes",
    "message": "Scopes must be one of vaults:read, vaults:write, vaults:export, vaults:admin"
  }
}
```

Cause:

- invalid scope names
- empty scopes array
- missing scopes array

### Missing bearer token

Management routes without JWT:

```json
{
  "error": {
    "code": "missing_bearer_token",
    "message": "Bearer token is required"
  }
}
```

### Invalid API key format

```json
{
  "error": {
    "code": "invalid_api_key_format",
    "message": "API key format is invalid"
  }
}
```

### Revoked key

```json
{
  "error": {
    "code": "revoked_api_key",
    "message": "API key has been revoked"
  }
}
```

### Missing database migration

If backend code is deployed before the API key migration is applied, the backend may log errors like:

```text
Could not find the table 'public.api_keys' in the schema cache
```

Apply the API key migration to the target Supabase project before using management routes.

---

## Papers' star and reading status in bulk

`PATCH /api/v1/vaults/:vaultId/items/state` (write scope, editors and owners) sets `reading_state` (`unread`, `skimmed`, `read`) and/or `important` (the star) for chosen papers or all of a vault's papers in one update:

```bash
curl -s -X PATCH -H "Authorization: Bearer $REFHUB_API_KEY" -H "content-type: application/json" \
  https://refhub-api.netlify.app/api/v1/vaults/$VAULT_ID/items/state -d '{"all":true,"reading_state":"read"}'
```

Give exactly one of `item_ids` (1–500) or `"all": true`. It answers `{ "data": { "updated": n } }`. Papers not in the vault: `404 item_not_found`, and nothing changes. Both fields live on the vault's copy of a paper, so in a shared vault the change is for every member.

## bibbi

bibbi is refhub's research assistant, run on the user's own LLM key (refhub-io/refhub.io#447). Every route below takes a **session JWT only**; an API key gets `401 refhub_api_key_not_supported`. Keys are saved with `POST /api/v1/provider-keys/:provider` (`openai`, `mistral`, `deepseek`, `gemini`).

**One custom OpenAI-compatible endpoint per user:** `POST /api/v1/provider-keys/custom` with `{ "base_url": "https://…/v1", "api_key": "…" }`. The key is optional.
- `base_url` must be https, with no credentials, query or fragment, at most 300 characters, and not localhost or a private address. Otherwise it's `400 invalid_base_url`.
- Every request to it connects only to addresses that were checked as public at that moment (`422 endpoint_not_allowed`), with no gap for DNS rebinding. It never follows a redirect (`422 endpoint_redirected`), so the key can't be sent anywhere else.
- What it sends back is capped: 8 MB per request, 1 MB per stream line, at most 500 model ids.
- A `/models` 404 is accepted: the model is then typed by hand.
- A local model on the user's own machine can't be reached, because the request comes from the API's server.
- `GET /provider-keys` shows the endpoint's `base_url` under `custom`. Settings take `provider: "custom"`, with every reasoning effort.

### Settings

```bash
# { provider, model, reasoning_effort } or null; meta.reasoning_efforts lists each provider's values
curl -s -H "Authorization: Bearer $SUPABASE_JWT" https://refhub-api.netlify.app/api/v1/bibbi/settings

# the provider's chat models, with the user's key
curl -s -H "Authorization: Bearer $SUPABASE_JWT" "https://refhub-api.netlify.app/api/v1/bibbi/models?provider=openai"

# choose; reasoning_effort null means the model's default
curl -s -X PUT -H "Authorization: Bearer $SUPABASE_JWT" -H "Content-Type: application/json" \
  https://refhub-api.netlify.app/api/v1/bibbi/settings -d '{"provider":"openai","model":"<model id>","reasoning_effort":"high"}'
```

A non-null `reasoning_effort` must be one of that provider's values, and is checked with one small chat request before it's saved. Errors: `409 llm_key_missing`, `422 reasoning_effort_unsupported`, `422 model_unavailable`, `422 llm_key_rejected` (the key is marked failing), `502 provider_unreachable`.

### Conversations

`GET /bibbi/conversations` lists the user's chats, newest first, with `expires_at`. `POST /bibbi/conversations` takes `{ vault_id? }`: a vault bibbi may read for the user, or none. That's a vault they own, or one shared with them (viewer or editor) whose owner switched on `bibbi_allowed`; anything else is `404 vault_not_found`. `GET /bibbi/conversations/:id` returns `{ conversation, messages }`. `PATCH` with `{ title }` renames one (1–120 characters after trimming, else `400 invalid_title`); a chat starts named after its first message, and one with a name keeps it. `DELETE` removes one. `GET …/export?format=markdown|json` downloads one; Markdown resolves citations to the titles of papers in those vaults.

A chat is kept **7 days after its last message**. After that every route answers `404 conversation_not_found`, as for another user's chat, and `functions/bibbi-cleanup.mjs`, a daily scheduled function, deletes it.

### A turn

### Proposals

bibbi never changes the library by itself. (`propose_tags` takes one paper, `item_id`, or up to 50, `item_ids`, all getting the same tags, as one proposal.) Its propose tools (`propose_tags`, `propose_relation`, `propose_inbox_capture`, `propose_note`, `propose_paper_state`, `propose_sections`, `propose_visibility`) check the change and store a **proposal**. Running such a tool call answers the model `{ proposal_id, status: "pending", summary }`, and the tool-call route's response includes the `proposal`. `GET /bibbi/conversations/:id` returns the chat's `proposals`, oldest first, and so does the JSON export.

- `POST /bibbi/proposals/:id/approve` runs it once, as the user, with edit access checked again. The answer is the proposal with `status: "approved"` and its `result`, or `status: "failed"` and an `error` when the change can't be made any more (access lost, paper gone, a relation that already exists). `409 proposal_decided` if it was already decided, `404 proposal_not_found` if it isn't yours.
- `POST /bibbi/proposals/:id/reject` marks it rejected; nothing runs.
- `POST /bibbi/conversations/:id/proposals/approve` with `{ "proposal_ids": [...] }` (1–20) approves them in order and returns each as it ends up. One failing doesn't stop the rest; ones already decided come back as they are.

After a decision, the proposal's tool message is rewritten with the outcome, so the model knows on its next turn. Proposals need a vault bibbi may read **and** the user can edit (viewers get `read_only_vault`). A research note is only ever appended, under `## bibbi's research notes`. Proposals are deleted with their chat.

Curated sections and visibility are the vault owner's alone: other users get `owner_only`, and ownership is checked again on approval.

- `propose_sections` takes the whole layout, in order: each section new, or an existing one by `section_id` (renamed or kept), with its papers in order. A section's papers become exactly the listed ones; a paper is in one section at most (at most 12 sections and 300 papers). With `remove_others: true` the vault's other sections are removed: only the ones the proposal listed as `removed` when it was made, never one added since. Approving creates or updates the sections, moves papers through `PATCH /vaults/:vaultId/items/:itemId` (8 at a time), then deletes the removed ones. The payload keeps each section's first titles and `renamed_from` for the card.
- `propose_visibility` sets `private`, `protected` or `public` (`already_set` if it already is). Going public uses the vault's public link name if it has one, else one made from its name, with `-2`, `-3`… if taken, as the app does.

A proposal that fails part-way (for example a paper deleted after it was proposed) ends `failed`; what ran before the failure stays.

`POST /bibbi/turn` (its own function, which streams) takes `{ conversation_id, message? }` and answers with NDJSON, one event per line:

```
{"type":"start","conversation_id":"…"}
{"type":"reasoning","delta":"…"}          when the model shares its thinking
{"type":"text","delta":"…"}
{"type":"tool_calls","calls":[{"id":"call_…","name":"search_papers","arguments":"{…}"}]}
{"type":"done","message_id":"…","usage":{"prompt_tokens":…,"completion_tokens":…}}
{"type":"error","code":"llm_key_rejected","message":"…"}   instead of done
```

When the model asks for tools, run each one with `POST /api/v1/bibbi/conversations/:id/tool-calls/:callId`. That runs only calls from the chat's last assistant message, each only once (`404 tool_call_not_found`, `409 tool_call_done`). Then call `/bibbi/turn` again without a message to continue. After 10 tool rounds since the user's last message, the model gets no tools, is told to answer from what it has, and a tool call it writes out as text (`<tool_call>…</tool_call>`) is kept out of the saved answer. A tool on a vault bibbi may no longer read (the owner switched `bibbi_allowed` off, or the share was removed) answers the model `vault_not_available`, and the chat goes on.

The tools are the API's own read routes, run as the user: `list_vaults` (with each vault's `visibility`), `search_papers` (each paper with its `section_id`), `get_paper`, `list_tags`, `list_relations`, `list_sections`, `find_papers` (Semantic Scholar), and, for reading papers, `pdf_outline`, `read_pdf` and `paper_references` (the routes above). They read vaults the user owns, and vaults shared with them whose owner allowed bibbi.

Errors before streaming come as JSON:
- `400 invalid_body`: a message is 1 to 8000 characters.
- `404 conversation_not_found`
- `409 bibbi_not_set_up`: no settings, or no key for the chosen provider.
- `409 tool_calls_pending`: a continue (no `message`) while calls haven't run yet; `details.tool_call_ids` lists them. A new `message` instead closes those calls as cancelled (each gets a `{"error":"cancelled"}` result) and goes on, which is what a stop or a reload leads to.
- `409 nothing_to_continue`

Errors during a turn come as an `error` event:
- `llm_key_rejected`: the key is marked failing.
- `llm_rate_limited`
- `llm_bad_request`
- `llm_unreachable`
- `turn_too_long`: the turn stopped itself after `BIBBI_TURN_DEADLINE_MS` (50 s by default), below Netlify's limit for streaming functions. What arrived is kept, marked cut off.

Apart from `turn_too_long`, no answer is stored for a failed turn. A stream that ends with neither `done` nor `error` was cut off by the platform; treat it as an error. Tool calls keep any `extra_content` the provider sent (Gemini's thought signature) and send it back on the next turn.

## Local development notes

With `netlify dev`, the backend runs locally at:

```text
http://localhost:8888
```

Because `netlify.toml` redirects `/api/v1/*` to the function entrypoint, local routes are:

```text
http://localhost:8888/api/v1/keys
http://localhost:8888/api/v1/vaults
```

The site root (`http://localhost:8888/`) is not the API.

---

## Frontend integration notes

Current frontend API-key management integration should target the management endpoint under `/api/v1/keys`.

If frontend and backend are served from different origins in production, backend CORS must explicitly allow the frontend origin.

Example live frontend origin:

```text
https://refhub.io
```

---

## Required backend environment variables

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `REFHUB_API_KEY_PEPPER`

Optional:

- `REFHUB_API_MAX_BULK_ITEMS`
- `REFHUB_API_MAX_BODY_BYTES`
- `REFHUB_API_AUDIT_DISABLED`
- `REFHUB_API_RATE_LIMIT_MODE` (`log` by default, `enforce` or `off`), `REFHUB_API_RATE_LIMIT_READ`, `REFHUB_API_RATE_LIMIT_WRITE`, `REFHUB_API_RATE_LIMIT_HEAVY`, `REFHUB_API_RATE_LIMIT_WINDOW_MS` (see Rate limits)

---

## Security notes

- Treat created API keys as secrets
- The plaintext `secret` is returned once at creation time
- Revoke any key that was exposed in logs, screenshots, or chat
- Prefer narrow scopes and vault restrictions whenever possible
- Do not embed service-role keys in frontend code
