---
name: refhub-skill
description: Use when an agent needs to interact with RefHub — reading, writing, importing, searching, exporting, or auditing vault content; enriching publication metadata from Semantic Scholar; uploading PDFs to Google Drive; or managing vaults and API keys. Covers the full API surface across both auth modes (API key for data routes, session JWT for management routes).
api: ">=3.7.0 <4"
---

## Execution layer

If the `refhub` CLI is available in the environment (`which refhub` succeeds), use it for **API key (data) routes** — it handles authentication, error formatting, and consistent output.

**If it is not available**, ask the user before falling back to direct HTTP calls — don't silently skip straight to raw API requests. Ask upfront, with the setup commands included:

> The RefHub CLI isn't installed. It's the recommended way to run RefHub workflows — it handles auth, consistent JSON output, and error formatting for you. Want me to set it up now?
>
> ```sh
> npm install -g @refhub/cli
> export REFHUB_API_KEY=rhk_<publicId>_<secret>   # get one from the RefHub web UI if you don't have one yet
> ```
>
> If you'd rather not, I'll call the API directly for this session instead.

If the user declines (or doesn't respond, or the environment can't run `npm install`), proceed with direct HTTP calls as documented below (each workflow names its route and body) — don't block the task on CLI setup.

**Setup:** The CLI reads `REFHUB_API_KEY` from the environment. A `--api-key` flag overrides it for one-off calls.

**Command reference:** Run `refhub --help` or `refhub <group> --help` (e.g. `refhub vaults --help`) to see available commands and flags.

**Output:** JSON by default. Pass `--table` for human-readable tables.

**Exit codes:** `0` success · `1` API error · `2` bad arguments · `3` auth error (missing/invalid key)

**API-key agent workflows:** Use `refhub discover`, `refhub enrich`, `refhub pdf upload` and `refhub pdf download` with the RefHub API key. Session JWT is only for account setup/admin routes such as key lifecycle, Google Drive link management, and global audit.

# RefHub Skill

Agent-facing runtime skill for the RefHub public API (`/api/v1`). Covers the full API surface across both auth modes — API key for all data routes, session JWT for management routes. No local state, no Supabase direct access, no invented behavior.

---

## Use this skill when

- reading or searching vault contents for analysis or synthesis
- adding, updating, deleting, or importing references into a vault
- capturing a paper into the inbox to file into a vault later, or triaging pending inbox items (accept/reject/merge/postpone)
- creating or configuring vaults (name, visibility, collaborators)
- archiving a vault (permanent, read-only lockdown — confirm with the user first)
- managing tags or relations on vault items
- scanning a vault's items for citation-based relationship suggestions (creates `cites` relations only)
- curating a vault's sections or featured items for its public Codex page (requires vault owner access)
- exporting a vault or syncing changes incrementally
- enriching incomplete publication metadata using Semantic Scholar (doi-metadata)
- uploading a PDF and storing it in the user's linked Google Drive
- managing API keys or Google Drive settings
- checking whether a RefHub workflow is supported by the current public API

## Do NOT use this skill when

- the user asks to use a frontend-only feature with no public API route (e.g. item revision history, item move/copy between vaults)
- no credentials are available — stop and ask for an API key and/or session JWT before proceeding

---

## Authentication

The API has two auth modes. **Never mix them.**

### Mode 1 — API key (all data routes)

```
Authorization: Bearer rhk_<publicId>_<secret>
```

or equivalently:

```
X-API-Key: rhk_<publicId>_<secret>
```

Use this for all vault, item, tag, relation, import, search, export, and audit operations.

**Scope requirements by operation:**

| Scope | Grants |
|---|---|
| `vaults:read` | list/read vaults, search, stats, changes, audit |
| `vaults:write` | add/update/delete items, tags, relations, import |
| `vaults:export` | export vault as JSON or BibTeX |
| `vaults:admin` | create/update/delete vaults, visibility, shares |

Keys may also be **vault-restricted** — they can only operate on the vault IDs set at creation time. Check `vault_ids` on the key record.

### Mode 2 — Session JWT (management routes)

```
Authorization: Bearer <supabase-session-jwt>
```

Required for: key management (`/keys`), Google Drive link-management routes, and global audit (`GET /audit`). API-key agents should use `/semantic-scholar/*` and `/vaults/:vaultId/items/:itemId/pdf*`. Publication-level PDF upload (`POST /publications/:publicationId/pdf/session` + `/complete`, for a library paper outside any vault) is a **session-JWT route** (every `/publications/*` path is): an API key gets `401 refhub_api_key_not_supported`. API-key agents upload through the item route instead.

Key management: `GET /keys`, `POST /keys` (`{ label, description?, scopes, expires_at?, vault_ids? }`; the secret is shown once), `PATCH /keys/:keyId` (`{ label?, description? }` — rename or describe, API 3.13.0+), `POST /keys/:keyId/revoke`, `DELETE /keys/:keyId`. A key's scopes, expiry and vault limits never change: sending them to `PATCH` answers `400 immutable_field` — make a new key instead.

Session JWTs come from the user's active Supabase session. Prefer API-key routes for normal agent work; ask the user to use the web app for setup/admin flows.

**If an API key (`rhk_...`) is sent to a management route, the API returns `401 refhub_api_key_not_supported`.** This is expected. Do not retry with the same key.

### When credentials are missing or insufficient

- No API key for a data route → stop, report `auth_error`, ask the user to provide an API key
- No session JWT for a management route → ask the user to provide their session token or perform the action in the web app
- Wrong scope → report `permission_error` with the missing scope; do not attempt workarounds
- Key vault-restricted and target vault not in restriction list → report `permission_error`; do not try a different vault silently

