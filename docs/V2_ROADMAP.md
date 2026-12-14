# RefHub API v2: status

The v2 plan (written at 2.0, last revised at 2.6.0) set out to make the API a substrate for agents: vault lifecycle, structure as first-class resources, safe bulk writes, incremental sync, and audit. Most of it shipped. This page says what did and what didn't; `docs/API_USAGE.md` and the README document what exists.

## Shipped

| Area | What exists |
|---|---|
| Permissions | Scopes `vaults:read`, `vaults:write`, `vaults:export`, `vaults:admin`, on top of vault roles (viewer, editor, owner) and per-key vault restrictions. Routes marked `rls: true` query as the key's owner, so the database's RLS policies decide access, as for the web app. |
| Vault lifecycle | Create, update, visibility, archive (permanent: no unarchive), delete, and sharing (list, add, change role, remove). |
| Items | Add (bulk), get, update, delete; bulk upsert with idempotency keys and per-item results; import preview (dry run); curated sections and featured items. |
| Tags and relations | CRUD for both, tag attach/detach, hierarchical tags. One relation per direction per pair (`409 relation_exists`). |
| Search and sync | Search and filters (`q`, `author`, `year`, `doi`, `tag`, `type`), stats, and changes since a timestamp. |
| Import and export | DOI, BibTeX and URL imports, skipping papers already in the vault; JSON and BibTeX export. |
| Discovery | Semantic Scholar and OpenAlex lookup, search, recommendations, references and citations, with users' own provider keys. |
| PDFs | Upload to the user's Google Drive (server fetch or resumable session) and download through a short-lived link. |
| Inbox | Capture, list, accept, reject, merge, postpone, delete. |
| Audit and limits | Per-vault and global request logs; per-key and per-user rate limits (#70, in log-only mode first). |

## Not built

Ideas from the plan with no route, kept here so they aren't lost. None is scheduled; open an issue before starting one.

- Finer scopes (`vaults:create`, `tags:*`, `relations:*`, `shares:*`, `audit:read`): today's four cover every route.
- Item restore (soft delete), merge of duplicate items, and moving or copying items between vaults.
- Cloning a vault through the API (the web app forks vaults directly).
- Item revision history (`GET …/items/:itemId/history`).
- A sync endpoint, or `export?since=` (`GET …/changes?since=` covers incremental reads).
- Webhooks or other event subscriptions.
