# Contributing to RefHub API

This is the process guide for changes in the `.netlify` backend/API repo. `AGENTS.md` gives coding agents repo-local operating rules; this file is the contributor checklist.

## Brand, style, and identity

Backend docs, route names, examples, errors, and release notes are part of the product surface. Use `refhub-style-guide/refhub-identity.md` for public docs/copy decisions while keeping API responses stable, precise, and automation-friendly.

Core rules:

- Prefer concise, practical wording over marketing copy.
- Preserve lowercase, `//` comment-style headings, snake_case labels, and monospace conventions where the repo surface already uses them.
- Keep examples concrete and operational: vaults, papers, tags, relations, PDFs, exports, agents, and API keys.
- Do not introduce a one-off visual, copy, naming, or interaction style for a single feature.

## Existing conventions

Before adding or changing a route, read `README.md`, `docs/API_USAGE.md`, and nearby handlers in `src/routes/`. `src/router.js` is the route table; `src/handler.js` authenticates and dispatches; `functions/api-v1.js` is only the Netlify function, converting its web `Request` to the handler's event and the result back to a `Response`.

Every route declares its input and output (refhub-io/.netlify#101):

- its schemas live in `src/schemas/<group>.js` and are spread into its router entry, with `enforce: true`: the router refuses input that doesn't match before the handler runs (`unknown_field`, `invalid_<thing>_id`, the field's own code). Don't repeat those shape checks in the handler; keep business rules there;
- a response carries every property its object has: papers go through `completePapers` (`tag_ids`, `drive_pdf_url`), and `tests/complete-responses.test.js` pins each response's columns to the generated database schema; an update route takes every field its object returns (read-only ones accepted and ignored);
- after adding or changing a route or a schema, run `npm run routes:snapshot` (writes `api-routes.json` and `api-openapi.json`, served at `/api/v1/openapi.json`) and add the route to the README's route list (`tests/readme-routes.test.js`).

Preserve existing boundaries:

- session-JWT management routes for account/admin flows;
- `rhk_...` API-key data routes for agent/CLI workflows;
- shared response helpers from `src/http.js`;
- auth and scope helpers from `src/auth.js`;
- route and response shapes that `refhub.io`, `refhub-cli`, and agent skills depend on.

Before structural API changes, open an issue: a route or response-shape change can break the web app, the CLI, the extension and the skill (their daily drift checks will say so).

## Scope and branch discipline

Do the work that was asked for. Keep unrelated refactors, dependency churn, formatting sweeps, and opportunistic cleanup out of focused PRs unless they are required.

## Pull requests

Never commit directly to `main`. `main` deploys automatically via Netlify after merge.

Use a fresh branch from current `origin/main`:

- `fix/...` for bugs.
- `feature/...` for new endpoints or provider behavior.
- `docs/...` for documentation-only changes.
- `chore/...` for maintenance.

Open a PR for every change.

## Verification

Run the relevant checks before opening a PR:

```sh
npm run check
npm run typecheck
npm run lint
npm test
```

`npm run typecheck` checks every JavaScript file under `src/` and `functions/` against the JSDoc types in `src/types.js` (`checkJs` in `tsconfig.json`, refhub-io/refhub.io#267). A new file is checked as soon as it exists; there's nothing to opt in to. Those types come from `src/generated/database.ts`, a verbatim copy of refhub.io's generated database types: when refhub.io's schema changes, CI's "Database types" job turns red; run `npm run types:sync` and commit the copy. Type a package that ships no types in `src/declarations/` (see `pdf-parse.d.ts`). Don't turn checking off for a file (`// @ts-nocheck`) or a line (`// @ts-ignore`): `npm run lint` refuses both (ESLint, `eslint.config.js`, also in CI). If a cast is needed, write it with a comment saying why it holds; if a lint rule has to be disabled for a line, say why in the disable comment.

Some tests require local placeholder env:

```sh
SUPABASE_URL=http://localhost \
SUPABASE_SERVICE_ROLE_KEY=dummy \
REFHUB_API_KEY_PEPPER=dummy \
REFHUB_API_AUDIT_DISABLED=true \
npm test
```

For anything touching auth, scopes, route ownership, or RLS-adjacent behavior, double-check the route family manually. There is no separate staging safety net.

## Changelog and semver

Keep `CHANGELOG.md` current in the same PR as the shipped change. The file uses Keep a Changelog and Semantic Versioning.

Bump `package.json` and `package-lock.json` for shipped changes.

- Patch: internal fixes, documentation that affects API consumers, non-breaking tweaks.
- Minor: new endpoints or additive response fields.
- Major: breaking changes to routes, auth, scopes, or response shapes. Call out major changes explicitly to whoever is touching `refhub.io`, `refhub-cli`, and `refhub-skill` in the same work session.

## Security and credentials

Never commit API keys, bearer tokens, Supabase service-role keys, local env files, production dumps, or user-specific credentials. Examples must use placeholders only.