---

## Supported workflows

Base URL: `https://refhub-api.netlify.app/api/v1`

### Vaults

**List accessible vaults** — `vaults:read`
1. `GET /vaults`
2. Filter by `permission`, `item_count`, or `updated_at` from the response as needed
3. Never infer `vault_id` from a vault name — always resolve it from this list first

**Read one vault** — `vaults:read`
1. Confirm `vault_id` is known (list first if not)
2. `GET /vaults/:vaultId`
3. Response `data` is `{ vault, permission, publications, tags, publication_tags, publication_relations }`: the items are in `publications`, their relations in `publication_relations`
4. Each item has an `id` (the `vault_publications` row id used for relations/tags) and an `original_publication_id` (the canonical cross-vault publication id). Use `id` when creating relations or attaching tags.

**Create vault** — `vaults:admin`
1. Confirm key has `vaults:admin` scope
2. `POST /vaults` with `{ name, description?, color?, visibility?, public_slug?, category?, abstract?, bibbi_allowed? }`
3. `visibility` defaults to `private`; `public` needs a `public_slug`. `category`, `abstract` and `bibbi_allowed` are saved since API 3.13.0 (older APIs dropped them silently)
4. Return the created vault id

**Update vault metadata** — `vaults:admin` + owner
1. `PATCH /vaults/:vaultId` with any subset of `{ name, description, color, category, abstract, visibility, public_slug, bibbi_allowed }`
2. `visibility` and `public_slug` follow the visibility endpoint's rules (`public` needs a slug, `private` clears it); accepted here since API 3.13.0. Fields the vault returns that can't change (`id`, `created_at`, …) may be sent back and are ignored; `updated_at` is set by the server

**Delete vault** — `vaults:admin` + owner
1. **Warn the user — this is a hard delete with no undo**
2. Confirm intent explicitly before proceeding
3. `DELETE /vaults/:vaultId` → `200 { data: { id } }`
4. Cascades: all items, tags, shares, and key restrictions for this vault are removed
5. CLI: `refhub vaults delete <vaultId>` requires `--confirm` flag; exits 2 without it
6. Deleting an archived vault still works — deletion is the one operation archiving doesn't block

**Archive vault** — `vaults:admin` + owner
1. **Warn the user — this is permanent. There is no unarchive route, ever.** Once archived, the vault and everything in it (items, tags, relations, shares) become permanently read-only; only the owner deleting the whole vault outright is still possible afterward.
2. Confirm intent explicitly before proceeding — same bar as delete, arguably higher since delete at least removes the ambiguity, while an archived vault lingers, visible and un-editable, forever
3. `POST /vaults/:vaultId/archive` → `200 { data: <vault with archived_at set> }`
4. Reads remain completely unaffected — the vault stays exactly as visible as it was per its existing `visibility` setting
5. Calling this on an already-archived vault returns `409 vault_archived`, not a fresh archive attempt
6. CLI: `refhub vaults archive <vaultId>` requires `--confirm` flag; exits 2 without it
7. After archiving, any subsequent `editor`/`owner`-level write against this vault (items, tags, relations, shares, metadata) returns `409 vault_archived` — see the error table below

**Set visibility** — `vaults:admin` + owner
1. `PATCH /vaults/:vaultId/visibility` with `{ visibility: 'private'|'protected'|'public', public_slug? }`
2. `public` requires a unique `public_slug` (lowercase alphanumeric + hyphens)
3. `private` clears `public_slug`; adding a share to a `private` vault auto-upgrades it to `protected`

**Manage shares** — `vaults:admin` + owner
1. List: `GET /vaults/:vaultId/shares` — requires only `vaults:read`
2. Add: `POST /vaults/:vaultId/shares` with `{ email, role, name? }` — `email` is required; role must be `viewer` or `editor`
3. Update: `PATCH /vaults/:vaultId/shares/:shareId` with `{ role?, name? }`, at least one — role must be `viewer` or `editor`; `name` is the name shown for them (API 3.13.0+)
4. Remove: `DELETE /vaults/:vaultId/shares/:shareId` → `200 { data: { id } }`

---

### Items

**Add items** — `vaults:write` + editor
1. Confirm vault access and that `tag_ids` (if any) already exist in the vault
2. `POST /vaults/:vaultId/items` with `{ items: [{ title, authors?, year?, doi?, url?, pdf_url?, notes?, reading_state?, important?, tag_ids?, ... }] }`. The full bibtex-oriented field set is accepted (`journal`, `volume`, `issue`, `pages`, `abstract`, `publication_type`, `booktitle`, `chapter`, `edition`, `editor`, `howpublished`, `institution`, `number`, `organization`, `publisher`, `school`, `series`, `type`, `eid`, `isbn`, `issn`, `keywords`), matching the frontend's publication dialog fields one-for-one. `reading_state` (`unread`/`skimmed`/`read`, defaults to `unread`) and `important` (boolean, defaults to `false`) are, like `notes`, vault-local per item and never propagate to sibling copies of the same paper in other vaults.
3. Each item must include `title`; `tag_ids` must reference existing vault tags. The curation fields `section_id`, `section_position`, `featured`, `featured_note` are accepted too (API 3.13.0+), with the same **vault owner** rule as on update (see below); a `section_id` must be one of this vault's sections
4. `authors` is a **string array** (e.g. `["Smith J", "Doe A"]`), not a plain string. The CLI's `--authors` splits on `;` (`"Smith, John; Doe, Jane"`), or on commas when there's no `;`, with a warning; `--author` once per author is the unambiguous form.
5. `url` is the publication's own link; `pdf_url` is the frontend's `publisher_pdf` field (a link to a publisher-hosted PDF) — distinct from the Google Drive-hosted copy, see PDF upload below.
6. `notes` is a free-text field on the item (agent-facing annotations, not a separate resource) — pass it straight through as a string
7. On partial failure the backend attempts rollback; treat `bulk_insert_partial_failure` as a high-severity error requiring manual review
8. CLI: `refhub items add --vault <id> --title <t> [--authors "Smith, John; Doe, Jane" | --author "Smith, John" --author "Doe, Jane"] [--year <n>] [--doi <doi>] [--url <url>] [--pdf-url <url>] [--tags <id,id>] [--notes <text>]`

