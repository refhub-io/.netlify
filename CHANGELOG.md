# Changelog

All notable changes to `@refhub/api` are documented in this file.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); this
project uses [Semantic Versioning](https://semver.org/). History prior to
2.2.0 was not tracked in this file.

## [Unreleased]

## [3.26.0] - 2026-12-28

### Added
- **Cascading citation expansion** (`POST /vaults/:vaultId/expand`, for refhub.io's new expand view): one source of one round, for the vault's owner only (a fork you own counts). Takes an API key or a signed-in session.
  - **Sources, all from OpenAlex:** `references` (papers the seeds cite, the most shared first), `citing` (papers citing them: the 150 most cited and the 50 newest) and `similar` (the seeds' related works, the most shared first). Each candidate says which seeds led to it and how (`cites`, `cited_by`, `similar`), and which vault paper it already is, if any. Compared on 13 papers across fields, OpenAlex's related works were the papers' real neighbours, while Semantic Scholar's recommendations were looser and nearly all from the last two years, with no overlap; they also cost the Semantic Scholar rate limit.
  - **Papers only:** conference abstracts and non-papers (news items, project pages, paratext, errata) are left out of every source; replies and comments (letters) stay. `similar` also leaves out works in another language than the seeds' (translations). On 13 papers' related works that removed 5 of 107.
  - **One score on every candidate, `relatedness` (0–1), from OpenAlex alone:** the average of its topic overlap with the seeds (same subject, whoever cites whom) and the square root of the share of its references the seeds also cite (fewer than 10 references count as 10). Candidates come most related first. Measured on two vaults against Semantic Scholar's SPECTER2 similarity: every card scored (similarity reached 68–75%), and nothing off-topic in the top 10 (similarity's top 10 had off-topic papers, and it scored nearly every card 0.96–0.97). Expansion makes no Semantic Scholar calls.
  - **Near copies:** a candidate whose title holds 80% of the words of a vault paper's title (of eight words or more), every word of four letters or more included is `near_copy_of` it (a garbled record or another version), still addable.
  - **Limits:** at most 50 seeds a round (`meta.max_seeds`; `too_many_seeds`, `seeds_required`). A topic search starts an empty vault. Counts as `heavy` for rate limits.
  - **Providers:** OpenAlex (`fetchOpenAlexWorksByDois` with references and related works, `…ByIds`, `fetchOpenAlexCitingWorks` with a sort; 50 values an OR filter), within the shared budget or the user's own key. 
  - **Pacing the shared Semantic Scholar key** (every route that uses it): calls book the next free slot in refhub.io's `take_semantic_scholar_slot` (one every `SEMANTIC_SCHOLAR_MIN_INTERVAL_MS`, 1100 ms by default, shared by every function instance) and wait for it, up to `SEMANTIC_SCHOLAR_MAX_SLOT_WAIT_MS` (2000 ms); a longer queue is refused at once with the wait, without calling Semantic Scholar. Until the database has the function, the per-minute limiter as before. Live: a burst of three calls went at once, about a second later, and refused in 0.15 s.
  - **Provider bookkeeping always on the service role:** a user-scoped client passed to the Semantic Scholar or OpenAlex fetchers is swapped for the service role (the limiters' and users' keys' tables are the service role's), the trap the expand route first fell into.
  - **Queries as the user, without clock trouble:** a signed-in request now queries with the user's own Supabase token (already checked by Supabase Auth) instead of a token minted by the API. A token minted for an API key is dated 30 s back, its expiry still two minutes from minting, so a database clock a moment behind the API's no longer refuses it as "issued at future" (seen once locally: a 503 `vault_lookup_failed`).
  - **Docs:** `docs/API_USAGE.md` "Expand a vault"; README route list; route snapshot.
## [3.25.1] - 2026-12-29

### Changed
- **DOI lookups come with an abstract far more often** (`POST /semantic-scholar/doi-metadata`). CrossRef answers first and has an abstract only when the publisher deposited one: 6 of 20 DOIs across fields, against 16 at OpenAlex and 17 at any provider. A CrossRef or DataCite record without an abstract now gets the abstract alone from OpenAlex, then Semantic Scholar; its other fields stay CrossRef's. `meta.abstract_provider` says where the abstract came from. A failed fill leaves the record as it was. Single-work OpenAlex lookups cost no budget. Every DOI lookup benefits: the web app's inbox and add by DOI, enrichment, the CLI and MCP.

## [3.25.0] - 2026-12-28

### Added
- **MCP resources** (#159, `src/mcp/resources.js`): vaults and papers an AI app can list and attach, such as Claude Code's `@` mentions and Claude Desktop's attach menu.
  - **The vault list:** `refhub://vaults`.
  - **Each vault:** `refhub://vaults/{vault_id}`, with its details, tags and up to 500 papers in short form (title, authors, year, venue, DOI, bibkey), read 100 a page.
  - **One paper in full:** `refhub://vaults/{vault_id}/papers/{item_id}`.
  - **Same permissions as tools:** reads go through the same tools as tool calls, so the key's scopes and vault limits apply, and audit entries name the resource.
- **MCP prompts** (#159, `src/mcp/prompts.js`): refhub tasks a person starts as slash commands.
  - `summarize_vault`: themes, groups, key papers and open questions.
  - `find_gaps`: important papers the vault is missing, suggested but not added.
  - `related_work`: a draft citing only the vault's papers.
  - `tidy_vault`: duplicates, missing metadata, untagged papers and relations.
  - `triage_inbox`: a vault and tags suggested for each inbox paper.
  - **How they work:** each takes a vault by name or id (names complete as you type), attaches the vault and carries the guardrails. The ones that change things tell the model to ask first. A prompt is listed only for a key that has every tool its task needs.

### Fixed
- **`docs/API_USAGE.md`:** connecting claude.ai and ChatGPT is described as it works now, through refhub's OAuth (an approval page, a key of the app's own, disconnect under API keys). It said refhub didn't offer OAuth yet.

## [3.24.6] - 2026-12-28

### Fixed
- **PDF metadata extraction reads PDFs again** (`POST /pdf/metadata`, which the browser extension uses to fill in a PDF's DOI, title, authors and year).
  - **What broke:** pdf-parse 2 (#154) replaced the function with a `PDFParse` class. The code still called the module as a function, so every PDF read as empty text and the metadata came back blank. Nothing errored, because the call's errors are caught.
  - **The fix:** `extractPdfMetadataFromBuffer` uses `new PDFParse({ data }).getText({ first: 1 })` and frees the parser afterwards.
  - **Better than before:** pdf-parse 2 also reads PDFs that pdf-parse 1's old built-in pdf.js rejected ("bad XRef entry"), such as ones printed by Chromium or Ghostscript.
- **A regression test runs the real pdf-parse on a real one-page PDF** (`tests/fixtures/sample-paper.pdf`) and checks its text, DOI and year. It fails on the code as #154 left it.

### Removed
- **`src/declarations/pdf-parse.d.ts`:** pdf-parse 2 ships its own types.

## [3.24.5] - 2026-12-28

### Added
- **Dependabot** (`.github/dependabot.yml`): npm updates once a month, minor and patch grouped into one PR, majors on their own. Security fixes open immediately once alerts are on in the repository settings.

### Changed
- **Dependencies** (Dependabot #152): `@supabase/supabase-js` 2.89 → 2.121 and `typescript-eslint` 8.77.
- **`@types/node` is now a direct dev dependency, at `^22`,** the Node version CI and the functions run on. supabase-js 2.121 no longer brings it in, and `tsconfig.json` needs it; the copy that arrived indirectly was 25.5, newer than the runtime.
- **Precise types where supabase-js 2.121 now rejects loose objects:**
  - a conversation's title and timestamp update is typed as `Update<'bibbi_conversations'>`;
  - `curationFieldsOf()` returns only the four curation columns of `vault_publications`.
  - Both are types only; behaviour is unchanged.
- **Database types synced** (`npm run types:sync`): `merge_vault_copies()` from refhub.io #540. Types only.

## [3.24.4] - 2026-12-28

### Added
- **OpenAI's domain verification for the ChatGPT plugin** (part of #102): `GET /.well-known/openai-apps-challenge` answers the token OpenAI's plugin form gives, as plain text. The token comes from the `REFHUB_OPENAI_APPS_CHALLENGE` environment variable, never the repo; without it the route answers 404. Served by the OAuth function, beside the other `.well-known` documents.

## [3.24.3] - 2026-12-28

### Changed
- **MCP tool labels follow OpenAI's definitions** (plugin guidelines 6.3; their tool audit of refhub's ChatGPT plugin, part of #102). Only the labels change, not what the tools do.
  - **Open world** ("public or open-ended entities, … arbitrary destinations") now also covers writes other people see:
    - `update_vault`, which can make a vault public on the codex;
    - `manage_sharing`, which shares with arbitrary email addresses;
    - `arrange_sections`, the public page's sections;
    - `remove_papers` and `update_paper`, papers collaborators and visitors read.

    18 tools in all.
  - **Destructive** ("false only for additive writes") now also covers writes that overwrite or remove rather than add: `update_paper` (fields and notes), `tag_papers` (removing tags) and `set_paper_state` (reading state). 11 tools in all.
  - `tests/mcp-annotations.test.js` fixes both lists.

## [3.24.2] - 2026-12-28

### Fixed
- **bibbi could fail to open a paper's PDF with `PGRST116`** ("Bayes Factors"). When the vault item has no Drive copy of its own, bibbi falls back to the user's library copy of the paper. That lookup matched on the paper's id alone, but a vault item's copy carries the paper's id too. So with the paper in more than one vault, it found several rows, and PostgREST refused a single-row read.
  - The fallback now takes only the library row (no vault item), as the download link already did.
  - Both read the user's Drive copy through one lookup, `src/pdfAssets.js` (`ownDriveAsset`), so they can't drift apart.
  - The test database fake now refuses a single-row read that matches several rows, as PostgREST does, so tests can't hide this again.

## [3.24.1] - 2026-12-27

### Fixed
- **MCP tools that reach outside refhub are labelled "open world"** (part of #102). Connector directories check these labels, and OpenAI's review goes by the server's values. The label is now set on seven more tools:
  - `create_vault` and `add_papers`: importing by DOI or web address;
  - `capture_to_inbox`: looks a DOI up in Crossref or OpenAlex;
  - `paper_references`: asks Semantic Scholar;
  - `pdf_outline` and `read_pdf`: the Drive copy or the PDF's web link;
  - `pdf_link`: asks Google Drive.

  `tests/mcp-annotations.test.js` fixes the exact list, and checks that every hint is an explicit true or false and that read-only tools are never destructive.

## [3.24.0] - 2026-12-27

### Added
- **Chat websites connect to refhub's MCP server: refhub's own OAuth server** (part of #102). claude.ai and ChatGPT connect remote servers only through OAuth. The access token they get is **a refhub API key**, made with what the user chose on refhub.io's consent page. So scopes, vault limits, revocation, the rate limit and the audit log work as for any key, and the app never holds a Supabase token. Supabase's own OAuth server is not used: its tokens are full Supabase sessions.
  - **Discovery:** `GET /.well-known/oauth-protected-resource` (and `…/mcp`), `GET /.well-known/oauth-authorization-server`. `/mcp`'s 401 now points at the first: `WWW-Authenticate: Bearer realm="refhub", resource_metadata="…"`. The documents name `REFHUB_API_BASE_URL` or Netlify's `URL`, never the request's Host.
  - **`POST /oauth/register`:** dynamic client registration, public clients. 1 to 10 redirect addresses, https or http on localhost.
  - **`GET /oauth/authorize`:** PKCE S256 required, the redirect must match exactly. Any mistake gets refhub's error page, never a redirect, because registration is open (RFC 9700 §4.11.2). Otherwise the browser goes to `refhub.io/oauth/consent?request=…`.
  - **Names aren't trusted:** the consent data has `verified`, true only when the return host is a known chat app's (`claude.ai`, `chatgpt.com`, `chat.openai.com`). The key's label names the host: "Claude via claude.ai (connected app)".
  - **`POST /oauth/token`:** the code and verifier, form or JSON, answering `{ access_token, token_type: "Bearer", scope }`. Codes are single use, hashed and last 10 minutes, and the code is claimed before the key is made. Approving the same app again revokes its previous key.
  - **The consent page's routes**, signed in only: `GET /api/v1/oauth/requests/:requestId`, `POST …/approve` with `{ scopes, vault_ids }` (vaults checked as for keys), and `POST …/deny`.
  - **Limits:** per IP, register 10, authorize 30 and token 30 a minute. These refuse even in the API's default `log` mode; only `off` disables them. Bodies are capped at 16 KB and redirect addresses at 2,048 characters. Starting a sign-in clears ones that ended over a day ago.
- **API keys list `oauth_client_id`:** the chat app a key was made for, or null.

### Changed
- Making a key's row and vault limits is one function, `createManagedKey`, shared by `POST /keys` and the token exchange.

## [3.23.0] - 2026-12-27

### Added
- **refhub as a remote MCP server: `POST /mcp`** (#102). AI apps (Claude Code, Claude Desktop through `mcp-remote`, Cursor, and other clients that can send a header) get refhub's 34 agent tools, authenticated by a refhub API key. Stateless Streamable HTTP, on the official SDK (`@modelcontextprotocol/sdk` 1.32), as a Netlify function (`functions/mcp.mjs`, `src/mcp/server.js`).
  - **The tools** (`src/tools/agent.js`, `workflows.js`, from the registry): vaults, papers (search across all papers or one vault, add, update, star, remove), tags, sections, relations, inbox, Semantic Scholar discovery, PDFs (outline, text, attach from a URL, download link), the activity log, and two batch-capped workflows, `enrich_papers` and `suggest_relations`. bibbi's 17 tools are a subset, with bibbi's own wording, unchanged.
  - **Every call is a real API request** with the key, through the API's handler: scopes, vault limits, input checks, RLS, the rate limit and the audit log apply. Audit entries note `via: "mcp"`, the client and the tool, with the client's IP and user agent.
  - **Listing:** the key's scopes decide the tools listed; `?tools=read` serves read tools only.
  - **Asking first:** permanent or exposing actions need `confirm: true`. Arguments are checked against each tool's input first, and unknown actions are refused.
  - **Never tools:** deleting or archiving a vault. Results are capped at 50 000 characters.
  - **Instructions:** the refhub-skill guardrails bibbi follows, with a note on what's different here.
- **Batch workflows page:** `enrich_papers` and `suggest_relations` take `offset` and answer `next_offset`, so calling again reaches every paper.
- **Size cap holds:** a result is never over 50 000 characters, quote-heavy text included.
- **`add_papers` says which paths skip papers the vault has** (DOI and BibTeX imports; papers given as fields are added as they are). It tags in batches of 50, and reports a failed tagging (`tag_error`) without hiding what was added.
- **OpenAPI:** each API-key operation lists the MCP tools that use it (`x-refhub-tools`), or why it isn't a tool (`x-refhub-not-a-tool`).
- `handler(event, { auditMetadata })` for calls made inside the API; a caller's note never replaces the logged route.

## [3.22.1] - 2026-12-27

### Changed
- **bibbi's tools come from one tool registry** (`src/tools/`, part of #102), the base for the MCP server's tools. What bibbi's model sees is unchanged: its 17 tool definitions and their wiring are pinned byte for byte (`tests/bibbi-tool-definitions.test.js`, taken before the move).
  - `src/tools/read.js`: the 10 read tools. `src/tools/composite.js`: the 7 propose tools, as composite entries under the agents' names (`tag_papers`, `relate_papers`, `capture_to_inbox`, `update_paper`, `set_paper_state`, `arrange_sections`, `update_vault`), each with the proposal kind it plans.
  - `src/tools/fields.js` builds tool inputs from the route schemas, cleaned of what models and MCP clients can't use (the API's error codes, read-only fields, nullable type arrays, top-level conditions).
  - `applyPlan` (`src/bibbi/proposals.js`) is the apply half of a proposal, taken out of bibbi's approval so MCP's composite tools can run plan, then apply.

## [3.22.0] - 2026-12-27

### Added
- **`POST /api/v1/vaults/:vaultId/tags/apply`:** adds and removes tags across up to 50 papers in one go, all or nothing (part of #102), through refhub.io's `tag_papers`. Tags to add come as ids or names; a name the vault lacks is created in the same transaction. Answers with what changed.
- **`POST /api/v1/vaults/:vaultId/sections/arrange`:** the owner makes, renames, orders and fills sections, and removes some, in one call, all or nothing, through refhub.io's `arrange_sections`.

### Changed
- `tags/attach`, `tags/detach` and `PATCH /items/:itemId` with `tag_ids` (and bulk upsert's `tag_ids`) go through the database functions too (`tag_papers`, `set_paper_tags`), so a failure part-way changes nothing.
  - Requests and answers are as before. Attach and detach take any number of tags, in batches of 10, each all or nothing.
  - Error messages changed wording. For example, the 404 reads "A paper isn't in this vault", and `400 invalid_tag_ids` no longer lists the ids.
  - These writes read who is acting. So without the signing key (when routes fall back to the service role) they answer `503 writes_unavailable` before writing anything; in bulk upsert, an existing paper's `tag_ids` becomes that item's error, and new papers still go in. Before, they ran as the service role.
- In bulk upsert, a paper whose tags couldn't be saved says so ("You can't change this paper's tags", "A tag isn't one of this vault's"), instead of the generic "You can't add papers to this vault". Its fields are saved.
- A database error inside these writes never passes raw database text (a table name, an RLS message) on to the client (#12). Only the functions' own messages are shown.
- bibbi's tag card applies with one `tags/apply` call, and its section card with one `sections/arrange` call. Before, they made many calls, and a failure part-way left them half done. A section the card would remove that is gone already is left out, not an error.
- `src/generated/database.ts` synced.

### Fixed
- **Attaching tags a paper partly has now adds the rest.** Before, the insert failed on the tag already there and added none, while answering 200. bibbi's tag cards went through this.
- Replacing a paper's tags no longer leaves it with none when the write fails part-way.

## [3.21.1] - 2026-12-27

### Fixed
- **Sharing a private vault no longer ignores a failed switch to protected.** The first share of a private vault makes it protected, or the person shared with can't open it. That update's error was ignored, so the API answered 201 for a share that didn't work. Now the share is taken back out and the error surfaces (500). Doing both in one database function is part of the multi-row-writes work (#102).
- `tests/fixtures/refhub-skill-SKILL.md` refreshed to refhub-skill 3.3.0 (no more `410 route_removed`). bibbi's guardrail pin stays at 3.2.3: its sections are unchanged.

## [3.21.0] - 2026-12-27

### Added
- **`GET /api/v1/search`: search all papers you can read** (part of #102): your library, your vaults and vaults shared with you, one entry per paper. It goes through refhub.io's `list_library_papers`, the function behind the web app's All papers, so it gives the same list.
  - Each entry has the paper's fields, `is_library_record`, `vaults` (`{ id, name }`), `copies` (`{ id, vault_id }`, the item ids for the vault routes), `tag_ids` and `relation_count`.
  - Filters as the vault search: `q` (every word, matched as in the web app), `author`, `year`, `doi`, `tag`, `type`. `sort` is `created_at`, `year` or `title`.
  - Paged by cursor (`per_page` up to 100, then `cursor=<meta.next_cursor>`); `meta.total` counts every match.
  - A key limited to some vaults searches only those (refhub.io 3.17.1's `p_vault_ids`). `meta.scope` says what was searched. Such a key never sees a library record, a paper in no vault, or another vault's id.
  - The route reads as the caller, so without the user-scoped client it answers `503 search_unavailable` instead of an empty list.
  - Measured locally on a 5,564-paper library: about 0.8 s a page (1.0 s with an author filter and title sort), 0.16 s for a key limited to a 2,500-paper vault.
- README contract, route list and `docs/API_USAGE.md` section; `api-routes.json` and `api-openapi.json` regenerated.

### Changed
- **The vault search's words match as the web app's vault view does**, so the API (and the CLI) and the web app list the same papers. `GET /vaults/:vaultId/search` and `/items` with `q` now go through refhub.io's `vault_paper_matches`, the function behind the web app's vault list, instead of `search_vault_paper_ids`. Only papers with every word come back: no "most words" fallback when none has them all. They sort like any list (newest first unless `sort` is given) rather than by number of words matched.

### Removed
- **The 410 `route_removed` signposts for the root discovery paths** (`/recommendations`, `/references`, `/citations`, `/lookup`, `/doi-metadata`, `/search`), removed as routes in 3.0.0. No refhub client calls them: the web app, CLI and extensions use `/semantic-scholar/<name>`, and none of their histories ever called the root paths. `GET /api/v1/search` is the new search.

## [3.20.2] - 2026-12-26

### Fixed
- **The README and the usage guide describe the API as it is now** (docs drift after 3.12–3.20).
  - **README route list:** it lacked `PATCH /keys/:keyId`, the 8 `/semantic-scholar/*` data routes, `pdf/outline`, `pdf/text` and `items/:itemId/references`, and the public `/routes` and `/openapi.json` are now listed. New **`tests/readme-routes.test.js`** pins the list to the router, both ways.
  - **README contracts:**
    - a new "input, errors and responses" section (`unknown_field`, `invalid_<thing>_id`, `details.fields`, complete responses);
    - pagination: a malformed `per_page` is a 400, and the changes feed is in the table;
    - search: `q` is the word search, `author` the partial match;
    - vault create/update fields; share `name`; relation moves; curation fields and `tag_ids` on add/upsert; the changes feed;
    - `PATCH /keys/:keyId`, and the new key columns;
    - the PDF reading routes.
  - **`docs/API_USAGE.md`:** `openapi.json` and what the drift checks read; the snapshot files; author search; inbox accept's `item`; renaming a key; a "typical error" for input that doesn't match.
  - **`AGENTS.md` / `CONTRIBUTING.md`:** how a route declares its input and output (schemas, `enforce`, complete responses, snapshot, README list).
- **`docs/V2_ROADMAP.md` is gone**: the v2 plan shipped (the README and `docs/API_USAGE.md` document what exists), and the docs keep only what says how to use, run or extend the API. Its "not built" ideas are listed in the PR that removed it.
- **bibbi's guardrails are pinned to refhub-skill 3.2.3** (closes #137, opened by the daily skill-drift check). The skill's guardrail changed from "never send visibility to `PATCH /vaults/:vaultId`" to "never resend an `unknown_field` request unchanged". bibbi's prompt had neither rule: it doesn't call that route, and "don't retry the same call blindly" covers the other. So only the version it names and the fingerprint change. The test fixture is the skill's current `SKILL.md`.

## [3.20.1] - 2026-12-26

### Changed
- **The handlers no longer repeat the input checks their route schemas make** (part of #101). Every route checks its input before its handler runs (3.20.0), so 45 copies of the same shape checks in the handlers could never be reached: required fields, types, enums, non-blank names and labels, non-empty lists, ids that must be uuids. They're gone, and each refusal is pinned at the router in `tests/enforced-routes.test.js`, with the code the handler gave. Kept in the handlers:
  - business rules: a public vault needs a slug; a relation's two papers must differ; owner-only fields; a key's fixed fields; "nothing to change"; how many papers fit in one request;
  - checks that depend on another field (a manual inbox capture needs a title);
  - checks that parse a value (a valid URL, a valid date);
  - the invalid-JSON checks, which a base64 body still needs.
- Handler tests of the removed copies are gone; the router tests cover each case.

### Fixed
- **A bad entry inside a list, or a field of a nested object, answers its list's or object's own code**, not the generic `invalid_request`. For example, a malformed id in `tag_ids` on an import now answers `invalid_body`. The validator uses the nearest enclosing `x-error-code` when the failing check has none.

## [3.20.0] - 2026-12-26

### Changed
- **bibbi's routes now refuse input their schemas don't take; with them, every API route checks its input** (part of #101). These are the 13 session routes for bibbi: settings, models, conversations (list, create, read, rename, delete, export), proposals (approve, reject, approve several) and tool calls.
  - A field a route doesn't take answers 400 `unknown_field`; a malformed conversation or proposal id answers `invalid_conversation_id` / `invalid_proposal_id`.
  - Bad values keep their codes (`invalid_body`, `invalid_title`, `invalid_query`).

### Fixed
- **A tool call's id is the model's own id** (`call_…`, `chatcmpl-tool-…`, `toolu_…`), not a uuid. The tool-call route's schema described it as a uuid, which would have refused every tool call once enforced. It now takes any id up to 200 characters, and an unknown one still answers 404 `tool_call_not_found`.

## [3.19.0] - 2026-12-26

### Changed
- **The account routes now refuse input their schemas don't take** (part of #101). That's 18 session routes behind the web app's account pages: `/keys` (list, create, rename, revoke, delete), `/provider-keys`, `/google-drive` (status, connect, folder, unlink, and the three PDF routes under it), `/publications/:publicationId/pdf/session|complete` and `GET /audit`.
  - A field a route doesn't take answers 400 `unknown_field`; a malformed key, vault, paper or publication id answers its own `invalid_*_id`.
  - Bad values keep their codes (`invalid_label`, `invalid_scopes`, `invalid_expires_at`, `invalid_vault_ids`, `missing_file_id`, `invalid_query`, …). A malformed id inside `vault_ids` now answers `invalid_vault_ids`, not the generic `invalid_request`.
  - Callers checked first: the web app is the only one. Its calls were made from its own modules in a real browser against these routes (create, list, revoke and delete a key; list and save provider keys; Drive status and connect), and its account page lists keys and shows the Drive status. The CLI, the extension and bibbi don't call these routes.

## [3.18.0] - 2026-12-26

### Changed
- **The inbox and Semantic Scholar routes now refuse input their schemas don't take** (part of #101). That's 24 routes: the 7 inbox routes, the 8 `/semantic-scholar/*` routes for API keys and the same 8 for a signed-in session (which the web app uses), and `GET /extension/google-drive-status`.
  - A field a route doesn't take answers 400 `unknown_field`; a malformed inbox item id answers `invalid_inbox_item_id`.
  - Bad values keep their codes (`invalid_body`, `invalid_query`, `invalid_limit`, `invalid_paper_id`, `invalid_lookup_request`, `invalid_doi`), now with `details.fields`.
  - Callers checked first: the web app's five Semantic Scholar request shapes (lookup, references and citations, recommendations, search, DOI metadata; never more than 25 a page), the CLI's inbox and discover commands, the extension's DOI lookup and Drive status, and bibbi's inbox proposals. bibbi's references (up to 100) call the handler directly and aren't affected.
## [3.17.1] - 2026-12-26

### Fixed
- **Search's `author` filter matches part of a name**, in any case and word order, accents ignored: `author=smith`, `SMITH` and `john smith` all find "Smith, John", and `gartner` finds "Gärtner". Every word must be in the same author ("John Doe" doesn't match a paper by Smith, John and Doe, Jane). It used to match only one whole author entry exactly. Applies to `GET /vaults/:vaultId/items` and `/search`.
- **A tag on many papers no longer breaks search.** The tag filter put every tagged paper's id in one request, and past about 250 ids that answered 500 (PostgREST's "URI too long"). The tag and author filters now read papers in batches of ids, then sort and page them as a list does.

## [3.17.0] - 2026-12-26

### Changed
- **Papers now refuse input their schemas don't take** (part of #101). This covers 20 routes: the paper list, search, read, add, update, delete, upsert, import-preview, `items/state`, the DOI, BibTeX and URL imports, the item PDF routes (upload, session, complete, content, outline, text), references and `/pdf-metadata`.
  - A field a paper doesn't have answers 400 `unknown_field`, naming it (`body.items.0.titel`); a malformed vault or paper id answers `invalid_vault_id` / `invalid_item_id`.
  - Mistyped values answer `invalid_body` / `invalid_query` with `details.fields`. That includes **`year` sent as text** (`"2024"`), which Postgres used to convert quietly, and `authors` as one string, which the database used to refuse with a 5xx.
  - Adding a paper without a title (or a blank one) still answers `invalid_item`, as before. **Upsert and its preview still report a paper without a title in their per-paper results** and save the rest; only a wrong type or an unknown field refuses the whole request.
- Callers checked before switching it on:
  - every refhub CLI paper and import command, run for real;
  - what every released extension sends (1.0.0, 2.0.0, 2.0.1: nine captured fields and the PDF bodies with `cookie_header`/`referer`; 3.0.0: up to 18 fields plus `tag_ids`);
  - `discover add` and `enrich`;
  - bibbi's tools and proposals. A malformed id from the model now comes back as `invalid_item_id`, so it can tell it used the wrong id.

## [3.16.0] - 2026-12-26

### Changed
- **Every response carries every property its object has** (part of #101).
  - **Papers**, wherever a response has them, now carry `tag_ids` (sorted; `[]` when none), `drive_pdf_url` (`null` when none), `updated_by` and `detached_at`. That's reading one paper, the paper list, search, changes, the vault read, add, upsert (created and updated), and the DOI, BibTeX and URL imports. Before, only reading a paper, an update and the vault read had the Drive link, and no paper response had `tag_ids`. One function, `completePapers`, completes them all.
  - **Tags** gain `vault_id` and `user_id`, **shares** `vault_id` and `shared_by`, **inbox items** `user_id`, and **API keys** `owner_user_id` and `created_by`.
  - A guard test compares each response's columns with the generated database schema, so a column added later can't go missing silently. The one column kept out on purpose is listed there with the reason: an API key's `key_hash`.
- **A fetched object can always be sent back to its update route.** The output schemas list every property, and every update route takes every property its object returns (settable or read-only, never `unknown_field`). A test pins both.
- **The changes feed pages** (`GET /vaults/:vaultId/changes`): `page` and `per_page`, with `total`, `page` and `per_page` in `meta`. A page holds up to 1,000 papers by default, so a vault with fewer changes gets everything in one answer, as before. Past 1,000, `meta.total` says there's more; PostgREST used to stop there without saying so.
- **Inbox actions answer with the whole object.** Accept adds `item`, the filed paper, complete, next to its two ids. Merge, reject and postpone answer with the whole inbox item instead of a few of its fields.
- **`PATCH /keys/:keyId` takes a fetched key sent back whole.** Unchanged `scopes`, `expires_at` and `vault_ids` are fine. Only a different value answers `immutable_field`. Scopes and vault limits are compared as sets, expiry as a time.

## [3.15.0] - 2026-12-26

### Changed
- **Vaults and shares now refuse input their schemas don't take** (part of #101): the 15 routes for vaults, their visibility, archive, shares, stats, changes, audit and export.
  - A field the route doesn't take answers 400 `unknown_field`, naming it; a malformed vault or share id answers `invalid_vault_id` / `invalid_share_id` instead of a 5xx.
  - Bad values keep their codes (`invalid_body`, `unsupported_format`, `invalid_query`), now with `details.fields`.
  - **One read changes:** an audit `page` or `per_page` that isn't a positive whole number (`per_page=abc`, `0`) now answers 400 `invalid_query`; it used to fall back to the default quietly. A `per_page` above the maximum is still capped, and unknown query params are still ignored.
  - Callers checked first: every refhub CLI vault, share, stats, changes, audit and export command was run against these routes; bibbi's visibility proposal and vault list fit the schemas; the extension only lists vaults; the web app doesn't call them.

## [3.14.0] - 2026-12-26

### Changed
- **Tags, sections and relations now refuse input their schemas don't take** (part of #101): the first route groups switched from describing their input to enforcing it, before the handler runs.
  - A field the route doesn't take answers 400 `unknown_field`, naming it (`body.colour`), instead of being ignored.
  - A malformed id answers 400 with the id's own code (`invalid_vault_id`, `invalid_tag_id`, …) instead of a 5xx from the database.
  - Bad values keep the codes they had (`invalid_body`, `invalid_relation_type`, `invalid_json`), now with `details.fields` saying which field and why.
  - Callers checked first: every refhub CLI tags/sections/relations command was run against these routes, and the CLI, the extension, the web app, the skill's documented bodies and bibbi only send what the schemas take.
- **bibbi's internal route calls are checked the same way** (`refuseInvalidInput` in the router, used by both the router and `callRoute`), so an approved proposal can't send a route what a request couldn't.

## [3.13.0] - 2026-12-26

### Added
- **`PATCH /keys/:keyId`** renames a refhub API key or changes its description (session only). A key's scopes, expiry and vault limits never change: sending `scopes`, `expires_at` or `vault_ids` answers 400 `immutable_field`, naming them, because that needs a new key. The key's other fields sent back (`id`, `key_prefix`, `created_at`, …) are accepted and ignored.

### Fixed
- **Create and update routes take every property their object can have** (part of #101). Fields that were silently dropped:
  - **Vaults:** create now saves `category`, `abstract` and `bibbi_allowed` (the CLI's `vaults create --category/--abstract` were dropped). Update also takes `visibility`, `public_slug` and `bibbi_allowed`, by the visibility route's rules (public needs a slug, private clears it); the rules live in one place now.
  - **Papers:** adding and upserting take the curation fields (`section_id`, `section_position`, `featured`, `featured_note`), with the same vault-owner check as an update; a section must be the vault's. **Upsert now applies `tag_ids`**, which it dropped: a new paper gets them in the same transaction, an updated one has its tags replaced, as on a single update.
  - **Shares:** update can change the name shown for someone (`name`), not only the role.
  - **Relations:** update can move a relation to other papers, with create's checks (both in the vault, not the same paper, `relation_exists` for a pair that already has one).
  - **bibbi chats:** create takes a `title` (rename's rules); without one, the first message names it, as before.
- The route schemas list the new fields.

## [3.12.1] - 2026-12-26

### Added
- **Every route is described** (part of #101): a one-line `summary`, `input` schemas (path parameters, query, body) and `output` schemas by status, in `src/schemas/` (account, bibbi, discovery, inbox, papers, pdf, relations, sections, tags, vaults). `/api/v1/openapi.json` now describes all of them; Redocly's linter finds it valid. Nothing is enforced yet: requests are handled exactly as before.
  - Write bodies list exactly the fields each route reads (`additionalProperties: false`); an update's read-only fields (`id`, `vault_id`, `created_at`, `version`, …) are marked `readOnly`: accepted, never applied. Queries leave unknown parameters alone.
  - Malformed ids are given their own codes for later (`invalid_vault_id`, `invalid_item_id`, `invalid_tag_id`, …); today they reach the database and fail there with a 5xx.
  - Outputs can name their media types (a vault's BibTeX export, a chat's Markdown export).
- **Tests keep the schemas honest.** `tests/route-schemas.test.js` requires a summary, a success output and path-parameter schemas on every route, compiles every schema, and keeps relation types and paper fields in step with the handlers. Route tests check their success responses against the route's output (`expectRouteOutput`), and every response that goes through the handler in any test is checked too (`tests/setup-output.js`).

### Changed
- Request checks (still switched off): Ajv takes union types and "one of these fields" (`anyOf` + `required`), and a field's own error code leads over the generic `invalid_request`.

## [3.12.0] - 2026-12-26

### Added
- **`GET /api/v1/openapi.json`**: the API described as OpenAPI 3.1 (part of #101), built from the router's tables, public like `/routes`. Each operation carries its scope (`x-refhub-scope`), how it's signed in (API key, session or both), its path and query parameters, and, where a route declares them, its request body and responses. `api-openapi.json` is the committed copy; `npm run routes:snapshot` writes it with `api-routes.json`.
- **Route schemas.** A route can declare `summary`, `input` (JSON Schemas for path parameters, query and body) and `output` (by status). `src/schemas/` holds them; the tag routes (`GET`/`POST /vaults/:vaultId/tags`) are described as the first ones, and their tests check real responses against `output` (`tests/helpers/output.js`).
- **Request checks, ready but not switched on.** A route marked `enforce: true` has its input checked before its handler (`src/schemas/validate.js`, Ajv): a mismatch answers 400 with the field's own code (`x-error-code` in the schema, so codes like `invalid_limit` stay), `unknown_field` for a body field the route doesn't take, or `invalid_request`, and `details.fields` lists `[{ field, problem }]` (`details` stays an object, as on the API's other errors). Query strings are read as their declared types, and unknown query parameters are ignored. No route is enforced yet: that comes per route group, after checking what each client sends.

### Changed
- The route list (`/routes`, `api-routes.json`) includes `/openapi.json`.

## [3.11.6] - 2026-12-25

### Fixed
- **Keywords on separate lines import as separate keywords** (refhub-io/refhub.io#492), as in refhub.io 3.16.11: a line break in `keywords` or `mendeley-tags` separates keywords like a comma or semicolon (EndNote writes one per line). Three new cases in the shared `tests/fixtures/bibtex-import-golden.json`.

## [3.11.5] - 2026-12-25

### Fixed
- **HTML entities from paper providers are decoded.** Semantic Scholar and CrossRef send venues like `Information Processing &amp; Management`; discovery results showed that text as is, and adding the paper stored it. Titles, venues and journals, author names and abstracts from Semantic Scholar, OpenAlex, CrossRef and DataCite are now decoded once where they enter refhub (`src/htmlEntities.js`). Abstracts drop markup first, so an escaped `&lt;b&gt;` stays text. Papers stored before this keep what they have.
## [3.11.4] - 2026-12-25

### Fixed
- **BibTeX import reads other reference managers' exports cleaner** (refhub-io/refhub.io#492), the same as refhub.io 3.16.9:
  - Page ranges are stored with an en dash (`921--928` and `921-928` → `921–928`); BibTeX exports write `--`.
  - Keywords split on semicolons as well as commas (Paperpile).
  - Mendeley's `mendeley-tags` are kept as keywords, merged without repeats, and no longer reported as skipped.
  - EndNote's `type` is dropped when it only repeats the entry type.
- `src/bibtexFields.js` holds these rules, kept in step with refhub.io's `src/lib/bibtexFields.ts`. The new shared fixture `tests/fixtures/bibtex-import-golden.json` (identical in refhub.io) pins both parsers, and `bibtex-golden.json` gained two page-range export cases.

## [3.11.3] - 2026-12-24

### Fixed
- **DOI lookups find arXiv and repository DOIs.** `doi-metadata` and the import and inbox lookups (`resolveDoiMetadata`) ask DataCite, which needs no key, right after CrossRef. arXiv, Zenodo and other repositories register their DOIs with DataCite, so an arXiv DOI (`10.48550/…`) came back empty and the paper was saved under its bare DOI. `meta.provider` is `"datacite"` when it answers.
- **Abstracts are plain text.** CrossRef's JATS markup and indentation are dropped and whitespace squeezed (`cleanAbstract`), for DataCite's too. Abstracts used to keep a record's leading spaces and line breaks.
- **bibbi can read PDFs whose text layer carries NUL characters.** Saving the extracted text failed with Postgres `22P05` (jsonb can't hold `\u0000`), so bibbi reported the paper as unreadable; FlashAttention's arXiv PDF was one. `cleanPages` now drops NUL and other control characters, keeping line breaks and tabs.
- **`POST /inbox/:id/merge` merges into vault copies that have no library record** (forks, imports). It files the item in `filed_vault_publication_id` when its duplicate is such a copy (refhub.io 3.15.6), and returns both columns. Inbox items list the two new columns.

### Changed
- `src/generated/database.ts` is synced with refhub.io 3.15.6 (`inbox_items.duplicate_of_vault_publication_id`, `filed_vault_publication_id`).

## [3.11.2] - 2026-12-24

### Changed
- `src/generated/database.ts` is synced with refhub.io's types, which now include `merge_duplicate_papers` (refhub.io 3.15.4). The API doesn't call it; the sync keeps the Database types check green.

## [3.11.1] - 2026-12-24

### Changed
- **bibbi's guardrails are updated from refhub-skill 1.5.6 to 3.0.2**, adapted to bibbi's tools (refhub-io/refhub.io#447). New rules:
  - a tag a proposal would create is named in it;
  - a vault the user can only view takes no proposals, so don't retry;
  - never claim a tool does what it doesn't, or work around a missing one;
  - changes that reach other people (visibility, curated sections, starring or reading status in a shared vault) are said in the proposal;
  - the full "not available" list from the skill (deleting or restoring a vault, bulk relation import and direct database access are new).

### Added
- **A daily check that bibbi's guardrails stay in step with the skill** (rule 11 of refhub.io's engineering rules: contracts across repos are checked).
  - `src/bibbi/prompt/skill-guardrails.json` pins the skill version and a fingerprint of its "Guardrails" and "Not yet implemented" sections.
  - `scripts/check-skill-guardrails.mjs` compares the pin with the live `SKILL.md`; `--pin` re-pins after an update.
  - `.github/workflows/skill-drift.yml` runs it every day and opens an issue on drift, or comments on the open one.
  - `tests/skill-guardrails.test.js` checks the extraction, the fingerprint against a 3.0.2 fixture, and that the prompt names the pinned version.
  - Before, the guardrails' own comment said such a check existed, but none did.
- `src/generated/database.ts` is synced with refhub.io's types, which now include fork sync (refhub.io 3.15.0).

## [3.11.0] - 2026-12-24

### Added
- **Rename a bibbi chat** (refhub-io/refhub.io#447): `PATCH /bibbi/conversations/:id` with `{ title }`.
  - The title is trimmed, with runs of whitespace collapsed; it must then be 1–120 characters, else `400 invalid_title`.
  - Only the user's own live chat can be renamed (`404 conversation_not_found` otherwise).
  - A chat is still named after its first message, and one that has a name keeps it through later messages.
- `api-routes.json` snapshot updated (97 routes), plus the README route list and `docs/API_USAGE.md`.

## [3.10.1] - 2026-12-24

### Changed
- bibbi's prompt asks it to put LaTeX in a fenced code block marked `latex`, so the chat shows it highlighted with a copy button (refhub-io/refhub.io#447). Found testing with qwen3-coder: it wrote its LaTeX paragraph as plain text.

## [3.10.0] - 2026-12-24

### Added
- **bibbi cites with bibkeys in LaTeX** (refhub-io/refhub.io#447).
  - `search_papers` and `get_paper` give each paper a `bibkey`: the stored `bibtex_key`, or else the key the vault's BibTeX export makes up (`generateBibtexKey`), so a `\cite{}` matches the user's `.bib` file.
  - A prompt rule: in LaTeX, cite with `\cite{<bibkey>}` and never the paper id. Outside LaTeX, `[[item:<id>]]` stays.
  - `find_papers` results (papers outside the library) get no bibkey.

### Fixed
- Version order: the multi-paper tags change shipped after 3.9.0 but was numbered 3.8.1 when merge conflicts were resolved. It's renumbered 3.9.1 below, and this release continues from there.

## [3.9.1] - 2026-12-23

### Changed
- **bibbi tags several papers in one suggestion** (refhub-io/refhub.io#447).
  - `propose_tags` takes `item_ids` (up to 50 papers, all getting the same tags) as well as `item_id`.
  - Several papers make one card: its summary names the first three and how many more, and its payload lists `item_ids` and their `titles`.
  - Approving tags each paper and creates a missing tag once. An older proposal stored for one paper (`item_id`) still applies.
  - The prompt asks for one `propose_tags` per set of papers, deciding from what `search_papers` already shows, and saying exactly how many papers each card covers.
- Found testing with a real model (qwen3-coder): it made one card per paper, one per tool step, ran out of steps after 3 of 5 papers, and then said it had tagged all 5. With this change it made one card for all 6 matching papers.
## [3.9.0] - 2026-12-23

### Changed
- **Search by words** (refhub-io/refhub.io#447, found testing bibbi with a real model). `q` on `/vaults/:vaultId/search` and `/items` used to match only as one phrase in the title or abstract, so a question in plain words (bibbi's searches) found nothing. It now goes through refhub.io's `search_vault_paper_ids`: papers with every word, in any order, in the title, abstract, authors, venue or keywords, ignoring filler words, with part of a word matching. When none has every word, it returns the ones with the most words. Results are best first unless `sort` is given, and paging and the tag, author, year, DOI and type filters work as before. Needs refhub.io's migration `20261231000000_word_search.sql` applied first.
- `src/generated/database.ts` synced with refhub.io's types (the new search functions).
- bibbi's prompt now says what search does: it finds papers with all the words, or the most of them, best first. The line from 3.8.0 saying it matches one phrase is gone.
## [3.8.0] - 2026-12-23

### Added
- **bibbi reads PDFs** (refhub-io/refhub.io#447, slice 3).
  - New read routes:
    - `GET /vaults/:vaultId/items/:itemId/pdf/outline`, which lists the paper's sections with their pages;
    - `GET …/pdf/text`, which returns a section or a page range as text with `[p.N]` markers, in parts of at most 8,000 characters;
    - `GET …/references`, from Semantic Scholar (by DOI, an arXiv DOI by its arXiv id, else by title, up to 100), else parsed from the PDF. Each reference says which papers in your vaults it matches.
  - The routes run as the service role and check vault access with `resolveVaultAccess`. Matches respect an API key's vault limits.
  - New tools for bibbi: `pdf_outline`, `read_pdf` and `paper_references`. The prompt now describes a drill-down:
    - a mention (`[[item:<id>]]` in your message) points at a paper directly;
    - otherwise bibbi narrows down by metadata, then reads outlines, then only the sections a question needs;
    - it opens at most 8 PDFs per question;
    - it cites pages (`[[item:<id>|p.6]]`) and suggests cited papers for the inbox.
- `src/bibbi/pdfText.js` extracts text per page with `unpdf` (a pdf.js build for servers), drops running headers and footers, joins hyphenated words, and finds sections by their headings. On 6 sample papers (two-column IEEE/Elsevier, arXiv, HAL, a 1995 journal paper), this took 0.3–0.7 s and about 110–130 MB.
- `src/bibbi/pdfSource.js` takes your own Drive copy, else the paper's `pdf_url`, and keeps the text in refhub.io's `bibbi_pdf_texts` for 7 days, re-reading a Drive file that changed. The daily `bibbi-cleanup` job deletes expired rows. Needs refhub.io's migration `20261230000000_bibbi_pdf_texts.sql`.
- `docs/API_USAGE.md` documents the three routes.

### Changed
- `get_paper` points at `pdf_outline` for the text, and the prompt no longer says bibbi can't read PDFs.
- Drive file metadata includes `modifiedTime`.
- `normalizePaperListRequest` takes a higher limit for internal callers. The public `/semantic-scholar/*` routes stay at 25.
- Stored tool results that are too long drop references off the end of a list, as they already did for papers.
- A chat's title shows a mentioned paper (`[[item:<id>]]`, from the chat's @) as `@` and its title, not the marker.
- `api-routes.json` now lists 96 routes.
- A question gets 10 tool rounds, up from 8, so a drill-down fits for a model that calls one tool at a time. The prompt asks bibbi to call several tools at once. When the rounds run out, the model is told to answer from what it has read, and a tool call written out as text (as qwen3-coder did once in testing) is kept out of the saved answer, with a line that bibbi ran out of steps.

### Fixed (found testing with a real model)
- A reference parsed from a PDF could "match" the citing paper itself: an IEEE running header with the paper's title had landed mid-column in the References. Long running headers are now removed wherever they appear on a page, and a paper's references never match the paper itself.

## [3.7.0] - 2026-12-23

### Added
- **Route list** (refhub-io/refhub.io#445, first step of #101): `GET /api/v1/routes` lists every route, with its method, path, auth (`session`, `api_key`, `none`), scope and deprecation. It's public and cached for 5 minutes. It's built from the router's tables, so it can't drift from what the API serves. The CLI and the skill check the routes they use against it.
- Routes can be marked `deprecated: { since, removal, replacement? }`. The list shows it, so clients are warned before a route goes.
- `api-routes.json`, the committed copy of the list, regenerated by `npm run routes:snapshot`. `tests/route-list.test.js` fails when it doesn't match the router, so removing or changing a route is a visible change in review.
- `docs/API_USAGE.md`: the route list and the compatibility rule (a route is deprecated for at least one minor release before removal, and removals happen only in a major).

## [3.6.1] - 2026-12-23

### Security
- A paper's notes, reading state and star are for its vault's members only (refhub-io/refhub.io#463). An API key reading a public vault its owner doesn't belong to got them. The routes a viewer can call now read papers through refhub.io's `readable_vault_publications`, which blanks them (`notes: null`, `reading_state: "unread"`, `important: false`) for anyone outside the vault: get an item, search, vault stats, changes, read a vault, export, relations, import preview, and a paper's PDF. Members get them as before. Needs refhub.io's migration `20261229100000_readable_vault_publications.sql` applied first: without the view these routes fail.
- `src/generated/database.ts` synced with refhub.io's types (the view).

## [3.6.0] - 2026-12-22

### Added
- **bibbi proposes curated sections and visibility** (refhub-io/refhub.io#447), on vaults the user owns (others get `owner_only`, checked again on approval). Needs refhub.io's migration `20261228000000_bibbi_proposals_sections_visibility.sql`.
  - `propose_sections`: a whole layout, from scratch (`remove_others`) or reworking the user's sections. Each section is new or an existing one renamed or kept, with its papers in order; a section's papers become exactly the listed ones. Approving creates/updates sections, moves papers through the item route, and removes only the sections the proposal listed.
  - `propose_visibility`: private, protected or public. Going public keeps the vault's link name or makes one from its name, skipping taken ones.
  - `list_sections` reads a vault's sections; `search_papers` gives each paper's `section_id`, and `list_vaults` each vault's `visibility`.
  - bibbi's instructions: lay out sections by tags and themes, say what it adds, renames or removes; propose visibility only when asked, and say that public means anyone can read it.

### Changed
- Tool argument checks accept lists of objects where a tool's schema says so.

## [3.5.1] - 2026-12-22

### Fixed
- bibbi's tool results stay valid JSON when they're too long to store (refhub-io/refhub.io#447). Results over 12,000 characters were cut mid-way and marked `…[truncated]`, which a page of 20 papers with abstracts easily reached. The model then saw broken JSON, and the web chat couldn't read the papers in it, so its citations showed as "[paper not in your vaults]". Now long text (abstracts, notes) is shortened first, and if that isn't enough, papers are dropped off the end of the list with `truncated: true` and a note saying how many fit. Text that isn't JSON is cut as before.

## [3.5.0] - 2026-12-22

### Added
- **bibbi proposes, the user approves** (refhub-io/refhub.io#447). Five propose tools: tags on a paper (by name; new ones are created on approval, matched ignoring case), a relation between two papers, a paper for the inbox (DOI, BibTeX or title), a research note, and papers' star or reading status (chosen papers, or a whole vault). They store a proposal in `bibbi_proposals` and change nothing.
  - `POST /api/v1/bibbi/proposals/:id/approve` and `/reject`, and `POST /api/v1/bibbi/conversations/:id/proposals/approve` for several at once. Approving claims the proposal once (`409 proposal_decided` after), checks edit access again and runs the API's own write routes as the user. A change that can't be made any more ends `failed` with a reason.
  - The proposal's tool message is rewritten with the outcome, so bibbi knows on its next turn.
  - Research notes are only appended, under `## bibbi's research notes` at the end of the paper's notes (`src/bibbi/researchNotes.js`).
  - Proposals need a vault the user can edit; viewers get `read_only_vault`. `GET /bibbi/conversations/:id` and the JSON export include the chat's proposals.
  - The drift check covers propose tools: every route they run exists, runs as the user, and writes only with write scope.
  - Needs refhub.io 3.7.1's `bibbi_proposals` table.
- `PATCH /api/v1/vaults/:vaultId/items/state`: papers' star (`important`) and reading status in one update, for up to 500 chosen papers or all of a vault's. Editors and owners.

### Changed
- bibbi's prompt: it can propose changes, a proposal isn't a change until approved, and it never edits what the user wrote.

## [3.4.0] - 2026-12-22

### Added
- **bibbi on shared vaults** (refhub-io/refhub.io#447). Besides the user's own vaults, bibbi reads vaults shared with them (as viewer or editor) whose owner switched on `vaults.bibbi_allowed`. This covers creating a conversation, every vault tool, `list_vaults` (rows now say `shared`) and the titles in Markdown exports. A public vault the user isn't a member of doesn't count, nor does a share to an email not yet linked to their account. Needs refhub.io 3.6.1's `bibbi_allowed` column.
- Vault rows from `GET /api/v1/vaults` and `GET /api/v1/vaults/:id` include `bibbi_allowed`.

### Changed
- A tool call on a vault bibbi can't read now answers `vault_not_available` ("it isn't yours, or its owner hasn't allowed bibbi") instead of `vault_not_owned`. If access ends mid-chat, the next call gets this and the chat goes on.

## [3.3.0] - 2026-12-21

### Added
- **bibbi's chat API** (refhub-io/refhub.io#447), for refhub's research assistant on the user's own LLM key. Session only.
  - `GET/PUT /api/v1/bibbi/settings`: provider, model and reasoning effort. A chosen effort is checked with one small request, since providers don't publish which efforts a model accepts.
  - `GET /api/v1/bibbi/models`: the provider's chat models.
  - Conversations: list, create (about a vault the user owns, or none), read, delete, and export as Markdown (citations resolved to the user's paper titles) or JSON. A conversation is kept 7 days after its last message, then hidden at once and deleted by a daily scheduled function (`functions/bibbi-cleanup.mjs`).
  - `POST /bibbi/turn` (`functions/bibbi-turn.mjs`) streams a turn as NDJSON: text, reasoning (DeepSeek's `reasoning_content`, Mistral's thinking parts), tool calls, done or error. The history comes from the database. DeepSeek gets its reasoning back on tool turns. A rejected or rate-limited key is marked failing.
  - One custom OpenAI-compatible endpoint per user (`provider-keys/custom`: `base_url` plus an optional key). It must be https. Every request connects only to addresses checked as public at that moment (`src/bibbi/endpointFetch.js`, with no DNS-rebinding gap) and never follows a redirect, so the key can't leave for another host. Responses are capped at 8 MB, stream lines at 1 MB and model lists at 500 ids. bibbi can use it like any provider. Needs refhub.io 3.4.3's `base_url` column.
  - Six read tools, run as the user through `POST /api/v1/bibbi/conversations/:id/tool-calls/:callId`, on vaults the user owns only: `list_vaults`, `search_papers`, `get_paper`, `list_tags`, `list_relations`, `find_papers`. A call runs only if it came from the last assistant message, and only once. After 8 tool rounds the model must answer.
  - A CI test checks every tool's route against the route table (#445).
  - A new message closes tool calls still pending after a stop or a reload as cancelled, instead of running them.
  - `BIBBI_LLM_BASE_URL_OVERRIDE` (3.2.0) now takes effect only on a local stack: `SUPABASE_URL` and the override must both be loopback addresses. In production it's ignored with a warning, so a mistaken setting can't send users' keys anywhere.
  - A turn stops itself after `BIBBI_TURN_DEADLINE_MS` (50 s by default), below Netlify's limit for streaming functions. It keeps what arrived and sends a `turn_too_long` error.
  - Tool calls keep the provider's `extra_content` (Gemini 3's thought signature) and send it back.
  - A tool call stores at most one result. A second request for the same call gets `409 tool_call_done`, enforced by refhub.io 3.4.3's unique index.
  - bibbi's instructions carry the refhub-skill 1.5.6 guardrails.
- `PUT` is an allowed CORS method, for the settings save, and `Content-Disposition` is exposed to cross-origin pages, so the web app can name bibbi's export download.

### Changed
- `src/generated/database.ts` includes the bibbi tables (refhub.io 3.4.3). Needs refhub.io 3.4.3's migration live first.

## [3.2.0] - 2026-12-21

### Added
- **`/provider-keys` accepts LLM keys for bibbi**, refhub's research assistant: `openai`, `mistral`, `deepseek` and `gemini`, the OpenAI-style chat APIs (refhub-io/.netlify#103 phase 1). A key is checked with the provider's list-models call and stored encrypted like a discovery key; Semantic Scholar/OpenAlex discovery never uses it. `anthropic` comes later. Needs refhub.io 3.4.2's migration live first, or saving one of these keys fails.
- `BIBBI_LLM_BASE_URL_OVERRIDE`, for local integration tests only: points every LLM provider at one base URL, such as a fake provider.

## [3.1.1] - 2026-12-21

### Changed
- `src/generated/database.ts` synced with refhub.io's generated types: it gains the `notification_name` function from refhub.io's notifications work. JSDoc types only, no runtime change. Fixes the "Database types" CI check.

## [3.1.0] - 2026-12-19

### Added
- **`GET /api/v1/audit` takes `key_id`**, for one API key's requests: the web app's key panel shows each key's recent activity (refhub-io/refhub.io#271). It narrows the signed-in user's own log, so another user's key id finds nothing, and uses the existing `(api_key_id, created_at)` index. A `key_id` that isn't a UUID is `400 invalid_query`, rather than reaching Postgres as a 500.

### Changed
- The README documents the audit routes' query parameters.

## [3.0.0] - 2026-12-14

### Removed
- **The legacy root discovery routes** (refhub-io/refhub.io#268): `POST /api/v1/recommendations`, `/references`, `/citations`, `/lookup`, `/doi-metadata` and `/search`, deprecated in 2.19.0. They were the session-only versions of discovery; `/api/v1/semantic-scholar/<name>` takes a session as well as an API key since 2.19.0, with the same requests and responses, and the web app uses it since refhub.io 2.19.37. refhub-cli and the browser extensions never used the root routes.

### Changed
- **The old paths answer `410 route_removed`**, before any authentication, with the new path in `error.details.use`, so a page still running an older web app, or any other old client, learns where they went rather than getting a 401 or 404.

### Migrating
- Call `POST /api/v1/semantic-scholar/<name>` instead of `POST /api/v1/<name>`, with the same body and the same credential (a session, or an API key with `vaults:read`).

## [2.19.0] - 2026-12-14

### Added
- **Discovery takes a signed-in session too** (refhub-io/refhub.io#268). `/semantic-scholar/*` (lookup, doi-metadata, search, recommendations, related, references, citations, cited-by) accepted only API keys, so the web app used the legacy root routes, the only session versions. A bearer token that isn't an API key now authenticates as a session on these routes, with the same handlers, `vaults:read` scope and per-user rate limit. A token starting `rhk_`, or an `X-API-Key` header, stays an API key, so a malformed key still gets the key's error; a request with no credentials is an API-key request, as before.

### Changed
- **`/semantic-scholar/doi-metadata` asks CrossRef first**, then OpenAlex and Semantic Scholar as before, and returns `volume`, `issue` and `pages` when the provider has them. This is the web app's DOI lookup, which made the same CrossRef-then-OpenAlex calls from the browser (refhub-io/refhub.io#268); the CrossRef mapping is the API's DOI import's, identical to the web app's. The DOI loses any `doi.org` or `doi:` prefix first. Without Semantic Scholar or OpenAlex configured, a DOI CrossRef hasn't answers `null` rather than `503 semantic_scholar_disabled`, since CrossRef needs no key.

### Deprecated
- **The legacy root discovery routes** (`/lookup`, `/doi-metadata`, `/search`, `/recommendations`, `/references`, `/citations`). Once the web app has moved to `/semantic-scholar/*`, 3.0.0 removes them.

## [2.18.3] - 2026-12-14

### Added
- **Per-key and per-user rate limits** (#70), in log-only mode to start. Each request counts against its API key (or, on session routes, its user) and cost class in a one-minute window: heavy (imports, exports, `items/upsert`, PDF transfers, `pdf-metadata`) 20, other writes 120, other reads 600. Over the limit, `REFHUB_API_RATE_LIMIT_MODE=enforce` answers `429 rate_limit_exceeded` with `Retry-After` and `retry_after_seconds`, `limit`, `window_seconds` and `cost_class` in `error.details`; `log`, the default, only logs what would have been refused, to tune the limits against real traffic first; `off` skips the check. A failing check lets the request through. The counters are refhub.io's `take_api_rate_limit` (refhub-io/refhub.io 2.19.34); until that migration is applied, every check fails open. `docs/API_USAGE.md` documents the limits; the limits are off under the test suite, like the audit log.

### Fixed
- The README called `SEMANTIC_SCHOLAR_RATE_LIMIT_MAX_REQUESTS` a per-user cap; it's one cap on the shared key, across all users.

### Removed
- **`docs/superpowers/` is no longer in the repo**: seven agent planning notes (specs and plans for v2, the bibliographic rollup, OpenAlex and the inbox) that described work long since shipped. They're git-ignored, so local copies stay; `src/routes/inbox.js` pointed at one and now points at `docs/API_USAGE.md`.

### Changed
- **`docs/V2_ROADMAP.md` says what shipped.** It still listed vault lifecycle, tags, relations, search, imports and audit as proposals; it's now a short status, a table of what exists and a list of the plan's ideas that were never built (finer scopes, item merge/restore/move, cloning, item history, sync, webhooks). `AGENTS.md` and `CONTRIBUTING.md` describe it that way.

## [2.18.2] - 2026-12-14

### Changed
- `src/generated/database.ts` synced with refhub.io's generated types (`npm run types:sync`), which now have the API rate-limit table and function from refhub-io/refhub.io#420.
- **The API's function uses Netlify's current format** (#68): Netlify refuses deploys containing functions in Lambda compatibility mode from 1 July 2027. `functions/api-v1.js` is now `export default (req, context) => Response` with `config.path` `["/api/v1", "/api/v1/*"]`; the `netlify.toml` redirect is gone (with a path set, the function isn't served at `/.netlify/functions/api-v1`, which no client calls). The API itself moved unchanged to `src/handler.js`, still taking the Lambda-style event; `src/netlify-adapter.js` converts at the boundary as Lambda compatibility mode did (JSON and text bodies as text, binary ones base64; the client IP from Netlify's header, else `context.ip`). Every route and response is unchanged.
## [2.18.1] - 2026-12-14

### Added
- **ESLint**, in the required CI job (`npm run lint`, after the typecheck). ESLint's recommended rules for Node, plus typescript-eslint's `ban-ts-comment`, so type checking can't be switched off with `// @ts-nocheck` or `// @ts-ignore` (a follow-up to refhub-io/refhub.io#267). Same packages and majors as refhub.io's config.

### Fixed
- What the rules found, none of it changing behavior: two needless `\"` escapes in the export's `content-disposition` template; an unused `principal` parameter in the PDF metadata route, now `_principal` (the route table passes it); unused imports and variables in four test files. The file-name sanitizer's control-character regex keeps its rule with a comment saying it's deliberate.

### Changed
- `src/generated/database.ts` synced with refhub.io's generated types (`npm run types:sync`), which now have the API rate-limit table and function from refhub-io/refhub.io#420.


## [2.18.0] - 2026-12-14

### Changed
- **Imports don't duplicate a paper the vault already has.** The rule is the web app's (refhub.io's `dupeDetection.ts`): the same DOI, without its `https://doi.org/` or `doi:` prefix and ignoring case, is the same paper; for a BibTeX entry without a DOI, the same BibTeX key. `import/doi` answers `409 duplicate_doi` with the existing paper's `item_id` and `title` in `error.details`, before looking the DOI up. `import/bibtex` skips such entries, and repeats within the file, and lists them in the new `data.duplicates` (`{ bibtex_key, title, doi, item_id }`), so importing a file twice is safe. `import/url` doesn't check.
- **Search by DOI ignores case and the prefix.** `?doi=` was an exact, case-sensitive match on the stored value, so `10.1038/NATURE14539` or `https://doi.org/...` found nothing. LIKE's wildcards in a DOI are escaped (DOIs often contain `_`); a DOI containing `*` stays an exact match.
- **DOI clean-up takes any case of prefix**, `DOI:` and `https://www.doi.org/` included, for imports and inbox captures (`stripDoiPrefix`, shared).
- **The README documents vault search's parameters and the import duplicate rule.**

## [2.17.12] - 2026-12-13

### Fixed
- **Creating a relation two items already have answers `409 relation_exists`**, not `500 internal_error`. The database allows one relation per ordered pair whatever its type (`unique_relation`), and the route let the violation through as an unexpected error. The 409 carries the existing relation's `relation_id` and `relation_type` in `error.details`, so a caller can change its type with `PATCH` instead; the reverse direction is a separate pair. Found while checking refhub-skill against the API.

## [2.17.11] - 2026-12-13

### Fixed
- **BibTeX import accepts the BibTeX as `bibtex`, as well as `content`.** refhub-cli's `import bibtex` and refhub-skill's docs send `{ bibtex }`, which the API answered with `400 invalid_body`, so the CLI command never worked. `content` stays the field, and wins when both are sent.
- **The import routes apply `tag_ids`.** `import/doi`, `import/bibtex` and `import/url` accepted `tag_ids` (the CLI's `--tags`, the skill's docs) and silently ignored it. Each now tags every paper it creates, after checking the tags belong to the vault: an unknown tag is `400 invalid_tag_ids` and a `tag_ids` that isn't an array of strings `400 invalid_body`, both before anything is imported.
- **`POST /google-drive/folder` answers `409 google_drive_not_linked`** for an account without Google Drive linked, instead of `500 internal_error`. The top-level error handler now maps `google_drive_not_linked` from any route to 409, as the PDF download route already did.

### Changed
- **The README documents the import routes' request bodies** (they were listed without them, which is how the CLI and skill drifted).

## [2.17.10] - 2026-12-13

### Changed
- **Every API file is type-checked** (refhub-io/refhub.io#267): `router.js`, the last, starts with `// @ts-check`. Its two route tables are `Route[]`, so each route's handler call is checked against the handler's signature, and `matchRoute()`/`runRoute()` take and return a `RouteMatch`. No behavior changes.
- **Type checking covers the whole API, no opt-in needed**: `tsconfig.json` sets `"checkJs": true`, so every `.js`, `.mjs` and `.cjs` file under `src/` and `functions/` is checked, a new one included, without a `// @ts-check` line. The per-file lines are gone, and so is `scripts/check-ts-coverage.mjs`, which only existed to make sure no file was missed while they were converted.
## [2.17.9] - 2026-12-13

### Fixed
- **A Google Drive API error now has a code string.** When a server-side PDF upload failed on a Drive API error, the response's `code` was Google's whole error object (`{ code, message, errors }`) instead of a string, because Drive answers errors as an object where Google's OAuth endpoints answer a string. The new `googleErrorCode()` keeps an OAuth error string (`invalid_grant`) and gives anything else `<request>_failed`, so a failed upload reports `google_drive_upload_failed`. Found while type-checking `google-drive.js` (#88).

## [2.17.8] - 2026-12-13

### Changed
- **The Google Drive integration is type-checked** (refhub-io/refhub.io#267): `google-drive.js` starts with `// @ts-check`. A stored link is a `DriveLink` row, a PDF asset a `PdfAssetRecord`; Google's token and Drive file responses are typed (`GoogleTokens`, `DriveFile`); `requireGoogleDriveConfig()` returns a `GoogleDriveConfig` with the five settings it checked. `src/declarations/pdf-parse.d.ts` types the one `pdf-parse` call, since that package ships no types. No behavior changes.

## [2.17.7] - 2026-12-13

### Changed
- **The paper providers are type-checked** (refhub-io/refhub.io#267): `openalex.js`, `semantic-scholar.js` and `routes/semantic-scholar.js` start with `// @ts-check`. Both providers' responses are typed for the fields they read (`OpenAlexWork`, `SemanticScholarPaper`), and both normalize to one `ProviderPaper` (`src/types.js`), with `ProviderDoiMetadata` for DOI metadata. A checked request body is a `Normalized` result with literal error codes, so a route can't use the values without first handling the error. No behavior changes.

## [2.17.6] - 2026-12-13

### Changed
- **The PDF routes and the export formats are type-checked** (refhub-io/refhub.io#267): `routes/pdf.js`, `functions/pdf-content.mjs` (the PDF download function), `export.js` (BibTeX and JSON exports) and `bibtex.js` (the BibTeX parser) start with `// @ts-check`, with JSDoc for every function. A parsed entry is a `BibtexEntry`; an exported paper an `ExportPaper` (any of a vault copy's columns). `createPdfContentTicket()` and `getDriveFileMetadataForUser()` in `google-drive.js` get JSDoc ahead of that file's turn, since the PDF route calls them. No behavior changes.

## [2.17.5] - 2026-12-13

### Changed
- **The paper routes are type-checked** (refhub-io/refhub.io#267): `routes/items.js`, `inbox.js`, `import.js` and `vaults.js` start with `// @ts-check`, with JSDoc for every handler and helper. CrossRef's and OpenAlex's responses are typed for the fields the DOI import reads (`CrossRefWork`, `OpenAlexWork`, `DoiMetadata`).
- **The column lists are literal strings** (`PUBLICATION_SELECT`, `VAULT_PUBLICATION_SELECT` in `routes/utils.js`), with the field arrays derived from them by `.split(", ")`. Supabase's types parse a literal select, so every query using them is now checked against the schema, column by column, and returns typed rows; a joined string couldn't be. The arrays and the select are identical to before.
- **CI fails on an API file that isn't type-checked.** `npm run typecheck` (in the required job) first runs `scripts/check-ts-coverage.mjs`: every `.js` and `.mjs` file under `src/` and `functions/` must start with `// @ts-check`, except those on its pending list, which only shrinks (a converted file must come off it). `.mjs` files are now in the type check's scope; `functions/pdf-content.mjs` had been outside it and is pending.
- No behavior changes.

## [2.17.4] - 2026-12-13

### Fixed
- **Searching a vault by tag reads only vault-copy tag links** (refhub-io/refhub.io#267). `GET /vaults/:id/search?tag=…` collected `vault_publication_id` from every link with the tag; a link to a library paper has none, so a `null` went into the `id=in.(…)` filter, which isn't a valid uuid. It now asks for vault-copy links only (`vault_publication_id is not null`), which is all a vault's papers can carry.

### Changed
- **The smaller routes are type-checked**: `routes/audit.js`, `export.js`, `search.js`, `sections.js`, `tags.js`, `relations.js`, `provider-keys.js`, `google-drive.js` and `keys.js` start with `// @ts-check`, with JSDoc for every handler and helper. `providerKeys.js` gains `isProvider()`, a type guard over `PROVIDERS` with the same check the routes made. The API key helpers declare their `{ value } | { error, message }` results, so a handler's `if (result.error) return …` narrows. Apart from the search fix, no behavior changes.

## [2.17.3] - 2026-12-13

### Changed
- **The API's foundations are type-checked** (refhub-io/refhub.io#267): the function entry point (`functions/api-v1.js`), `http.js`, `config.js`, `auth.js`, `userJwt.js`, `safeFetch.js`, `providerKeys.js` and `providerFallback.js` now start with `// @ts-check`, with JSDoc for every function. `src/types.js` adds the request and auth types they share: the Netlify event and response, the request context, the API-key and signed-in callers (`Principal`), vault permissions and `resolveVaultAccess()`'s answer.
  - The auth functions' failures are typed by their error codes, so a route's `if (auth.error) return …` narrows to the authenticated caller.
  - The Supabase client is typed by the schema here too: the audit log insert is checked against `api_request_audit_logs`.
  - No behavior changes. The code edits only name caught errors (`caught`) and cast them for the checker, and spell out two guards that behaved the same (`!!error?.code && […].includes(error.code)`).

## [2.17.2] - 2026-12-13

### Added
- **JSDoc types, checked in CI** (refhub-io/refhub.io#267). `src/types.js` types the API's records (`Vault`, `Item`, `Section`, `Tag`, `Relation`, `InboxItem`) and its Supabase client from `src/generated/database.ts`, a verbatim copy of refhub.io's generated database types: each record picks the columns its `*_SELECT` names, plus what the API adds, as refhub-cli's types do. `npm run typecheck` (TypeScript, no build step) checks the files that opt in with `// @ts-check`, starting with `src/routes/utils.js`; CI runs it in the required job. A new, non-required CI job, "Database types", fails when the copy differs from refhub.io's; `npm run types:sync` refreshes it.
- `routes/utils.js` documents each helper's parameters and results. Its behavior is unchanged: the only code edits make existing fallbacks explicit for the checker (an empty array, `parseInt` of `""`, a string filter for ids).

## [2.17.1] - 2026-12-06

### Fixed
- **`GET /vaults` undercounted `item_count`** once a user's vaults held more than 1,000 papers between them. The route fetched one row per paper across all the vaults and counted them, but PostgREST returns at most 1,000 rows, so the counts summed to 1,000. A vault of 894 papers was listed with 282, while `GET /vaults/:id/items` reported 894. Each vault is now counted with its own `count: "exact", head: true` request, 8 at a time, so no rows are transferred.

## [2.17.0] - 2026-12-05

### Fixed
- **BibTeX import kept only braced or quoted values.** `year = 2026`, `volume = 12`, `number = 3`, and macros such as `month = apr`, were dropped. Imports from the CLI (`refhub import bibtex`), the API and inbox capture all lost them. `src/bibtex.js` now reads values braced, quoted or bare, joined with `#`, with nested braces and braces inside quotes. Month abbreviations become month names.
- **BibLaTeX field names:** `date` gives the year when there's no `year`, `journaltitle` the journal when there's no `journal`, and an arXiv `eprint` (`eprinttype` or `archivePrefix`) the URL when there's no `url`.

### Added
- **The import response lists the fields refhub has no place for** (`address`, `month`, `note`, `numpages`, ...), per entry, instead of dropping them silently: `data.skipped_fields` on `POST /vaults/:id/import/bibtex` (`bibtex_key`, `title`, `fields`), and a top-level `skipped_fields` on BibTeX inbox capture (`index`, `source_ref`, `fields`). Inbox items no longer store the list in `parsed_fields`.
## [2.16.2] - 2026-12-05

### Fixed
- **Large vaults** (found with a 900-paper, 11,000-tag-link vault):
  - **`414 URI too long`.** `GET /vaults/:id`, `GET /vaults/:id/export`, `GET /vaults/:id/stats` and `GET /vaults/:id/relations` failed with a 500, because they put every paper id in the URL (or a 1,800-condition `.or()` for relations), and PostgREST refuses past about 250 ids.
  - **Silent truncation.** Past 1,000 rows, the same reads would have been cut short by PostgREST's `max_rows` without any error.
  
  They now read in batches of 150 ids and pages of 1,000 rows (`fetchAllRows`, `fetchRowsForIds` and `fetchRelationsTouching` in `src/routes/utils.js`), and give complete answers at any size. That covers the vault read and export, stats' relation count, the relations list, and Drive PDF links. It isn't tied to the RLS work: both modes failed alike.
- **Tags created without a colour got `color: null`,** bypassing the column's default (`#6366f1`), and the web app crashed on colourless nested tags (refhub.io 2.5.8). Such tags now get the default; clearing a colour on update resets it to the default.

## [2.16.1] - 2026-12-05

### Changed
- **Every API-key route now says how it queries the database** (closes #49): `rls: true` (46 routes, as the key's owner under RLS) or `serviceRole: "<why>"` (15 routes). The route-table test requires exactly one of the two, so a new route can't fall back to the service role unnoticed. The 15 that stay on the service role:
  - the Semantic Scholar and OpenAlex lookups, whose rate-limit and provider-key tables only the service role reads;
  - `/pdf-metadata`, which fetches an external URL;
  - the vault audit log, a service-role-only table;
  - the four PDF routes and the extension's Drive status, which use the caller's stored Google Drive tokens.
  
  `resolveVaultAccess` stays. It still guards those vault routes, and on the RLS routes it answers precise 403 and 409 errors where the database would only return nothing.

## [2.16.0] - 2026-12-05

### Changed
- **Vault admin, share and inbox routes query as the API key's owner, so the database's RLS decides them** (part of #49). That's 15 routes:
  - creating, updating, archiving and deleting a vault, and changing its visibility;
  - creating, updating and deleting shares;
  - listing, creating, accepting, rejecting, merging, postponing and deleting inbox items.
  
  Accepting an inbox item calls the web app's three-argument `accept_inbox_item()`, which takes the user from the session; service-role callers keep the `p_user_id` version. On a private vault, someone with no access gets `404 vault_not_found` rather than `403`, as for the other RLS routes.

## [2.15.0] - 2026-12-05

### Changed
- **Item and import routes query as the API key's owner, so the database's RLS decides them** (part of #49). That's 8 routes: add items, bulk upsert, import preview, update and delete an item, and DOI, BibTeX and URL import.
  - Creating and updating papers now goes through the same RPCs as the web app, `create_vault_publication()` and `update_vault_publication()`. They take the user from the session and check they can edit the vault. The service-role versions that name the user (`create_vault_publication_as()`, `update_vault_publication_with_rollup()`) stay for routes that still run as the service role.
  - The database's refusal (`42501`) of an item update answers `403 insufficient_vault_access` instead of `502 publication_rollup_failed`.
  - On a private vault, someone with no access gets `404 vault_not_found` rather than `403`, as for the other RLS routes.

## [2.14.0] - 2026-12-05

### Changed
- **Tag, section and relation writes query as the API key's owner, so the database's RLS decides them** (part of #49). That's 11 routes: create, update and delete for tags, sections and relations, plus tag attach and detach. They're marked `rls: true` in `src/router.js`, like the read routes in 2.13.0.
  - **Needs refhub.io's migration `20261207000000_relations_editor_writes.sql` applied first.** It lets vault editors change and delete any of the vault's relations, as this API always has; without it, those requests are refused.
  - On a private vault, someone with no access now gets `404 vault_not_found` rather than `403 insufficient_vault_access`, as for the read routes.

### Fixed
- **Changing or deleting a relation the database refuses now answers `403 insufficient_vault_access`.** An update used to fail with a 500 when no row came back, and a delete reported success while removing nothing.
## [2.13.1] - 2026-12-05

### Fixed
- A `SUPABASE_JWT_SIGNING_KEY` value that isn't JSON now fails with "SUPABASE_JWT_SIGNING_KEY is not valid JSON". It used to surface `JSON.parse`'s own message, which quotes the start of the value, in the function logs, and without naming the variable. Part of #49.

## [2.13.0] - 2026-12-05

### Changed
- **Read routes query as the API key's owner, so the database's RLS decides what they return** (part of #49). The API signs a two-minute ES256 token for the key's owner with the project's own signing key (`src/userJwt.js`) and queries with the publishable key. The API itself still checks the key's scopes and its vault restriction. It covers the 12 `GET` routes marked `rls: true` in `src/router.js`: vault list and detail, shares, tags, sections, relations, items, an item, search, stats, changes and export. Every other route keeps the service role for now. Needs `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_JWT_SIGNING_KEY`; without either, everything keeps the service role as before.
- **A vault you can't see now answers `404 vault_not_found`**, where a `protected` or `private` vault without a share for you used to answer `403 insufficient_vault_access`. The API no longer confirms that a vault id exists to someone with no access to it. `403 insufficient_vault_access` still means your access is too low for the operation, e.g. a viewer writing.

### Fixed
- Listings and exports that sort by a timestamp or name now also sort by id, so rows with equal values keep a stable order, and `/items` and `/search` pages can no longer skip or repeat a row between pages.

## [2.12.1] - 2026-12-05

### Security
Fixes from the security audit (#12).
- **Server-side fetches of client-supplied URLs** (a PDF's `source_url`, `/pdf-metadata`, Unpaywall results) go through `src/safeFetch.js`:
  - every hop, redirects included, is checked by the addresses its name resolves to, against private, loopback, link-local and reserved IPv4/IPv6 ranges (mapped and NAT64 forms included);
  - redirects are followed manually, at most 5, and the user's cookie is dropped when the origin changes;
  - a PDF link found in an HTML page is checked like any other hop;
  - bodies are capped while they stream, also without `Content-Length`.

  Before, only the first URL's hostname text was checked.
- **No database error text in responses:**
  - BibTeX import and bulk create/upsert report a fixed message per failed entry, by code: `You can't add papers to this vault` (42501), `Already in this vault` (23505), otherwise `Could not save this entry` / `Could not save this item`;
  - the item update's `502 publication_rollup_failed` no longer carries `details.postgres_message`;
  - the Google Drive callback redirects with a code the web app knows (`oauth_error`, `access_denied`, `token_error`) instead of the error's text;
  - a "Drive isn't configured" error no longer lists missing environment variables (`details.missing_env`).

  The causes are logged with the request id.
- **API keys:** the secret is checked before a key's revocation or expiry is reported, so a key's prefix (not secret) no longer tells anyone whether the key exists or was revoked. A wrong secret is `invalid_api_key`, as for an unknown key.
- **Logs:** URLs in the PDF-fetch logs are cut to origin and path, since publisher links often carry signatures or tokens in their query strings.

### Follow-ups
- #70: per-key and per-user rate limits.
- #49: authorization defined once.
- #68: leaving Lambda compatibility mode.

## [2.12.0] - 2026-12-05

### Added
- Users' own Semantic Scholar and OpenAlex API keys (#31). Session-only routes: `GET /api/v1/provider-keys`, `POST /api/v1/provider-keys/:provider` (`{ api_key }`) and `DELETE /api/v1/provider-keys/:provider`. A key is checked with one request to the provider before it's saved: `422 provider_key_rejected` if refused, `502 provider_unreachable` if it couldn't be checked.
- **Storage:** keys are encrypted (AES-256-GCM, new `PROVIDER_KEY_SECRET`) in `user_provider_keys`, which only the API's service role can read (refhub.io migration `20261206000000_user_provider_keys.sql`). Responses carry the last four characters at most.
- **Use:** a saved key is used for every discovery request its user makes, from the web app or any of their API keys, instead of the shared key, and without the shared rate limit or OpenAlex budget.
- **Failure:** when the provider rejects the key (401/403) or it hits its own limit (429), the request carries on along the shared path, as for a user without a key, and the key is marked `failing` (`last_error`: `rejected` or `rate_limited`). It goes back to `ok` the next time it works.
- **Off without the secret:** without `PROVIDER_KEY_SECRET`, nothing changes. `GET` says `available: false`, saving is `503 provider_keys_not_configured`, and everyone uses the shared keys.

### Deploy
1. Apply the refhub.io migration `20261206000000_user_provider_keys.sql`.
2. Set `PROVIDER_KEY_SECRET` in Netlify to a long random value, and keep it: changing it makes saved keys unreadable, and they fall back to the shared ones until saved again.

## [2.11.0] - 2026-12-05

### Added
- `GET /api/v1/vaults/:vaultId/items/:itemId/pdf/content` (`vaults:read`, viewer access) downloads an item's Drive PDF (#26). It's the caller's own copy, the one whose link item reads return as `drive_pdf_url`: their Drive's file for this vault's copy of the paper, or else the paper's own record. The route answers `302` with a link valid for one minute, served by a new streaming function (`functions/pdf-content.mjs`, `/pdf-content/:ticket`) that sends the file with the caller's Drive link, server-side. Errors: `404 pdf_not_found`, `409 google_drive_not_linked`, `413 pdf_too_large` over 20 MB (Netlify's streamed-response limit; `details.drive_pdf_url` links to the file), and `410 download_link_expired`.
- No Google token reaches the client. #26 proposed returning one minted from the file owner's Drive link, but the `drive.file` scope covers every file refhub made in that Drive, read and write. A token handed out for one PDF would have opened all of them, and in a shared vault they could belong to someone else.
- The link is the user and file id, signed (HMAC-SHA256, with a key derived from `GOOGLE_DRIVE_STATE_SECRET` and kept separate from OAuth state) and checked in constant time.

## [2.10.0] - 2026-12-05

### Added
- `POST /api/v1/inbox` with `source_type: "bibtex"`: an entry that fails to save no longer discards the others (#40). The response is `201` with the created items in `data`, as before, and a new top-level `errors` array listing each failed entry by `index` and `source_ref`, with the safe `internal_error` message an unhandled error gets; the cause is logged, not returned. `errors` is left out when every entry saved, and a request where no entry saves fails as before. Additive: `data` keeps its shape. Before, the first failure ended the request with a 500, after the earlier entries had already been created.
## [2.9.9] - 2026-12-05

### Security
- `vitest` 2 → 5 (development only), which clears the rest of the `npm audit` findings from 2.9.8: `vitest`, `vite`, `vite-node`, `esbuild`, `tinypool` (two critical, one high). `npm audit` now reports no vulnerabilities, development included. `vite` comes in as `vitest`'s peer (8.x); the old `vite` 5 is gone from the lockfile.

### Changed
- Tests no longer read a local `.env`. `vitest.config.js` sets the placeholders CI sets (`SUPABASE_URL=http://localhost`, dummy keys, audit logging off), and `src/config.js` skips loading `.env` under vitest. A developer's `.env` holds the production database's URL and service-role key, and the suite took any key it left unset from there: the API-key routes' tests depended on it for three values, and a test that deletes a key got the real one back. A local run now behaves like CI's. Nothing changes for the deployed functions.

## [2.9.8] - 2026-12-04

### Security
- Dependency updates for published advisories, from `npm audit fix` within the current major versions. Only `package-lock.json` changes:
  - `ws` 8.21.0 → 8.23.1 (high). It runs in the functions, through `@supabase/supabase-js`. `npm audit --omit=dev` now reports no vulnerabilities.
  - `nanoid` 3.3.11 → 3.3.20, `postcss` 8.5.9 → 8.5.34 and `source-map-js` 1.2.1 → 1.3.0, through `vitest` (development only).
- Still open: the rest of the `vitest` chain (`vitest`, `vite`, `vite-node`, `esbuild`, `tinypool`, `@vitest/mocker`). It's development only, and its fix is `vitest` 2 → 5, a major upgrade for its own PR.

## [2.9.7] - 2026-12-03

### Changed
- The router is two route tables in `src/router.js` instead of a 290-line if/else chain (#46). Each route declares the scope it needs, which the router checks before running it, or says why it needs none: the session-only routes, and the owner-only vault audit. Handlers no longer check scopes themselves. `tests/route-table.test.js` fails for a route without a declared scope, and checks every scoped API-key route's 403 through the router. Responses are unchanged, except that `GET /extension/google-drive-status` now needs `vaults:read`, like the other read routes; every key has it since 2.9.6.

## [2.9.6] - 2026-12-03

### Changed
- Every API key includes `vaults:read`. `POST /keys` answers 400 `invalid_scopes` when the requested scopes leave it out, and the web app's key form keeps it ticked. refhub.io's migration `20261203000000_api_keys_require_read.sql` adds it to existing keys and makes the database require it.

## [2.9.5] - 2026-12-02

### Changed
- The Semantic Scholar and OpenAlex routes (`/semantic-scholar/*` and the signed-in `/lookup`, `/search`, `/recommendations`, `/references`, `/citations`, `/doi-metadata`) live in `src/routes/semantic-scholar.js`, moved verbatim out of `functions/api-v1.js` with their response cache, rate-limit handling and OpenAlex fallback (#45). No behavior change: the cache is still a module-level `Map`. `api-v1.js` now holds the router, CORS, error handling and the audit log, in 495 lines.

## [2.9.4] - 2026-12-02

### Changed
- The Google Drive routes live in `src/routes/google-drive.js`, and the PDF routes (metadata, item uploads and the Drive upload sessions) in `src/routes/pdf.js`, moved verbatim out of `functions/api-v1.js` (#45). No behavior change. A test now covers the Drive callback's failure redirect, which a missing import during the move had turned into a 500 before release.

## [2.9.3] - 2026-12-02

### Changed
- The vault, item and export routes live in their route modules, moved verbatim out of `functions/api-v1.js` (#45): listing and reading vaults in `src/routes/vaults.js`, adding and updating items in `src/routes/items.js`, and export in a new `src/routes/export.js`. `canWriteWithPrincipal()`, which item writes and PDF uploads share, moves to `src/auth.js`. No behavior change.

## [2.9.2] - 2026-12-02

### Changed
- The API key routes (`GET /keys`, `POST /keys`, `POST /keys/:id/revoke`, `DELETE /keys/:id`) live in `src/routes/keys.js`, moved verbatim out of `functions/api-v1.js` (#45). No behavior change.

## [2.9.1] - 2026-12-02

### Changed
- `functions/api-v1.js` uses the shared select constants and field helpers in `src/routes/utils.js`, instead of its own copies (#45). `PUBLICATION_FIELDS`, `VAULT_PUBLICATION_SELECT`, `pickPublicationFields()`, `pickPublicationFieldsForUpdate()` and `validateVaultTagIds()` were declared twice, and `VAULT_SELECT` three times (`src/auth.js` too). Each is now declared once, so a new column or a fix lands everywhere. No behavior change.

## [2.9.0] - 2026-12-02

### Added
- `per_page` on `GET /inbox` (#47). Every list endpoint now pages the same way: `page` and `per_page`, with `limit` as a deprecated alias. The inbox read only `limit` before. Its response reports `meta.per_page`, and keeps `meta.limit` for older clients. Each endpoint keeps its own default and maximum (inbox 50 up to 200, items, search and audit 25 up to 100). The README documents the contract.

### Fixed
- A page past the end of items, search or audit returns an empty list and the real `meta.total`, instead of an HTTP 500. With a total requested, PostgREST answers such a page with 416, which the API threw as an error. The inbox, which counts nothing, already returned an empty list.

### Changed
- One `parsePagination()` in `src/routes/utils.js` replaces the three copies of the paging rules, and one `fetchPage()` runs the counted lists.

## [2.8.4] - 2026-11-29

### Fixed
- Creating a paper through the API is one transaction (#52). Bulk upsert and the DOI, BibTeX and URL imports wrote the paper's canonical record and the vault's copy separately, so a failure between the two left a record without a copy. They now call refhub.io's `create_vault_publication_as()`, which makes both or neither.
- An edit through bulk upsert follows the sync rule, as single-item updates do (#52). It reaches the paper's canonical record and its other copies, forks excepted, where it used to change only the vault's own copy.
- **Needs refhub.io's migration `20261129150000_create_paper_as_user.sql` in production before this deploys.** Without it, every paper the API creates fails.

## [2.8.3] - 2026-11-29

### Security
- `GET /vaults/:id/shares` follows the same rule as the database: the vault's owner sees every share, and anyone else only the shares they created or that are for them.

## [2.8.2] - 2026-11-27

### Changed
- BibTeX export now matches the web app (#43). Stored citation keys are kept exactly as written, dropping only characters a BibTeX key can't contain, so `Smith2020` no longer exports as `smith2020`. Documents that cite the old lowercased keys need updating. Generated keys strip accents instead of dropping accented letters, and use `nd` for a missing year. Values convert Unicode to LaTeX and escape `& % $ # _`; balanced braces such as `{GPU}` are kept.

### Fixed
- A value with unmatched braces can no longer break a BibTeX export. BibTeX counts every brace, escaped or not, when it looks for the end of a field, so these braces now become `\textbraceleft{}` / `\textbraceright{}` (#43).
- A `relation_type` outside `cites`, `extends`, `builds_on`, `contradicts`, `reviews` and `related` is rejected with `400 invalid_relation_type` on create and update (#48).
- A failed vault or share lookup returns `503 vault_lookup_failed` instead of `404 vault_not_found` or `403 insufficient_vault_access` (#44).

## [2.8.1] - 2026-11-27

### Added
- CI: a GitHub Actions workflow runs `npm run check` and the full test suite on every pull request and on every push to `main`, with the placeholder env from `CONTRIBUTING.md`.

### Changed
- `npm run check` now syntax-checks every `.js` file under `functions/`, `src/` and `scripts/`. The old hand-written list covered 10 files and missed 9 of the 10 route modules.
- The audit-log viewer TODO in `src/routes/audit.js` now points to refhub-io/refhub.io#271, where the frontend work is tracked.

### Fixed
- README: the PDF-assets migration is `013_publication_pdf_assets_library_uploads.sql`, as named in refhub.io, not `20260513000000_…`.

### Removed
- `PROGRESS.md`, a scaffold log from March 2026. Its open items are done (tests, deployment) or tracked in #12 (rate limiting and abuse resistance).

## [2.8.0] - 2026-09-12

### Added
- `/api/v1/inbox` route family (list, capture, accept, reject, merge, postpone, delete) for user-scoped inbox items. List requires `vaults:read` scope; all other routes require `vaults:write` scope. Accept endpoint requires at least editor access to target `vault_id`.
- `accept_inbox_item` atomic database function backing the accept endpoint: either the paper is fully filed into the vault and the inbox item is marked accepted, or nothing happens at all.

## [2.7.0] - 2026-09-08

### Added
- Curated vault sections (#196): `GET/POST /api/v1/vaults/:vaultId/sections` and `PATCH/DELETE .../sections/:sectionId`, backed by the new `vault_sections` table. List is viewer-level (`vaults:read`); create/update/delete are owner-level (`vaults:admin`), matching the "Vault owners can manage their vault's sections" RLS policy.
- `vault_publications` rows now expose `section_id`, `section_position`, `featured`, and `featured_note` on every route that selects `VAULT_PUBLICATION_SELECT`. These four fields are vault-local curation state (never part of the bibliographic rollup) and can only be set via `PATCH /vaults/:vaultId/items/:itemId` by the vault **owner** — an editor share gets `403 insufficient_vault_access` ("Only the vault owner can change section/featured state") even though the same editor can update bibliographic fields on the same request.

### Changed
- `PATCH /vaults/:vaultId/items/:itemId` now performs a second, owner-level `resolveVaultAccess` check whenever the request body includes any of `section_id`/`section_position`/`featured`/`featured_note`, in addition to the existing editor-level check for bibliographic fields. Setting `section_id` to a section that doesn't belong to the vault returns `400 invalid_body`.

## [2.6.0] - 2026-09-08

### Added
- `POST /api/v1/vaults/:vaultId/archive` — permanently archives a vault (`vaults:admin` + owner). There is no unarchive route; archiving is enforced irreversible by a database trigger on `vaults.archived_at`, matching refhub.io's frontend behavior (#152).
- Vault responses (list, read, create, update, visibility, archive) now include `archived_at`.

### Changed
- `resolveVaultAccess()` now rejects any `editor`/`owner`-level permission check against an archived vault with `409 vault_archived`. `viewer`-level checks are unaffected — archived vaults remain fully readable per their existing visibility. This applies to every write route that funnels through `resolveVaultAccess` (vaults, items, tags, relations, import, PDF upload, shares) with one deliberate exception: `DELETE /api/v1/vaults/:vaultId` still succeeds on an archived vault, since the owner can delete an archived vault outright.
- Every `resolveVaultAccess()` failure across all 30 call sites now returns a message specific to its actual code (`vault_archived` → "This vault is archived and is permanently read-only", `vault_not_found` → "Vault not found") instead of a generic "Vault access denied" / "Vault write access denied" / "Vault export access denied" that was actively misleading for `vault_archived` — the caller has full access, the vault is just frozen.

## [2.5.1] - 2026-08-22

### Fixed
- `DELETE /api/v1/keys/:keyId` now permanently deletes an API key owned by the
  authenticated management user instead of acting as an alias for soft revoke.
  This keeps key deletion persistent in management clients: deleted keys no
  longer reappear after reloading the key list.
- API-key management routes still require a Supabase session JWT; RefHub API
  keys remain rejected for create, revoke, and delete management actions.

## [2.5.0] - 2026-07-21

### Added
- `reading_state` (`unread` / `skimmed` / `read`) and `important` (boolean)
  are now part of the publication field set: accepted on
  `POST /vaults/:vaultId/items` and `PATCH /vaults/:vaultId/items/:itemId`,
  and returned on every route that selects `VAULT_PUBLICATION_SELECT`. Both
  fields match refhub.io's v1.7.0 frontend release (issue #94) — vault-local
  per item, like `notes`, and never part of the bibliographic rollup.

## [2.4.0] - 2026-07-17

### Added
- OpenAlex fallback extended to the two routes 2.3.0 explicitly left on
  Semantic Scholar only:
  - `/semantic-scholar/recommendations` (and its `/related` alias) now
    tries OpenAlex first when every seed in the batch is DOI-addressable,
    approximating Semantic Scholar's recommendations via each seed's own
    `related_works` (OpenAlex's own "works OpenAlex considers related to
    this one" field), unioned and deduplicated across all seeds, then
    falls back to Semantic Scholar on error, exhausted budget, or a batch
    with any non-DOI seed. `src/openalex.js` gains
    `fetchOpenAlexRecommendationsForSet`.
  - `/semantic-scholar/lookup` with a `title` query now tries an OpenAlex
    title search first, using the top result's DOI if it has one, falling
    back to Semantic Scholar otherwise. `src/openalex.js` gains
    `fetchOpenAlexPaperIdByTitle`. DOI-based lookups are unaffected — they
    were already provider-agnostic.
  - Both routes now report `meta.provider`, matching every other
    OpenAlex-backed route.

### Fixed
- These two gaps were the reason vault-augment discovery could still hit
  a hard Semantic Scholar rate limit with zero fallback, despite
  refhub.io's What's New entry for 2.3.0 already (incorrectly) claiming
  full OpenAlex coverage for discovery.

## [2.3.0] - 2026-07-10

### Added
- OpenAlex integrated as the primary metadata/discovery provider for DOI
  metadata, references, citations, and topic search, with automatic
  fallback to Semantic Scholar on error, rate limit, or exhausted daily
  budget. Every route keeps its existing request/response shape; only an
  additive `meta.provider` field (`"openalex"` or `"semantic_scholar"`)
  is new. Recommendations (batch seed papers -> related papers) continue
  to use Semantic Scholar exclusively, since OpenAlex has no equivalent.
- `src/openalex.js`: DOI-metadata, references, citations, and search
  fetchers against the OpenAlex API, plus a daily-budget tracker
  (`takeOpenAlexBudget`) that hard-stops OpenAlex usage at the configured
  free daily budget rather than incurring real billing.
- `src/providerFallback.js`: a small, provider-agnostic
  `withProviderFallback({ primary, fallback, isFallbackEligible,
  onProviderUsed })` helper used by every OpenAlex-backed route so the
  primary/fallback logic isn't duplicated per route.
- `openalex_budget_state` table and `take_openalex_budget` Postgres
  function (see refhub.io's `supabase/migrations`), tracking cumulative
  OpenAlex spend globally across all function instances and resetting at
  UTC midnight, mirroring the existing Semantic Scholar rate-limit
  tracker's design.
- New environment variables: `OPENALEX_API_KEY`, `OPENALEX_DAILY_BUDGET_USD`,
  `OPENALEX_TIMEOUT_MS`. When `OPENALEX_API_KEY` is unset, OpenAlex is
  skipped entirely and every route behaves exactly as it did before this
  change, using Semantic Scholar only.

## [2.2.0] - 2026-07-09

### Added
- `semantic_scholar_rate_limit_state` table and `take_semantic_scholar_rate_limit`
  Postgres function (see refhub.io's `supabase/migrations`), backing a single
  global Semantic Scholar rate-limit bucket shared across all function
  instances.
- `/semantic-scholar/recommendations` (and its `/recommendations` legacy
  alias) now accepts a `paper_ids` array, batching recommendations for a
  whole set of seed papers into one upstream Semantic Scholar call instead
  of one call per paper. The single-`paper_id` shape still works.

### Fixed
- Semantic Scholar rate limiting was keyed per-user in an in-process Map,
  so every user got their own allowance against the one shared
  `SEMANTIC_SCHOLAR_API_KEY` — with more than one active user, combined
  traffic routinely exceeded what the key actually permits, surfacing as
  near-constant 429s regardless of the key being configured correctly. The
  limiter is now one global, Postgres-backed bucket shared by every
  function instance.
