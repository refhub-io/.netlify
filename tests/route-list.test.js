// The route list (refhub-io/refhub.io#445, refhub-io/.netlify#101): every route the API serves, as the
// CLI, the skill and other clients check theirs against. Built from the router, so it can't drift;
// api-routes.json is the committed copy, so a removed or changed route shows up in review.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildRouteList, routeSnapshot, toEntries } from "../src/routeList.js";
import { API_KEY_ROUTES, SESSION_ROUTES } from "../src/router.js";
import { handler } from "../src/handler.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const list = buildRouteList();
const find = (method, path) => list.routes.find((r) => r.method === method && r.path === path);

describe("the route list", () => {
  it("lists every router route once per method and path, with its scope", () => {
    for (const route of [...SESSION_ROUTES, ...API_KEY_ROUTES]) {
      expect(find(route.method, route.path), `${route.method} ${route.path}`).toMatchObject({ scope: route.scope });
    }
    const keys = list.routes.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("lists both auths for a route in both tables, and one for the others", () => {
    expect(find("POST", "/semantic-scholar/search")?.auth).toEqual(["api_key", "session"]);
    expect(find("GET", "/keys")?.auth).toEqual(["session"]);
    expect(find("GET", "/vaults/:vaultId/items")?.auth).toEqual(["api_key"]);
  });

  it("lists the public routes with auth none", () => {
    expect(find("GET", "/routes")).toMatchObject({ auth: ["none"], scope: null });
    expect(find("GET", "/google-drive/callback")).toMatchObject({ auth: ["none"], scope: null });
  });

  it("is sorted by path, then method", () => {
    const keys = list.routes.map((r) => `${r.path} ${r.method}`);
    expect(keys).toEqual([...keys].sort());
  });

  it("carries only method, path, auth, scope and deprecated", () => {
    for (const entry of list.routes) expect(Object.keys(entry).sort()).toEqual(["auth", "deprecated", "method", "path", "scope"]);
  });

  it("shows a route's deprecation, and null otherwise", () => {
    const deprecated = { since: "3.7.0", removal: "4.0.0", replacement: "GET /new" };
    const entries = toEntries([
      { method: "GET", path: "/old", scope: "vaults:read", deprecated, run: async () => ({ statusCode: 200, headers: {}, body: "" }) },
      { method: "GET", path: "/kept", scope: "vaults:read", run: async () => ({ statusCode: 200, headers: {}, body: "" }) },
    ], "api_key");
    expect(entries.find((e) => e.path === "/old")?.deprecated).toEqual(deprecated);
    expect(entries.find((e) => e.path === "/kept")?.deprecated).toBeNull();
  });

  it("names the API version", () => {
    expect(list.api_version).toBe(pkg.version);
  });

  it("matches the committed api-routes.json (run `npm run routes:snapshot` after changing routes)", () => {
    const committed = JSON.parse(readFileSync(new URL("../api-routes.json", import.meta.url), "utf8"));
    expect(committed).toEqual(routeSnapshot());
  });
});

describe("GET /api/v1/routes", () => {
  it("answers without auth, cacheable", async () => {
    const res = await handler({ httpMethod: "GET", path: "/api/v1/routes", headers: {}, queryStringParameters: null, body: null, isBase64Encoded: false });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=300");
    const body = JSON.parse(res.body);
    expect(body.api_version).toBe(pkg.version);
    expect(body.routes.length).toBe(list.routes.length);
  });
});