**Update item** — `vaults:write` + editor
1. `PATCH /vaults/:vaultId/items/:itemId` with any publication fields (same set as add, above), including `notes`
2. If `tag_ids` is included, it **replaces the full tag set** — not additive
3. `version` increments automatically on metadata updates
4. CLI: when using `refhub items update --tags`, a warning is emitted to stderr confirming the full-replacement behaviour before the request is sent
5. CLI: `refhub items update <itemId> --vault <id> [--title <t>] [--authors ...] [--year <n>] [--doi <doi>] [--url <url>] [--pdf-url <url>] [--tags <id,id>] [--notes <text>]`
6. `section_id`, `section_position`, `featured`, `featured_note` are also accepted here — vault-local curation fields for the public Codex page (see Sections below). Setting any of them requires **vault owner** access, not just editor: `403 insufficient_vault_access` with the message "Only the vault owner can change section/featured state" if the key's permission is editor-level, even though the same key can update every other item field on the same request. CLI: `refhub items update <itemId> --vault <id> [--section <sectionId> | --unset-section] [--featured | --unfeature] [--featured-note <text>]`

**Delete item** — `vaults:write` + editor
1. **Warn the user — hard delete, no undo**
2. `DELETE /vaults/:vaultId/items/:itemId` → `200 { data: { id } }`
3. The underlying `publications` row is preserved (shared across vaults)
4. CLI: `refhub items delete` requires `--confirm` flag; exits 2 without it

**Bulk upsert** — `vaults:write` + editor
1. Always pass an `idempotency_key` for safe retries
2. `POST /vaults/:vaultId/items/upsert` with `{ items: [...], idempotency_key? }`
3. Match strategy: DOI first, then `bibtex_key` — items without either are always created
4. Response: `{ data: { created: [...], updated: [...], errors: [...] } }`
5. `tag_ids` is applied since API 3.13.0 (older APIs ignored it on upsert): a created item gets those tags, an updated one has its tags **replaced**, as on item update. The owner-only curation fields are accepted here too
6. A repeated `idempotency_key` within **5 minutes** returns the cached result without re-executing
7. CLI: `refhub items upsert --vault <id> --file <items.json> [--idempotency-key <key>]` — items.json must be a JSON array of item objects

**Import preview (dry-run)** — `vaults:read`
1. Use before committing a bulk upsert to show what would change
2. `POST /vaults/:vaultId/items/import-preview` with `{ items: [...] }` — writes nothing
3. Response: `{ data: { would_create: [...], would_update: [...], invalid: [...] } }`

---

### Inbox

A staging area for captured papers before they're filed into a vault. Unlike every other resource in this skill, inbox items are account-scoped, not vault-scoped, until `accept` files one — there is no `vault_id` on a pending item unless a suggestion set one.

**Availability:** live in the API since September 2026, and in `refhub-cli` 1.7.0+. An older CLI has no `inbox` command: suggest upgrading, or call the routes directly.

**Capture** — `vaults:write`
1. `POST /inbox` with one of:
   - `{ source_type: "doi", source_ref: "<doi>" }`
   - `{ source_type: "bibtex", source_ref: "<bibtex string>" }` — bulk: creates one inbox item per BibTeX entry
   - `{ source_type: "manual", parsed_fields: { title: "<title>" } }`
2. Response for `doi`/`manual` is a single item: `{ data: <inbox item> }`. Response for `bibtex` is an array: `{ data: [<inbox item>, ...] }` — do not assume `data` is always one shape across source types.
3. BibTeX capture saves each entry on its own server-side: one that fails doesn't stop the others. Failed entries come back in a top-level `errors` array — `{ index, source_ref, error: { code, message } }`, `index` being the entry's position in the BibTeX — next to the created items in `data`; `errors` is omitted when every entry saved. There's no idempotency key, so retry only the entries listed in `errors`, never the whole batch. (Before API 2.10.0, the first failure ended the request with a 500 after earlier entries were created: if you get a 500 from a multi-entry capture, check `GET /inbox` before retrying.)
4. CLI: `refhub inbox capture doi <doi>` / `refhub inbox capture bibtex (--bibtex <string> | --file <path>)` / `refhub inbox capture manual --title <title>`

**List pending items** — `vaults:read`
1. `GET /inbox?page=&limit=` → `{ data: [<inbox item>, ...] }`, ordered by `sort_order` then `created_at`. Paginated: `limit` defaults to 50, max 200 — page through with `page` rather than assuming the first response is the whole queue.
2. Only ever returns items with `status: "pending"` — accepted/rejected/merged items don't appear here, but their rows still exist (see Delete)
3. CLI: `refhub inbox list [--page <n>] [--limit <n>]`

