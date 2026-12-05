# Security audit (December 2026)

The audit #12 asked for. It covers the API at 2.12.0: every route in `src/router.js`, both
functions (`functions/api-v1.js` and `functions/pdf-content.mjs`), and the Google Drive OAuth
callback. Each item below was **checked and found acceptable**, **fixed** (in 2.12.1), or left as a
**follow-up** with an issue.

## 1. Secrets and environment

| Check | Result |
| --- | --- |
| Secrets are read server-side only (`src/config.js`), never sent in responses | OK |
| No secrets committed: only `.env.example`, with placeholder values, is tracked | OK |
| Google Drive refresh tokens and users' provider keys are encrypted at rest (AES-256-GCM, `GOOGLE_DRIVE_TOKEN_SECRET` / `PROVIDER_KEY_SECRET`); API keys are stored as a peppered SHA-256 hash | OK |
| Signed values (OAuth state, PDF download links) use HMAC-SHA256, compared in constant time, with an expiry and a key per purpose | OK |
| A "Drive isn't configured" error listed the missing environment variable names in the response (`details.missing_env`) | **Fixed**: logged server-side instead |
| Netlify: secret variables marked "Contains secret values" and scoped to Builds/Functions/Runtime | OK (corrected in the dashboard during the audit) |

## 2. Authentication and authorization

| Check | Result |
| --- | --- |
| Management routes (keys, provider keys, Drive link, global audit) require a Supabase session and refuse RefHub API keys | OK |
| Every API-key route declares a scope (`src/router.js`); the router checks it before the handler | OK |
| Every vault route calls `resolveVaultAccess` at the right level: read at viewer, content writes at editor, vault settings, shares and sections at owner; the vault audit log is owner-only | OK |
| Objects fetched by id are filtered by the vault they're requested under (items, tags, relations, sections, shares) | OK |
| Account-scoped routes filter by the caller: inbox items (`user_id`), API keys (`owner_user_id`), publication-level PDF uploads (`publications.user_id`), provider keys, Drive link | OK |
| A vault's share list shows a non-owner only the shares they made or received (it carries recipients' emails) | OK |
| A public vault grants viewer access only, never write (`resolveVaultAccess`) | OK |
| PDF download returns only the caller's own Drive copy; no Google token leaves the server | OK |
| API keys: the hash is checked in constant time, revocation and expiry are enforced. But revoked or expired was reported *before* the secret was checked, so a key's prefix (not secret) told anyone whether that key exists or was revoked | **Fixed**: the secret is checked first |
| Authorization is written twice, as JavaScript in the API and as RLS in the database (#49) | **Follow-up**: #49 |

## 3. Input validation and request shaping

| Check | Result |
| --- | --- |
| Request bodies are capped (`REFHUB_API_MAX_BODY_BYTES`), bulk writes too (`REFHUB_API_MAX_BULK_ITEMS`), and page sizes at 200 | OK |
| URL import (`/vaults/:id/import/url`) only stores the URL; it doesn't fetch it | OK |
| Server-side fetches of client-supplied URLs (a PDF's `source_url`, `/pdf-metadata`, Unpaywall results) were guarded by hostname text only. Redirects were followed unchecked, a PDF link found in an HTML page was fetched unchecked, IPv6 and some reserved IPv4 ranges weren't covered, and a body without `Content-Length` was read whole | **Fixed** (`src/safeFetch.js`): every hop, redirects included, is checked by the addresses its name resolves to, against private, loopback, link-local and reserved ranges (IPv4 and IPv6, mapped and NAT64 forms). At most 5 redirects; the user's cookie is dropped when the origin changes; bodies are capped while streaming |
| Residual: DNS can answer differently between the check and the connection (rebinding) | Accepted for now. The response is only used if it's a PDF. Pinning the checked address in the HTTP agent would close it |

## 4. Rate limits and abuse resistance

| Check | Result |
| --- | --- |
| Semantic Scholar calls on the shared key go through a shared rate limit (`take_semantic_scholar_rate_limit`); OpenAlex through a daily budget (`take_openalex_budget`); both degrade to the other provider or a stale cache instead of retrying | OK |
| Users' own provider keys skip the shared limits and fall back to them when the key fails | OK |
| There's no per-key or per-user rate limit on the rest of the API: a leaked or misbehaving key can hammer writes, imports and exports | **Follow-up**: #70 |

## 5. Logging

| Check | Result |
| --- | --- |
| No request bodies, tokens, API keys or cookies are logged; cookies are logged only as `hasCookieHeader` | OK |
| PDF fetches logged full URLs (source, redirect target, wrapper, referer). Publisher PDF links are often pre-signed, so their query strings carry signatures and tokens | **Fixed**: logged as origin and path only (`redactUrl`) |
| Database error text was returned to clients by BibTeX import and bulk create/upsert (`errors[]`), by the item update's rollup error (`details.postgres_message`), and in the Drive callback's redirect URL (`gdrive_message`) | **Fixed**: fixed messages by code (`entryErrorMessage`), and codes from the web app's whitelist in the redirect. The cause is logged with the request id |
| Unhandled errors become `500 internal_error`, with the cause logged (`toSafeErrorResponse`) | OK |

## 6. Dependencies and runtime

| Check | Result |
| --- | --- |
| `npm audit` (development included): 0 vulnerabilities | OK |
| CORS echoes an origin only for `REFHUB_API_ALLOWED_ORIGINS` and browser-extension origins, which still need the user's key or session | OK |
| No debug, test-only or environment-conditional routes reachable in production; no stack traces in responses | OK |
| `functions/api-v1.js` uses Netlify's deprecated Lambda compatibility mode: deploys are refused from 2027-07-01 | **Follow-up**: #68 |
