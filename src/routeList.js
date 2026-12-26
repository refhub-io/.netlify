// The API's route list (refhub-io/refhub.io#445, refhub-io/.netlify#101), served at GET /api/v1/routes:
// every route, its method, path, how it's authenticated, its scope, and whether it's deprecated.
// The CLI and the skill check the routes they use against it. It's built from the router's own
// tables, so it can't drift from what the API serves; api-routes.json is the committed copy
// (npm run routes:snapshot), so a removed or changed route shows up in review.
import { readFileSync } from "node:fs";
import { API_KEY_ROUTES, SESSION_ROUTES } from "./router.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

/**
 * @typedef {"session" | "api_key" | "none"} RouteAuth
 * @typedef {{ since: string; removal: string; replacement?: string }} RouteDeprecation
 * @typedef {{ method: string; path: string; auth: RouteAuth[]; scope: string | null; deprecated: RouteDeprecation | null }} RouteEntry
 */

/** Routes answered before any auth (src/handler.js), outside the router's tables. */
/** @type {RouteEntry[]} */
const PUBLIC_ROUTES = [
  { method: "GET", path: "/routes", auth: ["none"], scope: null, deprecated: null },
  { method: "GET", path: "/openapi.json", auth: ["none"], scope: null, deprecated: null },
  { method: "GET", path: "/google-drive/callback", auth: ["none"], scope: null, deprecated: null },
];

/**
 * One table's routes as list entries.
 * @param {import('./router.js').Route[]} routes
 * @param {RouteAuth} auth
 * @returns {RouteEntry[]}
 */
export function toEntries(routes, auth) {
  return routes.map((route) => ({
    method: route.method,
    path: route.path,
    auth: [auth],
    scope: route.scope,
    deprecated: route.deprecated ?? null,
  }));
}

/** @returns {RouteEntry[]} every route once per method and path, sorted by path then method. */
function allEntries() {
  /** @type {Map<string, RouteEntry>} */
  const byKey = new Map();
  for (const entry of [...toEntries(SESSION_ROUTES, "session"), ...toEntries(API_KEY_ROUTES, "api_key"), ...PUBLIC_ROUTES]) {
    const key = `${entry.method} ${entry.path}`;
    const seen = byKey.get(key);
    if (seen) {
      seen.auth = [...new Set([...seen.auth, ...entry.auth])].sort();
      seen.deprecated = seen.deprecated ?? entry.deprecated;
    } else {
      byKey.set(key, { ...entry, auth: [...entry.auth] });
    }
  }
  const sortKey = (/** @type {RouteEntry} */ e) => `${e.path} ${e.method}`;
  return [...byKey.values()].sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
}

/** @returns {{ api_version: string; routes: RouteEntry[] }} */
export function buildRouteList() {
  return { api_version: version, routes: allEntries() };
}

/** The committed copy: the routes without the version, which changes every release. */
export function routeSnapshot() {
  return { routes: allEntries() };
}
