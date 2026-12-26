# AGENTS.md

Repo-local operating guide for coding agents working in this repo. The point is that agent behavior stays consistent no matter which tool or session is doing the work. Contributor process lives in `CONTRIBUTING.md`.

## 1. Check existing conventions first

Before adding or changing a route, read `README.md` (route list, auth model, `src/` structure) and `docs/API_USAGE.md`. Match the existing patterns: session-JWT management routes vs. `rhk_...` API-key data routes, the shared helpers in `src/http.js`/`src/auth.js`, and the response shapes already in use. Don't invent a new convention for one endpoint.

Every route declares its input and output (refhub-io/.netlify#101):

- its schemas live in `src/schemas/<group>.js` and are spread into its router entry, with `enforce: true`: the router refuses input that doesn't match before the handler runs (`unknown_field`, `invalid_<thing>_id`, the field's own code). Don't repeat those shape checks in the handler; keep business rules there;
- a response carries every property its object has: papers go through `completePapers` (`tag_ids`, `drive_pdf_url`), and `tests/complete-responses.test.js` pins each response's columns to the generated database schema; an update route takes every field its object returns (read-only ones accepted and ignored);
- after adding or changing a route or a schema, run `npm run routes:snapshot` (writes `api-routes.json` and `api-openapi.json`, served at `/api/v1/openapi.json`) and add the route to the README's route list (`tests/readme-routes.test.js`).

This API is a shared dependency of `refhub.io` and `refhub-cli` (and agent integrations like `refhub-skill`) — a route or response-shape change here can break all of them. Open an issue before making structural changes; the CLI's and the skill's daily drift checks compare what they send and document against `/api/v1/openapi.json`.

## 2. Do the work that's actually asked for

No unrequested refactors, no speculative abstractions, no drive-by cleanups bundled into an unrelated change. If you notice something else worth fixing while you're in there, say so — don't silently expand the scope of the current task.

## 3. Commit as soon as a fix or feature works

Don't let one commit accumulate multiple unrelated changes, and don't sit on working code uncommitted. As soon as a change does what it was supposed to do, verify it and commit it:

- `npm test` — all tests passing
- `npm run check` — syntax-checks every `.js` file under `functions/`, `src/` and `scripts/` (`node --check`)
- For anything touching auth, scopes, or RLS-adjacent logic: double-check by hand, this backend has no separate staging environment

Small, working commits are easier to review, bisect, and revert than one large commit at the end.

## 4. Ship as a branch + PR

Never commit directly to `main`. Do the work on a feature/fix branch, then push and open a PR. **`main` deploys automatically via Netlify on merge** — there is no manual deploy gate, so nothing lands on `main` without review.

## 5. Keep `CHANGELOG.md` current

Update `CHANGELOG.md` (Keep a Changelog format, already in use) in the same PR as the change it documents. A shipped change without a changelog entry isn't done — don't let it drift and get backfilled later.

## 6. Versioning policy

Bump `package.json`'s version for every shipped change:

- **Patch** (`2.1.X`): version bump + `CHANGELOG.md` entry. Internal fixes, non-breaking tweaks.
- **Minor** (`2.X.0`): version bump + `CHANGELOG.md` entry with a clear "Added" section. Use this tier for new endpoints or additive, backward-compatible response fields.
- **Major** (`X.0.0`): version bump + `CHANGELOG.md` entry + a git tag, and call it out explicitly to whoever's touching `refhub.io`/`refhub-cli`/`refhub-skill` in the same work session — this tier is for breaking changes to routes, auth, or response shapes that those consumers depend on.

## Anything else worth doing before you start

- Check `git status` and recent `git log` before touching anything — know what's already in flight versus what you're about to add.
- Run the full test suite once at the start so you know the baseline is green, and any later failure is yours to fix, not inherited.
- If the task is large or the requirements are ambiguous, write a short plan and get it confirmed before touching code — don't guess at scope, especially for anything auth- or RLS-adjacent.
