// Routes whose input the router checks against their schemas (refhub-io/.netlify#101). Each bad
// request below gets the status and code its handler gave before, now without reaching the handler
// (the database mock throws if it does). Bibbi's internal calls (callRoute) are checked the same way.
import { describe, expect, it } from "vitest";
import { API_KEY_ROUTES, matchRoute, refuseInvalidInput, runRoute } from "../src/router.js";
import { callRoute } from "../src/bibbi/callRoute.js";
import { makeApiKeyPrincipal, makeContext } from "./helpers.js";

const V = "11111111-1111-4111-8111-111111111111";
const P1 = "22222222-2222-4222-8222-222222222222";
const P2 = "33333333-3333-4333-8333-333333333333";
const untouchable = new Proxy({}, { get: () => { throw new Error("the handler ran"); } });

/** The router's answer to a request that never reaches its handler (the database would throw). */
async function answer(method, path, body, query = {}) {
  const match = matchRoute(API_KEY_ROUTES, method, path.split("/").filter(Boolean));
  const raw = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
  const response = await runRoute(match, { supabase: untouchable, principal: makeApiKeyPrincipal(), context: makeContext(), event: { httpMethod: method, body: raw, queryStringParameters: query, headers: {} } });
  return { status: response.statusCode, code: JSON.parse(response.body).error?.code };
}

const CASES = [
  ["POST", `/vaults/${V}/tags`, {}, "invalid_body"],
  ["POST", `/vaults/${V}/tags`, { name: "   " }, "invalid_body"],
  ["POST", `/vaults/${V}/tags`, { name: "x", titel: "typo" }, "unknown_field"],
  ["PATCH", `/vaults/${V}/tags/${P1}`, { name: "" }, "invalid_body"],
  ["POST", `/vaults/${V}/tags/attach`, { tag_ids: [P1] }, "invalid_body"],
  ["POST", `/vaults/${V}/tags/attach`, { item_id: P1, tag_ids: [] }, "invalid_body"],
  ["POST", `/vaults/${V}/tags/detach`, { item_id: P1 }, "invalid_body"],
  ["POST", `/vaults/${V}/sections`, {}, "invalid_body"],
  ["POST", `/vaults/${V}/sections`, { name: "s", position: 1.5 }, "invalid_body"],
  ["PATCH", `/vaults/${V}/sections/${P1}`, { position: "first" }, "invalid_body"],
  ["POST", `/vaults/${V}/relations`, { publication_id: P1 }, "invalid_body"],
  ["POST", `/vaults/${V}/relations`, { publication_id: P1, related_publication_id: P2, relation_type: "contradict" }, "invalid_relation_type"],
  ["PATCH", `/vaults/${V}/relations/${P1}`, {}, "invalid_body"],
  ["PATCH", `/vaults/${V}/relations/${P1}`, { relation_type: "nope" }, "invalid_relation_type"],
  ["GET", `/vaults/not-a-uuid/tags`, undefined, "invalid_vault_id"],
  ["DELETE", `/vaults/${V}/tags/not-a-uuid`, undefined, "invalid_tag_id"],
  ["POST", `/vaults/${V}/tags`, "{oops", "invalid_json"],
];

describe("tags, sections and relations: checked by the router", () => {
  for (const [method, path, body, code] of CASES) {
    it(`${method} ${path.replace(V, ":vaultId").replace(P1, ":id")} ${JSON.stringify(body) ?? ""} → 400 ${code}`, async () => {
      expect(await answer(method, path, body)).toEqual({ status: 400, code });
    });
  }

  it("marks these routes enforced", () => {
    for (const route of API_KEY_ROUTES.filter((r) => /^\/vaults\/:vaultId\/(tags|sections|relations)/.test(r.path))) {
      expect(route.enforce, `${route.method} ${route.path}`).toBe(true);
    }
  });
});