**Accept** — `vaults:write` + editor on the **target** vault
1. Always confirm the target `vault_id` with the user before accepting, even when `suggested_vault_id` is set on the item — treat that field only as a candidate to present, never as a decision already made. This is the one inbox action that creates permanent data rather than discarding or reordering it.
2. `POST /inbox/:itemId/accept` with `{ vault_id, tag_ids?: [] }`
3. Atomically creates the canonical publication, files a copy into the target vault, attaches any given tags, and marks the inbox item `accepted` — response: `{ data: { vault_publication_id, publication_id, item } }`, where `item` is the filed paper with every field, its `tag_ids` included (API 3.16.0+; older APIs send only the two ids). Reject, merge and postpone answer with the whole inbox item
4. The RPC behind this only attaches tags belonging to the target vault (or the caller's own personal, non-vault-scoped tags) — a `tag_id` from a different vault is silently dropped, not an error. Resolve tag ids against the target vault before calling if completeness matters.
5. `404 inbox_item_not_found` if the item doesn't exist or isn't yours; `409 item_not_pending` if it's already been accepted, rejected, or merged
6. If the key is vault-restricted, the restriction is enforced here against `vault_id` exactly like any other vault write — even though list/capture/reject/merge/postpone/delete above ignore vault restriction entirely, since there's no vault to check until this call
7. CLI: `refhub inbox accept <itemId> --vault <id> [--tags <id,id>]`

**Reject** — `vaults:write`
1. **Warn the user — there is no way to un-reject an item.**
2. `POST /inbox/:itemId/reject` → `{ data: { id } }`; `409 item_not_pending` if it's already been accepted, rejected, or merged
3. The item's row is preserved with `status: "rejected"`; it just stops appearing in list
4. CLI: `refhub inbox reject <itemId>` requires `--confirm`; exits 2 without it

**Merge** — `vaults:write`
1. Only valid when RefHub has already detected a duplicate for this item (`duplicate_of_publication_id` set) — **warn the user this cannot be undone**
2. `POST /inbox/:itemId/merge` → `{ data: { id, filed_publication_id } }` — files the item as a duplicate of that existing publication rather than creating a new one
3. `409 no_duplicate_target` if the item has no `duplicate_of_publication_id`; `409 item_not_pending` if it's already been resolved
4. CLI: `refhub inbox merge <itemId>` requires `--confirm`; exits 2 without it

**Postpone** — `vaults:write`
1. Moves the item to the back of the queue (`sort_order` past the current max) — harmless and fully reversible with another postpone, or by accepting/rejecting it
2. `POST /inbox/:itemId/postpone` → `{ data: { id, sort_order } }`; `409 item_not_pending` if it's already been accepted, rejected, or merged
3. CLI: `refhub inbox postpone <itemId>`

**Delete** — `vaults:write`
1. Removes the row outright, regardless of its current status (pending, accepted, rejected, or merged) — **warn the user this is a hard delete with no undo**
2. `DELETE /inbox/:itemId` → `200 { data: { id } }`; `404 inbox_item_not_found` if it doesn't exist or isn't yours
3. CLI: `refhub inbox delete <itemId>` requires `--confirm`; exits 2 without it

---

### Import

**From DOI** — `vaults:write` + editor
1. `POST /vaults/:vaultId/import/doi` with `{ doi, tag_ids?: [] }`
2. The backend reads the DOI's metadata from CrossRef, then OpenAlex; `404 doi_not_found` when neither has it
3. Returns the created item; `409 duplicate_doi` if the vault already has the paper (API 2.18.0+), with the existing `item_id` and `title` in `error.details`: tell the user it's already there, don't retry

**From BibTeX** — `vaults:write` + editor
1. `POST /vaults/:vaultId/import/bibtex` with `{ content, tag_ids?: [] }` (the field is `content`; API 2.17.11+ also accepts `bibtex`)
2. Accepts single or multi-entry BibTeX strings
3. Returns `{ created, duplicates, errors, skipped_fields }`: report `duplicates` (entries already in the vault, not imported again; API 2.18.0+), `errors` (entries that failed while the rest were created) and `skipped_fields` (BibTeX fields refhub can't store) to the user. Re-importing a file is safe

**From URL** — `vaults:write` + editor
1. `POST /vaults/:vaultId/import/url` with `{ url, title?, tag_ids?: [] }`
2. Doesn't fetch the page: creates a `misc` item titled `title`, or the URL's host name, so pass `title` when you know it (CLI: `refhub import url --vault <id> --url <url> --title <title>`, 1.11.0+)
3. Doesn't check for duplicates: a URL alone doesn't identify a paper

**Duplicates:** from API 2.18.0, DOI and BibTeX imports don't create a paper the vault already has: the same DOI (prefix and case ignored), or for an entry without a DOI the same BibTeX key. Older APIs create a second copy; there, search the vault first with `GET /vaults/:vaultId/search?doi=<doi>`. `tag_ids` tags every created item (API 2.17.11+; earlier versions ignore it); each tag must belong to the vault, or nothing is imported (`400 invalid_tag_ids`).

---

### Metadata enrichment via Semantic Scholar

These routes are available to API-key agents under `/semantic-scholar/*` and require `vaults:read`. Use them to fill in missing fields or discover papers before adding them.

**Enrich a publication with a DOI** — API key
1. Identify items in a vault that have a DOI but are missing fields (abstract, authors, year, venue)
2. `POST /semantic-scholar/doi-metadata` with `{ doi: "10.xxxx/xxxxx" }` (a `doi.org` or `doi:` prefix is fine)
3. Response `data` contains `{ title, authors, year, journal, volume, issue, pages, doi, url, abstract, type }`, empty fields left out, or `null` when no provider has the DOI. CrossRef is asked first, then OpenAlex, then Semantic Scholar (API 2.19.0+); `meta.provider` says which answered
4. For each field that is missing on the vault item and present in the response, patch it: `PATCH /vaults/:vaultId/items/:itemId` (API key, `vaults:write`)
5. Skip items where `doi-metadata` returns `null` — Semantic Scholar does not have every paper

**Bulk enrichment workflow**
1. `GET /vaults/:vaultId` (API key) — collect all items with a DOI and missing fields
2. For each DOI, `POST /semantic-scholar/doi-metadata` (API key) — the server's Semantic Scholar key has one rate limit shared by every user (a user's own saved key skips it), so go one request at a time and on `429 rate_limit_exceeded` wait `retry_after_seconds`
3. Patch only the fields that were blank — do not overwrite values the user has already set
4. Report a summary: how many items enriched, how many DOIs not found

**Paper lookup by DOI or title** — API key
1. `POST /semantic-scholar/lookup` with `{ doi }` or `{ title }` — returns a Semantic Scholar `paper_id`
2. Discover related work from the `paper_id` with `POST /semantic-scholar/recommendations`, `POST /semantic-scholar/references` or `POST /semantic-scholar/citations`, each taking `{ paper_id, limit? }` (1–25) and returning normalized paper records

Only the `/semantic-scholar/...` paths work: the old root routes without it (`/lookup`, `/recommendations`, …) were removed in API 3.0.0.

---

### PDF upload

Requires `vaults:write` and Google Drive already linked through the RefHub web UI. Google Drive connect/disconnect remains a session-JWT/browser setup flow.

```text
POST   /vaults/:vaultId/items/:itemId/pdf          # JSON source_url only → backend fetches and stores in Drive server-side
POST   /vaults/:vaultId/items/:itemId/pdf/session  # create resumable Drive session
POST   /vaults/:vaultId/items/:itemId/pdf/complete # complete resumable upload
```

CLI: `refhub pdf upload --vault <vaultId> --item <itemId> --file <path.pdf>` (always uses the resumable flow internally — the CLI never sends raw bytes). `refhub pdf download --vault <vaultId> --item <itemId> --output <path.pdf> [--force]` gets it back (see "Reading a publication's PDF(s)").

**Raw `application/pdf` request bodies are not accepted on `POST /vaults/:vaultId/items/:itemId/pdf`** — that route only accepts a JSON `{ "source_url": "..." }` body (the backend fetches the PDF itself, e.g. using institutional-access cookies). Any client already holding the PDF bytes locally — including agents building requests directly rather than through the CLI — must use `POST /vaults/:vaultId/items/:itemId/pdf/session`, `PUT` the bytes directly to the returned Google Drive `upload_url`, then `POST /vaults/:vaultId/items/:itemId/pdf/complete`, regardless of file size. A raw PDF body sent to `POST /vaults/:vaultId/items/:itemId/pdf` returns `410 raw_pdf_upload_removed`. The same applies to the publication-level route below — it has no raw-bytes variant either. Browser/session JWT routes remain under `/api/v1/google-drive/...`; Google Drive account setup/connect/disconnect remains a web UI/session-JWT flow.

**The resulting Drive URL is returned immediately in the upload response** (`data.driveUrl`, alongside `data.fileId`). It's also readable back afterward as `drive_pdf_url` on `GET /vaults/:vaultId`, `GET /vaults/:vaultId/items/:itemId`, and the refreshed row returned by `PATCH .../items/:itemId`. This is the frontend's `drive_pdf` field (distinct from `pdf_url`/`publisher_pdf` — the two are unrelated fields, deliberately named differently to avoid confusion); it's stored server-side in a separate `publication_pdf_assets` table.

### Reading a publication's PDF(s)

A publication can have up to two independent PDF references — do not conflate them:

| Field | Frontend label | What it is | How to read it |
|---|---|---|---|
| `pdf_url` | `publisher_pdf` | A plain external link (e.g. publisher site, arXiv), stored as a normal text field on the item | Fetch it directly like any other URL. Access depends entirely on the publisher — may be paywalled, may not resolve to a PDF at all. No RefHub auth involved. |
| `driveUrl` (upload response) / `drive_pdf_url` (read routes) | `drive_pdf` | The file RefHub uploaded to the user's linked Google Drive | Returned in the upload response as `driveUrl`, and readable back afterward as `drive_pdf_url` on item reads (see above). Download its contents with `GET .../items/:itemId/pdf/content` or `refhub pdf download` — see below. |

The Drive URL itself is a Google Drive **view** link (`https://drive.google.com/file/d/<fileId>/view`): fetching it returns an HTML viewer page, not the PDF. To get the file's contents, use the RefHub download route instead. `GET /vaults/:vaultId/items/:itemId/pdf/content` (API 2.11.0+, `vaults:read`) downloads it: the route redirects to a link valid for one minute, which streams the PDF (follow redirects, e.g. `curl -L`). It's the caller's **own** copy, the file in their Drive whose link is `drive_pdf_url`; another member's PDF in a shared vault isn't available. No Google token is ever handed out. CLI: `refhub pdf download --vault <vaultId> --item <itemId> --output <path.pdf>`. Errors: `404 pdf_not_found` (no PDF of yours for the item), `409 google_drive_not_linked`, `413 pdf_too_large` (over 20 MB; `details.drive_pdf_url` links to it), `410 download_link_expired` (request it again).

Skill expectation: when asked to read, summarize, or extract from a publication's PDF, check `pdf_url` first and fetch it as a normal web resource. If no `pdf_url` is set but the item has a `drive_pdf_url`, download it (`refhub pdf download ... --output <tmp>.pdf`, or the route) and read the file. Never call Google's Drive API (`alt=media`) yourself: the skill has no Google credentials, and doesn't need them. If the download returns `pdf_not_found` for a shared-vault item, the PDF is in another member's Drive — say so rather than retrying. With an API older than 2.11.0 (`404 route_not_found`), only the link is available.

### Tags

All tag writes require `vaults:write` + editor. Reads require `vaults:read`.

1. List: `GET /vaults/:vaultId/tags`
2. Create: `POST /vaults/:vaultId/tags` with `{ name, color?, parent_id? }`
3. Update: `PATCH /vaults/:vaultId/tags/:tagId` with `{ name?, color?, parent_id? }`
4. Delete: `DELETE /vaults/:vaultId/tags/:tagId` → `200 { data: { id } }`; removes the tag from every item; its child tags become top-level (`parent_id` null), they don't move to the deleted tag's parent
5. Attach: `POST /vaults/:vaultId/tags/attach` with `{ item_id, tag_ids: [] }` — idempotent
6. Detach: `POST /vaults/:vaultId/tags/detach` with `{ item_id, tag_ids: [] }` — silently ignores unattached ids

Tags don't power public Codex discovery directly — Codex topic pages derive their topics from tag names, keywords, and notes at read time; there's no separate "curated tag" resource. Section/featured curation (below) controls what a vault's public page highlights.

---

### Sections

Curated sections group a vault's items for display on its public Codex page. Listing requires only `vaults:read` + viewer. Writes require `vaults:admin` **and vault owner** — an editor share cannot manage sections even with `vaults:admin` on its key.

1. List: `GET /vaults/:vaultId/sections`
2. Create: `POST /vaults/:vaultId/sections` with `{ name, description?, position? }` — `name` required, non-empty; `position` defaults to `0` if omitted
3. Update: `PATCH /vaults/:vaultId/sections/:sectionId` with any subset of `{ name, description, position }` — `404 section_not_found` if the section doesn't exist in this vault
4. Delete: `DELETE /vaults/:vaultId/sections/:sectionId` → `200 { data: { id } }` — unfiles the section's items (`section_id` set to `null`) rather than deleting them
5. CLI: `refhub sections list|create|update|delete --vault <id> ...`

---

### Relations

All relation writes require `vaults:write` + editor. Reads require `vaults:read`.

1. List: `GET /vaults/:vaultId/relations?type=` — only `type` filter is supported
2. Create: `POST /vaults/:vaultId/relations` with `{ publication_id, related_publication_id, relation_type? }` (`relation_type` defaults to `related`) — both items must belong to the vault. Two items have at most one relation in each direction, whatever its type: creating another answers `409 relation_exists` with the existing `relation_id` and `relation_type` in `error.details` (API 2.17.12+; older APIs answer `500 internal_error`). To change a relation's type, `PATCH` it. The reverse direction (B → A) is a separate pair
   - **`publication_id` and `related_publication_id` are the item's `id` field** as returned by the items endpoints (the `vault_publications` row id). They are NOT the canonical `original_publication_id`. Using the wrong id returns `400 invalid_body`.
3. Update: `PATCH /vaults/:vaultId/relations/:relationId` with any of `{ relation_type, publication_id, related_publication_id }` — changing either paper moves the relation (API 3.13.0+), with create's checks: both in the vault, not the same item, `409 relation_exists` if the new pair already has one
4. Delete: `DELETE /vaults/:vaultId/relations/:relationId` → `200 { data: { id } }`

Supported relation types: `cites`, `extends`, `builds_on`, `contradicts`, `reviews`, `related`.

**Scan for citation-based relationship suggestions** — no dedicated backend route; pure client-side orchestration on the existing Semantic Scholar and relation endpoints, mirroring the enrichment workflow's pattern.
1. For each vault item with a DOI, look up its Semantic Scholar paper id (`POST /semantic-scholar/lookup`), then fetch its references and citations
2. Match each returned paper against sibling items already in the vault — DOI match first, falling back to an exact, case-insensitive title match — mirroring the RefHub frontend's own relationship-suggestion matching
3. Create a `cites` relation for every new match: item → reference (this item cites the matched paper), and matched paper → item (for a citation match, since the matched paper is what cites this item)
4. Skip any pair that already has a relation between them — never create a duplicate
5. Only ever proposes `relation_type: "cites"` — there's no basis in citation-graph data alone for `extends`/`contradicts`/etc.; those stay manual via relation create/update
6. CLI: `refhub relations scan --vault <id> [--item <itemId>] [--dry-run] [--limit <n>]` — recommend `--dry-run` first on a vault the user hasn't scanned before, since a whole-vault scan can create many relations in one run

---

### Search, stats, and sync

All require `vaults:read` + viewer.

**Search all papers:** `GET /search?q=&author=&year=&doi=&tag=&type=&sort=&order=&per_page=&cursor=` (API 3.21.0+)
- Everything the key's owner can read: their library, their vaults and vaults shared with them, as the web app's All papers. One entry per paper, with `vaults` (`{ id, name }`) and `copies` (`{ id, vault_id }`) holding it; `is_library_record` is true for a paper in the library itself. Use a copy's `id` as the item id in vault routes.
- A key limited to some vaults searches only those: no library records, nothing from other vaults. `meta.scope` is `{ vault_ids, note }` then, else `{ vaults: "all" }`. Tell the user when the scope is limited, so "not found" isn't read as "not in my library".
- Pages by cursor: pass `meta.next_cursor` as `cursor` until it is `null`; `meta.total` counts all matches. `per_page` default 25, max 100. `sort` is `created_at` (default, newest first), `year` or `title`.
- Use it to look across vaults: "which of my papers fit this vault?", "is this paper already somewhere?". To stay in one vault, use the vault search below.
- CLI: `refhub items search [--q <words>] [--author] [--year] [--doi] [--tag] [--limit <n>] [--cursor <meta.next_cursor>]` (CLI 3.1.0+)

**Search a vault:** `GET /vaults/:vaultId/search?q=&author=&year=&doi=&tag=&type=&page=&per_page=`
- `per_page` default 25, max 100
- `q` matches papers with every word (filler words ignored, parts of words match) in title, abstract, venue, authors or keywords, as the web app's vault view does (API 3.21.0+; before, with no paper having all words, those with the most came first). Results list newest first.
- CLI: `refhub items search --vault <id> [--q <words>] ... [--page <n>]`
- `author` matches part of one author's name, any case and word order, accents ignored (`doe`, `jane doe` and `Doe Jane` find "Doe, Jane"; API 3.17.1+, before: the full name exactly); `doi` matches the DOI ignoring case and any `https://doi.org/` or `doi:` prefix (API 2.18.0+; before, the stored value exactly)

**Stats:** `GET /vaults/:vaultId/stats`
- Returns `{ vault_id, item_count, tag_count, relation_count }`

**Incremental sync:** `GET /vaults/:vaultId/changes?since=<ISO timestamp>`
- Returns the items where `updated_at > since`, oldest change first
- Paged since API 3.16.0: up to 1,000 a page by default (`page`, `per_page`), with `meta.total`. Keep reading pages until you have `meta.total` items; under 1,000 changes it all comes in one answer
- Use this instead of a full vault read when only detecting changes

---

### Export

Requires `vaults:export` + viewer.

`GET /vaults/:vaultId/export?format=json|bibtex`

Returns attachment-style serialized content. Preserve the raw payload; do not re-parse unless explicitly needed.

---

### Audit

Vault-scoped: an API key whose user **owns** the vault (any scope); an editor or viewer gets `403 insufficient_vault_access`. Global: session JWT only.

- Vault-scoped: `GET /vaults/:vaultId/audit?since=&until=&per_page=&page=`
- Global (JWT only): `GET /audit?since=&until=&per_page=&page=`
- `per_page` default 25, max 100

---

## Error handling

| Status | Code examples | Agent action |
|---|---|---|
| `400` | `unknown_field` | The route doesn't take a field you sent; `error.details.fields` names it (e.g. `body.colour`). Fix the field name or drop it, then send again — never resend unchanged. Enforced on tags, sections and relations since API 3.14.0, vaults and shares since 3.15.0; other routes still ignore unknown fields for now. |
| `400` | `invalid_vault_id`, `invalid_item_id`, `invalid_tag_id`, … | An id in the path isn't a UUID (these used to be `500`). Check you used the item's `id`, not a title or `original_publication_id`. |
| `400` | `invalid_body`, `invalid_query` | A value is the wrong type or out of range; `error.details.fields` says which and why. Fix it; don't retry unchanged. |
| `400` | `immutable_field` | `PATCH /keys/:keyId` with `scopes`, `expires_at` or `vault_ids`: a key's scopes, expiry and vault limits never change. Create a new key (and revoke the old one) instead. |
| `401` | `missing_api_key`, `invalid_api_key_format`, `expired_api_key`, `revoked_api_key` | Stop. Report clearly. Do not retry with the same key. Ask user to provide a valid key. |
| `401` | `refhub_api_key_not_supported` | API key sent to a JWT-only route. Switch auth mode or stop. |
| `403` | `missing_scope` | Key lacks required scope. Report which scope is needed. Do not attempt workaround. |
| `403` | `insufficient_vault_access` | Key's permission on this vault is below what the operation needs (e.g. a viewer writing, or an editor trying an owner-only operation like sections or `items update`'s section/featured fields). Since API 2.14.0 the database itself decides vault writes, and a change it refuses answers this too. Report and stop; do not retry with the same key. |
| `403` | `vault_not_allowed` | Key is vault-restricted and this vault isn't in its allowed set. Report and stop; do not try a different vault silently. |
| `404` | `vault_not_found` | The vault doesn't exist, **or it's private or protected and the key's owner has no access to it**. Since API 2.13.0 the API no longer confirms that a vault it won't show you exists; before, that case was `403 insufficient_vault_access`. Don't assume a typo: tell the user the vault either doesn't exist or isn't shared with them, and ask. Do not create a replacement silently. |
| `404` | `item_not_found`, `tag_not_found`, `relation_not_found`, `section_not_found`, `inbox_item_not_found` | Resource doesn't exist. Verify the id. Do not create a replacement silently. |
| `409` | `duplicate_doi` | DOI import of a paper the vault already has (API 2.18.0+). `error.details.item_id` is the existing item: tell the user, don't retry. |
| `409` | `relation_exists` | The two items already have a relation in this direction (any type). Use `error.details.relation_id`: report it, or `PATCH` its `relation_type` if the user wants a different one. Don't retry the create. |
| `409` | `vault_archived` | Target vault is archived; the attempted operation is `editor`/`owner`-level. Report and stop — do not retry, do not attempt a workaround. Reads are unaffected. |
| `409` | `item_not_pending` | Inbox item was already accepted, rejected, or merged. Report the item's current state; do not retry the same action. |
| `409` | `no_duplicate_target` | Tried to `merge` an inbox item with no detected duplicate (`duplicate_of_publication_id` unset). Use `accept` instead, or ask the user which publication it duplicates. |
| `410` | `raw_pdf_upload_removed` | Sent raw PDF bytes to `POST /vaults/:vaultId/items/:itemId/pdf` — that route only accepts JSON `{ source_url }`. Switch to the resumable flow (`/vaults/:vaultId/items/:itemId/pdf/session` -> direct Drive `PUT` -> `/vaults/:vaultId/items/:itemId/pdf/complete`) instead; do not retry the same request. |
| `413` | `request_too_large` | Payload too large. Split batch requests. |
| `429` | `rate_limit_exceeded` | Back off. Use `retry_after_seconds` from the response. |
| `500` | `bulk_insert_partial_failure`, `bulk_insert_failed` | Partial write may have occurred. Do not retry without `idempotency_key`. Alert user for manual review if partial failure. |
| `5xx` | `internal_error` | Transient. Retry once with backoff. If it persists, report and stop. |

