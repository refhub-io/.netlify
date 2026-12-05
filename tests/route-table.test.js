import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/auth.js", async (importOriginal) => ({
  ...(await importOriginal()),
  authenticateApiKey: vi.fn(),
  authenticateManagementUser: vi.fn(),
}));

import { API_SCOPES, authenticateApiKey } from "../src/auth.js";
import { API_KEY_ROUTES, SESSION_ROUTES, matchRoute } from "../src/router.js";
import { handler } from "../functions/api-v1.js";

const SCOPES = Object.values(API_SCOPES);
const ALL_ROUTES = [...SESSION_ROUTES.map((r) => ["session", r]), ...API_KEY_ROUTES.map((r) => ["api key", r])];

// A database client that fails on any use: a request that reaches a handler turns into a 500.
const untouchable = new Proxy({}, { get: () => { throw new Error("the handler ran"); } });

function principalWithout(scope) {
  return { authType: "api_key", keyId: "k", userId: "u", label: "l", scopes: new Set(SCOPES.filter((s) => s !== scope)), restrictedVaultIds: null };
}

function pathFor(pattern) {
  return `/api/v1${pattern.replace(/:[A-Za-z]+/g, "00000000-0000-4000-8000-000000000000")}`;
}

describe("the route tables", () => {
  it("give every route a scope, or say why it has none", () => {
    for (const [auth, route] of ALL_ROUTES) {
      const where = `${auth} ${route.method} ${route.path}`;
      expect(Object.hasOwn(route, "scope"), `${where} declares no scope`).toBe(true);
      if (route.scope === null) {
        expect(typeof route.scopeExempt === "string" && route.scopeExempt.length > 10, `${where} has no scope and no reason`).toBe(true);
      } else {
        expect(SCOPES, `${where} has an unknown scope`).toContain(route.scope);
      }
    }
  });

  it("say how each API-key route queries the database: as the key's owner under RLS, or why not (#49)", () => {
    for (const route of API_KEY_ROUTES) {
      const where = `${route.method} ${route.path}`;
      const why = route.serviceRole;
      expect(Boolean(route.rls) !== (why !== undefined), `${where} needs exactly one of rls: true or serviceRole`).toBe(true);
      if (why !== undefined) expect(typeof why === "string" && why.length > 20, `${where} gives no reason for the service role`).toBe(true);
    }
  });

  it("list each method and path once per table", () => {
    for (const table of [SESSION_ROUTES, API_KEY_ROUTES]) {
      const keys = table.map((r) => `${r.method} ${r.path}`);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it("match in order, literal segments and parameters alike", () => {
    expect(matchRoute(API_KEY_ROUTES, "POST", ["vaults", "v1", "items", "upsert"]).route.path).toBe("/vaults/:vaultId/items/upsert");
    expect(matchRoute(API_KEY_ROUTES, "GET", ["vaults", "v1", "items", "i1"])).toMatchObject({ route: { path: "/vaults/:vaultId/items/:itemId" }, params: { vaultId: "v1", itemId: "i1" } });
    expect(matchRoute(API_KEY_ROUTES, "PUT", ["vaults", "v1"])).toBeNull();
    expect(matchRoute(API_KEY_ROUTES, "GET", ["vaults", "v1", "nope"])).toBeNull();
  });
});

describe("the router checks each API-key route's scope before its handler", () => {
  beforeEach(() => vi.mocked(authenticateApiKey).mockReset());

  for (const route of API_KEY_ROUTES.filter((r) => r.scope)) {
    it(`${route.method} ${route.path} needs ${route.scope}`, async () => {
      vi.mocked(authenticateApiKey).mockResolvedValue({ supabase: untouchable, principal: principalWithout(route.scope) });
      const res = await handler({ httpMethod: route.method, path: pathFor(route.path), headers: { authorization: "Bearer rhk_test" }, queryStringParameters: null, body: route.method === "GET" ? null : "{}", isBase64Encoded: false });
      expect(res.statusCode).toBe(403);
      expect(JSON.parse(res.body).error).toMatchObject({ code: "missing_scope", message: `Scope ${route.scope} is required` });
    });
  }

  it("lets a key with the scope through to the handler", async () => {
    vi.mocked(authenticateApiKey).mockResolvedValue({ supabase: untouchable, principal: { ...principalWithout("none"), scopes: new Set(SCOPES) } });
    const res = await handler({ httpMethod: "GET", path: "/api/v1/vaults", headers: { authorization: "Bearer rhk_test" }, queryStringParameters: null, body: null, isBase64Encoded: false });
    // The handler ran and touched the database, which this client refuses.
    expect(res.statusCode).toBe(500);
  });

  it("closes the extension's Drive status to keys without vaults:read", () => {
    expect(matchRoute(API_KEY_ROUTES, "GET", ["extension", "google-drive-status"]).route.scope).toBe(API_SCOPES.READ);
  });
});