describe("bibbi's internal calls", () => {
  it("are checked against the same schema before the handler runs", async () => {
    const answerFromRoute = await callRoute({
      routes: API_KEY_ROUTES, method: "POST", path: "/vaults/:vaultId/tags/attach", params: { vaultId: V },
      body: { item_id: P1, tag_ids: [P2], extra: "a model's invention" },
      principal: makeApiKeyPrincipal(), admin: untouchable, userSupabase: () => untouchable,
    });
    expect(answerFromRoute).toMatchObject({ status: 400, error: { code: "unknown_field" } });
  });
});

const S = "44444444-4444-4444-8444-444444444444";
const VAULT_CASES = [
  ["POST", "/vaults", {}, "invalid_body"],
  ["POST", "/vaults", { name: "v", colour: "red" }, "unknown_field"],
  ["POST", "/vaults", { name: "v", visibility: "public" }, "invalid_body"],
  ["POST", "/vaults", { name: "v", visibility: "secret" }, "invalid_body"],
  ["POST", "/vaults", { name: "v", bibbi_allowed: "yes" }, "invalid_body"],
  ["PATCH", `/vaults/${V}`, { name: "" }, "invalid_body"],
  ["PATCH", `/vaults/${V}`, { visibility: "public" }, "invalid_body"],
  ["PATCH", `/vaults/${V}`, { colour: "red" }, "unknown_field"],
  ["PATCH", `/vaults/${V}/visibility`, {}, "invalid_body"],
  ["PATCH", `/vaults/${V}/visibility`, { visibility: "secret" }, "invalid_body"],
  ["POST", `/vaults/${V}/shares`, { role: "viewer" }, "invalid_body"],
  ["POST", `/vaults/${V}/shares`, { email: "a@b.co", role: "owner" }, "invalid_body"],
  ["PATCH", `/vaults/${V}/shares/${S}`, {}, "invalid_body"],
  ["PATCH", `/vaults/${V}/shares/${S}`, { role: "admin" }, "invalid_body"],
  ["GET", "/vaults/not-a-uuid", undefined, "invalid_vault_id"],
  ["DELETE", `/vaults/${V}/shares/nope`, undefined, "invalid_share_id"],
];

describe("vaults and shares: checked by the router", () => {
  for (const [method, path, body, code] of VAULT_CASES.filter((c) => c[3])) {
    it(`${method} ${path.replace(V, ":vaultId").replace(S, ":shareId")} ${JSON.stringify(body) ?? ""} → 400 ${code}`, async () => {
      expect(await answer(method, path, body)).toEqual({ status: 400, code });
    });
  }

  it("refuses bad query values on its reads, with their codes", async () => {
    expect(await answer("GET", `/vaults/${V}/export`, undefined, { format: "csv" })).toEqual({ status: 400, code: "unsupported_format" });
    expect(await answer("GET", `/vaults/${V}/changes`, undefined, {})).toEqual({ status: 400, code: "invalid_query" });
    expect(await answer("GET", `/vaults/${V}/audit`, undefined, { per_page: "abc" })).toEqual({ status: 400, code: "invalid_query" });
  });

  it("lets a read's unknown query params through, as before", () => {
    const route = API_KEY_ROUTES.find((r) => r.method === "GET" && r.path === "/vaults/:vaultId/audit");
    expect(refuseInvalidInput(route, { vaultId: V }, { body: undefined, queryStringParameters: { since: "2026-01-01", utm_source: "x" } }, "r")).toBeNull();
    const changes = API_KEY_ROUTES.find((r) => r.method === "GET" && r.path === "/vaults/:vaultId/changes");
    expect(refuseInvalidInput(changes, { vaultId: V }, { body: undefined, queryStringParameters: { since: "2026-01-01" } }, "r")).toBeNull();
  });

  it("marks the group enforced, and leaves the imports to the papers group", () => {
    const group = API_KEY_ROUTES.filter((r) => r.path === "/vaults" || /^\/vaults\/:vaultId(\/(archive|visibility|shares|stats|changes|audit|export)(\/:shareId)?)?$/.test(r.path));
    expect(group).toHaveLength(15);
    for (const route of group) expect(route.enforce, `${route.method} ${route.path}`).toBe(true);
    for (const route of API_KEY_ROUTES.filter((r) => r.path.includes("/import/"))) expect(route.enforce).toBeFalsy();
  });
});