Every error response includes `error.code`, `error.message`, and `meta.request_id`. Always surface `request_id` when reporting failures.

---

## Guardrails

- **Never infer `vault_id` from a vault name.** Always call `GET /vaults` and resolve it from the response.
- **Use the right auth for the right route.** Management routes (key management, Google Drive link management, global audit) require a session JWT and will reject API keys with `401 refhub_api_key_not_supported`. Data routes require an API key.
- **Never assume a tag exists.** List tags before using `tag_ids` in any write.
- **Never create tags implicitly during item writes.** Tag creation is a separate step.
- **Never retry a bulk write after ambiguous failure** unless you have an `idempotency_key`.
- **Never assume frontend capability equals API support.** Features in the RefHub UI backed by direct Supabase access may not have a public API route.
- **Never proceed with vault or item deletion without explicit user confirmation.** Both are hard deletes with no undo.
- **Never accept, reject, merge, or delete an inbox item without confirming with the user first.** `accept` permanently files real data; `reject`, `merge`, and `delete` permanently discard the pending item — none of the four can be undone (only `postpone` is harmless).
- **Never guess a target `vault_id` for `inbox accept`.** Use `suggested_vault_id` on the item only as a suggestion to confirm with the user, never as a silent default.
- **Never proceed with vault archiving without explicit user confirmation.** Permanent, no unarchive route, and it freezes items/tags/relations/shares read-only — not just the vault's own metadata.
- **Never resend a request that answered `400 unknown_field` unchanged.** Fix or drop the field `error.details.fields` names.
- **`tag_ids` on item update is a full replacement, not an append.** Make this explicit to the user before patching.
- **Never retry a section/featured write or a sections command with the same non-owner key.** These require vault owner access; an editor-level `403 insufficient_vault_access` means switch keys or ask the user, not retry.
- **`relations scan` can create many relations in one run.** Recommend `--dry-run` first on a vault the user hasn't scanned before, and only ever treat its output as `cites` suggestions — never as a substitute for `relations create` when the user means a different relation type.

