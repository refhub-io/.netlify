// Routes whose input the router checks against their schemas (refhub-io/.netlify#101). Each bad
// request below gets the status and code its handler gave before, now without reaching the handler
// (the database mock throws if it does). Bibbi's internal calls (callRoute) are checked the same way.
import { describe, expect, it } from "vitest";
import { API_KEY_ROUTES, matchRoute, runRoute } from "../src/router.js";
import { callRoute } from "../src/bibbi/callRoute.js";
import { makeApiKeyPrincipal, makeContext } from "./helpers.js";

const V = "11111111-1111-4111-8111-111111111111";
const P1 = "22222222-2222-4222-8222-222222222222";
const P2 = "33333333-3333-4333-8333-333333333333";
const untouchable = new Proxy({}, { get: () => { throw new Error("the handler ran"); } });

/** The router's answer to a request that never reaches its handler (the database would throw). */
async function answer(method, path, body) {
  const match = matchRoute(API_KEY_ROUTES, method, path.split("/").filter(Boolean));
  const raw = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
  const response = await runRoute(match, { supabase: untouchable, principal: makeApiKeyPrincipal(), context: makeContext(), event: { httpMethod: method, body: raw, queryStringParameters: {}, headers: {} } });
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