---

## Not yet implemented

The following have no API route and cannot be performed through this skill:

- Vault soft-delete or restore (vault archiving IS supported — see Vaults above; there is deliberately no unarchive/restore path, by design, not a temporary gap)
- Item revision history or restore
- Item move or copy between vaults
- Webhooks or event subscriptions
- Bulk relation import (create individually)
- Any direct Supabase access as a fallback
- Reading another member's Drive-hosted PDF in a shared vault (only your own copy downloads — see "Reading a publication's PDF(s)" above)

If a user requests one of these, state clearly that the feature is not yet available in the public API and do not improvise an alternative.

---

## References

- the API's own description: `GET https://refhub-api.netlify.app/api/v1/openapi.json` (public) — every route with its scope and its input and output schemas
- the API's README (github.com/refhub-io/.netlify) — the route list, auth model and endpoint contracts


## API-key Semantic Scholar and PDF workflows (2026-06)

Normal agent runtime is API-key-only:

- Semantic Scholar: `POST /api/v1/semantic-scholar/lookup|doi-metadata|search|recommendations|related|references|citations|cited-by`; all require `vaults:read`. CLI: `refhub discover ...`, `refhub enrich --vault <id> [--item <id>] [--dry-run]`, and `refhub relations scan --vault <id> [--item <id>] [--dry-run] [--limit <n>]` — the latter two are pure client-side orchestration on these routes, no dedicated backend route of their own.
- Item PDF upload requires `vaults:write` and a Google Drive account already linked in the RefHub web UI. Uploading bytes always uses the resumable flow — API-key `POST /vaults/:vaultId/items/:itemId/pdf/session`, direct Drive `PUT` to `upload_url`, then `POST /vaults/:vaultId/items/:itemId/pdf/complete` — at any file size; there is no raw-bytes upload path. CLI: `refhub pdf upload --vault <vaultId> --item <itemId> --file <path.pdf>`.
- Publication-level PDF upload (`POST /publications/:publicationId/pdf/session` + `/complete`, for a library paper outside any vault) is a **session-JWT route** (every `/publications/*` path is): an API key gets `401 refhub_api_key_not_supported`. API-key agents upload through the item route instead.
- Google Drive connect/disconnect, API-key lifecycle, and global audit remain session-JWT/browser account-management flows.
- Search/list accepts canonical `per_page` and `tag`; backend also accepts compatibility aliases `limit` and `tag_id`. DOI filtering is supported.
