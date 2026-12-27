// Routes whose input the router checks against their schemas (refhub-io/.netlify#101). Each bad
// request below gets the status and code its handler gave before, now without reaching the handler
// (the database mock throws if it does). Bibbi's internal calls (callRoute) are checked the same way.
import { describe, expect, it } from "vitest";
import { API_KEY_ROUTES, SESSION_ROUTES, matchRoute, refuseInvalidInput, runRoute } from "../src/router.js";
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
  ["POST", `/vaults/${V}/tags/apply`, { item_ids: [], add: [P1] }, "invalid_body"],
  ["POST", `/vaults/${V}/tags/apply`, { item_ids: Array.from({ length: 51 }, () => P1), add: [P1] }, "invalid_body"],
  ["POST", `/vaults/${V}/tags/apply`, { item_ids: [P1], add_names: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"] }, "invalid_body"],
  ["POST", `/vaults/${V}/sections/arrange`, { sections: "x" }, "invalid_body"],
  ["POST", `/vaults/${V}/sections/arrange`, { sections: [{ name: "a", item_ids: ["nope"] }] }, "invalid_body"],
  ["POST", `/vaults/${V}/sections/arrange`, { sections: [{ name: " " }] }, "invalid_body"],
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

  it("marks the group enforced", () => {
    const group = API_KEY_ROUTES.filter((r) => r.path === "/vaults" || /^\/vaults\/:vaultId(\/(archive|visibility|shares|stats|changes|audit|export)(\/:shareId)?)?$/.test(r.path));
    expect(group).toHaveLength(15);
    for (const route of group) expect(route.enforce, `${route.method} ${route.path}`).toBe(true);
  });
});

const I = "55555555-5555-4555-8555-555555555555";
const PAPER_CASES = [
  ["POST", `/vaults/${V}/items`, { items: [] }, "invalid_body"],
  ["POST", `/vaults/${V}/items`, { items: [{}] }, "invalid_item"],
  ["POST", `/vaults/${V}/items`, { items: [{ title: "   " }] }, "invalid_item"],
  ["POST", `/vaults/${V}/items`, { items: [{ title: "x", titel: "y" }] }, "unknown_field"],
  ["POST", `/vaults/${V}/items`, { items: [{ title: "x", year: "2020" }] }, "invalid_body"],
  ["POST", `/vaults/${V}/items`, { papers: [{ title: "x" }] }, "unknown_field"],
  ["POST", `/vaults/${V}/items/upsert`, { items: [{ title: "x", colour: 1 }] }, "unknown_field"],
  ["POST", `/vaults/${V}/items/import-preview`, { items: [{ title: "x", authors: "A B" }] }, "invalid_body"],
  ["PATCH", `/vaults/${V}/items/${I}`, { year: "twenty" }, "invalid_body"],
  ["PATCH", `/vaults/${V}/items/${I}`, { titel: "x" }, "unknown_field"],
  ["PATCH", `/vaults/${V}/items/state`, { reading_state: "read" }, "invalid_body"],
  ["PATCH", `/vaults/${V}/items/state`, { all: true, reading_state: "finished" }, "invalid_body"],
  ["POST", `/vaults/${V}/import/doi`, {}, "invalid_body"],
  ["POST", `/vaults/${V}/import/bibtex`, {}, "invalid_body"],
  ["POST", `/vaults/${V}/import/url`, { url: "" }, "invalid_body"],
  ["POST", `/vaults/${V}/items/${I}/pdf`, {}, "invalid_source_url"],
  ["POST", `/vaults/${V}/items/${I}/pdf/complete`, {}, "missing_file_id"],
  ["POST", "/pdf-metadata", { cookie_header: "a=b" }, "invalid_source_url"],
  ["GET", `/vaults/${V}/items/not-a-uuid`, undefined, "invalid_item_id"],
  ["DELETE", `/vaults/nope/items/${I}`, undefined, "invalid_vault_id"],
];

describe("papers: checked by the router", () => {
  for (const [method, path, body, code] of PAPER_CASES) {
    it(`${method} ${path.replace(V, ":vaultId").replace(I, ":itemId")} ${JSON.stringify(body) ?? ""} → 400 ${code}`, async () => {
      expect(await answer(method, path, body)).toEqual({ status: 400, code });
    });
  }

  it("refuses bad query values on its reads", async () => {
    expect(await answer("GET", `/vaults/${V}/items`, undefined, { per_page: "abc" })).toEqual({ status: 400, code: "invalid_query" });
    expect(await answer("GET", `/vaults/${V}/search`, undefined, { year: "twenty" })).toEqual({ status: 400, code: "invalid_query" });
  });

  /** @param {string} method @param {string} path @param {unknown} body @param {Record<string, string>} [query] */
  const passes = (method, path, body, query = {}) => {
    const match = matchRoute(API_KEY_ROUTES, method, path.split("/").filter(Boolean));
    return refuseInvalidInput(match.route, match.params, { body: body === undefined ? undefined : JSON.stringify(body), queryStringParameters: query }, "r");
  };

  it("leaves a paper without a title to upsert and preview, which report it per item as before", () => {
    expect(passes("POST", `/vaults/${V}/items/upsert`, { items: [{ doi: "10.1/x" }, { title: "ok" }] })).toBeNull();
    expect(passes("POST", `/vaults/${V}/items/import-preview`, { items: [{ doi: "10.1/x" }] })).toBeNull();
  });

  it("takes what every released extension sends", () => {
    // 1.0.0 and 2.x: nine captured fields; v3: up to 18 (checked in check-inputs too).
    const old = { title: "T", authors: ["A B"], year: 2024, journal: "J", doi: "10.1/x", url: "https://x", abstract: "a", publication_type: "article", pdf_url: "https://x.pdf" };
    expect(passes("POST", `/vaults/${V}/items`, { items: [old] })).toBeNull();
    expect(passes("POST", `/vaults/${V}/items/${I}/pdf`, { source_url: "https://x.pdf", cookie_header: "a=b", referer: "https://x" })).toBeNull();
    expect(passes("POST", `/vaults/${V}/items/${I}/pdf/complete`, { file_id: "f1", web_view_link: null, source_url: "https://x.pdf" })).toBeNull();
    expect(passes("POST", "/pdf-metadata", { source_url: "https://x.pdf", referer: "https://x" })).toBeNull();
    expect(passes("POST", `/vaults/${V}/items/import-preview`, { items: [{ title: "T", doi: "10.1/x" }] })).toBeNull();
  });

  it("marks the group enforced", () => {
    const group = API_KEY_ROUTES.filter((r) => r.path === "/pdf-metadata" || /^\/vaults\/:vaultId\/(items|search|import)/.test(r.path));
    expect(group).toHaveLength(20);
    for (const route of group) expect(route.enforce, `${route.method} ${route.path}`).toBe(true);
  });
});

const INBOX_CASES = [
  ["POST", "/inbox", {}, "invalid_body"],
  ["POST", "/inbox", { source_type: "web", source_ref: "x" }, "invalid_body"],
  ["POST", "/inbox", { source_type: "doi", source_ref: "10.1/x", vault: "v" }, "unknown_field"],
  ["POST", `/inbox/${I}/accept`, {}, "invalid_body"],
  ["POST", `/inbox/${I}/accept`, { vault_id: V, tags: [] }, "unknown_field"],
  ["POST", "/inbox/not-a-uuid/reject", undefined, "invalid_inbox_item_id"],
  ["DELETE", "/inbox/nope", undefined, "invalid_inbox_item_id"],
  ["POST", "/semantic-scholar/search", {}, "invalid_query"],
  ["POST", "/semantic-scholar/search", { query: "x", limit: 50 }, "invalid_limit"],
  ["POST", "/semantic-scholar/search", { query: "x", q: "y" }, "unknown_field"],
  ["POST", "/semantic-scholar/references", {}, "invalid_paper_id"],
  ["POST", "/semantic-scholar/recommendations", { paper_ids: [] }, "invalid_paper_id"],
  ["POST", "/semantic-scholar/lookup", { doi: 5 }, "invalid_lookup_request"],
  ["POST", "/semantic-scholar/doi-metadata", {}, "invalid_doi"],
];

/** @param {import('../src/router.js').Route[]} routes */
async function answerOn(routes, method, path, body, query = {}) {
  const match = matchRoute(routes, method, path.split("/").filter(Boolean));
  const response = await runRoute(match, { supabase: untouchable, principal: makeApiKeyPrincipal(), context: makeContext(), event: { httpMethod: method, body: body === undefined ? undefined : JSON.stringify(body), queryStringParameters: query, headers: {} } });
  return { status: response.statusCode, code: JSON.parse(response.body).error?.code };
}
/** @param {import('../src/router.js').Route[]} routes */
const passesOn = (routes, method, path, body) => {
  const match = matchRoute(routes, method, path.split("/").filter(Boolean));
  return refuseInvalidInput(match.route, match.params, { body: body === undefined ? undefined : JSON.stringify(body), queryStringParameters: {} }, "r");
};

describe("inbox and Semantic Scholar: checked by the router", () => {
  for (const [method, path, body, code] of INBOX_CASES) {
    it(`${method} ${path.replace(I, ":itemId")} ${JSON.stringify(body) ?? ""} → 400 ${code}`, async () => {
      expect(await answerOn(API_KEY_ROUTES, method, path, body)).toEqual({ status: 400, code });
    });
  }

  it("checks the session's Semantic Scholar routes the same way", async () => {
    expect(await answerOn(SESSION_ROUTES, "POST", "/semantic-scholar/search", { query: "x", limit: 0 })).toEqual({ status: 400, code: "invalid_limit" });
    expect(await answerOn(SESSION_ROUTES, "POST", "/semantic-scholar/citations", { paper_id: "x", extra: 1 })).toEqual({ status: 400, code: "unknown_field" });
  });

  it("refuses a bad inbox page", async () => {
    expect(await answerOn(API_KEY_ROUTES, "GET", "/inbox", undefined, { per_page: "abc" })).toEqual({ status: 400, code: "invalid_query" });
  });

  it("takes what the web app, the CLI, the extension and bibbi send", () => {
    // web app (session): src/lib/semanticScholar.ts, src/lib/bibtex.ts
    for (const [path, body] of [
      ["/semantic-scholar/lookup", { doi: "10.1/x" }], ["/semantic-scholar/lookup", { title: "A title" }],
      ["/semantic-scholar/references", { paper_id: "abc", limit: 25 }], ["/semantic-scholar/citations", { paper_id: "abc", limit: 25 }],
      ["/semantic-scholar/recommendations", { paper_ids: ["a", "b", "c", "d", "e"], limit: 25 }],
      ["/semantic-scholar/search", { query: "attention", limit: 25 }], ["/semantic-scholar/search", { query: "a title", limit: 5 }],
      ["/semantic-scholar/doi-metadata", { doi: "10.1/x" }],
    ]) expect(passesOn(SESSION_ROUTES, "POST", path, body), path).toBeNull();
    // CLI and the extension (API key)
    for (const [path, body] of [
      ["/semantic-scholar/doi-metadata", { doi: "10.1/x" }], ["/semantic-scholar/search", { query: "x" }],
      ["/semantic-scholar/recommendations", { paper_id: "abc" }], ["/semantic-scholar/cited-by", { paper_id: "abc", limit: 10 }],
      ["/inbox", { source_type: "doi", source_ref: "10.1/x" }], ["/inbox", { source_type: "bibtex", source_ref: "@misc{k, title={T}}" }],
      ["/inbox", { source_type: "manual", parsed_fields: { title: "T" } }],
      [`/inbox/${I}/accept`, { vault_id: V, tag_ids: [] }],
    ]) expect(passesOn(API_KEY_ROUTES, "POST", path, body), path).toBeNull();
    for (const action of ["reject", "merge", "postpone"]) expect(passesOn(API_KEY_ROUTES, "POST", `/inbox/${I}/${action}`, undefined), action).toBeNull();
  });

  it("marks the group enforced", () => {
    const keyGroup = API_KEY_ROUTES.filter((r) => /^\/(inbox|semantic-scholar|extension)/.test(r.path));
    const sessionGroup = SESSION_ROUTES.filter((r) => r.path.startsWith("/semantic-scholar"));
    expect(keyGroup).toHaveLength(16);
    expect(sessionGroup).toHaveLength(8);
    for (const route of [...keyGroup, ...sessionGroup]) expect(route.enforce, `${route.method} ${route.path}`).toBe(true);
  });
});

const ACCOUNT_CASES = [
  ["POST", "/keys", {}, "invalid_label"],
  ["POST", "/keys", { label: "x", labl: "y" }, "unknown_field"],
  ["POST", "/keys", { label: "x", scopes: "all" }, "invalid_scopes"],
  ["POST", "/keys", { label: "x", expires_at: 5 }, "invalid_expires_at"],
  ["POST", "/keys", { label: "x", vault_ids: ["nope"] }, "invalid_vault_ids"],
  ["DELETE", "/keys/nope", undefined, "invalid_key_id"],
  ["POST", "/keys/nope/revoke", undefined, "invalid_key_id"],
  ["POST", "/provider-keys/openai", { key: "x" }, "unknown_field"],
  ["POST", "/google-drive/connect", { returnTo: "/x" }, "unknown_field"],
  ["POST", `/google-drive/vaults/${V}/items/${I}/pdf/complete`, {}, "missing_file_id"],
  ["POST", `/google-drive/vaults/nope/items/${I}/pdf/session`, undefined, "invalid_vault_id"],
  ["POST", "/publications/not-a-uuid/pdf/session", undefined, "invalid_publication_id"],
  ["POST", `/publications/${I}/pdf/complete`, { file_id: "f", extra: 1 }, "unknown_field"],
];

describe("account routes: checked by the router", () => {
  for (const [method, path, body, code] of ACCOUNT_CASES) {
    it(`${method} ${path.replace(V, ":vaultId").replace(I, ":id")} ${JSON.stringify(body) ?? ""} → 400 ${code}`, async () => {
      expect(await answerOn(SESSION_ROUTES, method, path, body)).toEqual({ status: 400, code });
    });
  }

  it("refuses a bad audit page", async () => {
    expect(await answerOn(SESSION_ROUTES, "GET", "/audit", undefined, { per_page: "abc" })).toEqual({ status: 400, code: "invalid_query" });
  });

  it("takes what the web app sends", () => {
    // src/lib/apiKeys.ts, providerKeys.ts, googleDrive.ts, pdfUpload.ts
    for (const [method, path, body] of [
      ["POST", "/keys", { label: "agent", description: null, scopes: ["vaults:read"], expires_at: null, vault_ids: [] }],
      ["POST", "/keys", { label: "agent", description: "x", scopes: ["vaults:read", "vaults:write"], expires_at: "2027-01-01T00:00:00.000Z", vault_ids: [V] }],
      ["POST", `/keys/${I}/revoke`, undefined], ["DELETE", `/keys/${I}`, undefined],
      ["POST", "/provider-keys/openai", { api_key: "sk-test" }],
      ["POST", "/provider-keys/custom", { base_url: "https://llm.example/v1", api_key: "k" }],
      ["POST", "/provider-keys/custom", { base_url: "https://llm.example/v1" }],
      ["DELETE", "/provider-keys/custom", undefined],
      ["POST", "/google-drive/connect", { return_to: "/profile" }], ["POST", "/google-drive/folder", undefined], ["DELETE", "/google-drive", undefined],
      ["POST", `/google-drive/vaults/${V}/items/${I}/pdf/session`, undefined],
      ["POST", `/google-drive/vaults/${V}/items/${I}/pdf/complete`, { file_id: "f1", web_view_link: "https://drive" }],
      ["POST", `/google-drive/vaults/${V}/items/${I}/pdf`, { source_url: "https://x.pdf" }],
      ["POST", `/publications/${I}/pdf/session`, undefined],
      ["POST", `/publications/${I}/pdf/complete`, { file_id: "f1", web_view_link: null }],
    ]) expect(passesOn(SESSION_ROUTES, method, path, body), `${method} ${path}`).toBeNull();
    const audit = SESSION_ROUTES.find((r) => r.method === "GET" && r.path === "/audit");
    expect(refuseInvalidInput(audit, {}, { body: undefined, queryStringParameters: { key_id: I, per_page: "20" } }, "r")).toBeNull();
  });

  it("marks the group enforced", () => {
    const group = SESSION_ROUTES.filter((r) => /^\/(keys|provider-keys|google-drive|publications|audit)/.test(r.path));
    expect(group).toHaveLength(18);
    for (const route of group) expect(route.enforce, `${route.method} ${route.path}`).toBe(true);
  });
});

const C = "66666666-6666-4666-8666-666666666666";
const BIBBI_CASES = [
  ["PUT", "/bibbi/settings", {}, "invalid_body"],
  ["PUT", "/bibbi/settings", { provider: "openai", model: "x", temperature: 1 }, "unknown_field"],
  ["POST", "/bibbi/conversations", { vault_id: "nope" }, "invalid_body"],
  ["POST", "/bibbi/conversations", { vault: C }, "unknown_field"],
  ["PATCH", `/bibbi/conversations/${C}`, {}, "invalid_title"],
  ["GET", "/bibbi/conversations/nope", undefined, "invalid_conversation_id"],
  ["POST", "/bibbi/proposals/nope/approve", {}, "invalid_proposal_id"],
  ["POST", `/bibbi/proposals/${C}/reject`, { reason: "x" }, "unknown_field"],
  ["POST", `/bibbi/conversations/${C}/proposals/approve`, {}, "invalid_body"],
  ["POST", `/bibbi/conversations/${C}/tool-calls/call_1`, { args: {} }, "unknown_field"],
];

describe("bibbi routes: checked by the router", () => {
  for (const [method, path, body, code] of BIBBI_CASES) {
    it(`${method} ${path.replace(C, ":id")} ${JSON.stringify(body) ?? ""} → 400 ${code}`, async () => {
      expect(await answerOn(SESSION_ROUTES, method, path, body)).toEqual({ status: 400, code });
    });
  }

  it("refuses bad query values", async () => {
    expect(await answerOn(SESSION_ROUTES, "GET", "/bibbi/models", undefined, {})).toEqual({ status: 400, code: "invalid_query" });
    expect(await answerOn(SESSION_ROUTES, "GET", `/bibbi/conversations/${C}/export`, undefined, { format: "pdf" })).toEqual({ status: 400, code: "invalid_query" });
  });

  it("takes the model's own tool call ids, which aren't uuids", () => {
    for (const id of ["call_abc123", "chatcmpl-tool-1f3e9a0b7c", "toolu_01A09q90qw90lq917835lq9", C]) {
      expect(passesOn(SESSION_ROUTES, "POST", `/bibbi/conversations/${C}/tool-calls/${id}`, {}), id).toBeNull();
    }
  });

  it("takes what the web app sends (src/lib/bibbi.ts)", () => {
    for (const [method, path, body] of [
      ["PUT", "/bibbi/settings", { provider: "openai", model: "gpt-x", reasoning_effort: null }],
      ["PUT", "/bibbi/settings", { provider: "custom", model: "qwen3-coder", reasoning_effort: "low" }],
      ["POST", "/bibbi/conversations", { vault_id: V }], ["POST", "/bibbi/conversations", { vault_id: null }],
      ["PATCH", `/bibbi/conversations/${C}`, { title: "attention kernels" }],
      ["DELETE", `/bibbi/conversations/${C}`, undefined],
      ["POST", `/bibbi/proposals/${C}/approve`, {}], ["POST", `/bibbi/proposals/${C}/reject`, {}],
      ["POST", `/bibbi/conversations/${C}/proposals/approve`, { proposal_ids: [C] }],
    ]) expect(passesOn(SESSION_ROUTES, method, path, body), `${method} ${path}`).toBeNull();
    const models = SESSION_ROUTES.find((r) => r.method === "GET" && r.path === "/bibbi/models");
    expect(refuseInvalidInput(models, {}, { body: undefined, queryStringParameters: { provider: "openai" } }, "r")).toBeNull();
    const exportRoute = SESSION_ROUTES.find((r) => r.method === "GET" && r.path === "/bibbi/conversations/:conversationId/export");
    for (const format of ["markdown", "json"]) expect(refuseInvalidInput(exportRoute, { conversationId: C }, { body: undefined, queryStringParameters: { format } }, "r")).toBeNull();
  });

  it("marks the group enforced; with it, every route is", () => {
    const group = SESSION_ROUTES.filter((r) => r.path.startsWith("/bibbi"));
    expect(group).toHaveLength(13);
    for (const route of [...API_KEY_ROUTES, ...SESSION_ROUTES]) expect(route.enforce, `${route.method} ${route.path}`).toBe(true);
  });
});

// The handlers' copies of these shape checks are gone (#101 cleanup): each is refused here, by the
// route's schema, with the code the handler gave.
const SCHEMA_ONLY = [
  [API_KEY_ROUTES, "POST", `/vaults/${V}/items`, { items: "x" }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/items`, { items: [{ title: "" }] }, "invalid_item"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/items`, { items: [{ title: "x", section_id: 42 }] }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/items/upsert`, {}, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/items/import-preview`, { items: [] }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/import/doi`, { doi: 5 }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/import/doi`, { doi: "10.1/x", tag_ids: "t" }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/import/bibtex`, { content: 5 }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/import/bibtex`, { content: "@misc{k}", tag_ids: [5] }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/import/url`, {}, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/import/url`, { url: "https://x", tag_ids: {} }, "invalid_body"],
  [API_KEY_ROUTES, "POST", "/inbox", { source_type: "fax" }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/inbox/${I}/accept`, { tag_ids: [] }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/items/${I}/pdf`, { source_url: "  " }, "invalid_source_url"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/items/${I}/pdf/complete`, { file_id: "" }, "missing_file_id"],
  [API_KEY_ROUTES, "GET", `/vaults/${V}/changes`, undefined, "invalid_query"],
  [API_KEY_ROUTES, "GET", `/vaults/${V}/export?format=csv`, undefined, "unsupported_format"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/sections`, { name: "  " }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/sections`, { name: "s", position: "1" }, "invalid_body"],
  [API_KEY_ROUTES, "PATCH", `/vaults/${V}/sections/${I}`, { name: "" }, "invalid_body"],
  [API_KEY_ROUTES, "PATCH", `/vaults/${V}/sections/${I}`, { position: 1.5 }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/tags`, { name: "" }, "invalid_body"],
  [API_KEY_ROUTES, "PATCH", `/vaults/${V}/tags/${I}`, { name: 5 }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/tags/attach`, { tag_ids: [I] }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/tags/detach`, { item_id: I, tag_ids: [] }, "invalid_body"],
  [API_KEY_ROUTES, "PATCH", `/vaults/${V}/relations/${I}`, { created_at: "x" }, "invalid_body"],
  [API_KEY_ROUTES, "POST", "/vaults", { name: "  " }, "invalid_body"],
  [API_KEY_ROUTES, "PATCH", `/vaults/${V}`, { name: "" }, "invalid_body"],
  [API_KEY_ROUTES, "PATCH", `/vaults/${V}`, { bibbi_allowed: "yes" }, "invalid_body"],
  [API_KEY_ROUTES, "PATCH", `/vaults/${V}/visibility`, { visibility: "hidden" }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/shares`, { role: "viewer" }, "invalid_body"],
  [API_KEY_ROUTES, "POST", `/vaults/${V}/shares`, { email: "a@b.co", role: "owner" }, "invalid_body"],
  [API_KEY_ROUTES, "PATCH", `/vaults/${V}/shares/${I}`, { role: "owner" }, "invalid_body"],
  [SESSION_ROUTES, "POST", "/keys", { label: "  " }, "invalid_label"],
  [SESSION_ROUTES, "POST", "/keys", { label: "x", description: 5 }, "invalid_description"],
  [SESSION_ROUTES, "POST", "/keys", { label: "x", vault_ids: "v" }, "invalid_vault_ids"],
  [SESSION_ROUTES, "POST", "/keys", { label: "x", vault_ids: [""] }, "invalid_vault_ids"],
  [SESSION_ROUTES, "PATCH", `/keys/${I}`, { label: " " }, "invalid_label"],
  [SESSION_ROUTES, "PATCH", `/keys/${I}`, { description: 5 }, "invalid_description"],
  [SESSION_ROUTES, "GET", "/audit?key_id=nope", undefined, "invalid_query"],
  [SESSION_ROUTES, "POST", `/google-drive/vaults/${V}/items/${I}/pdf`, {}, "invalid_source_url"],
  [SESSION_ROUTES, "POST", `/publications/${I}/pdf/complete`, {}, "missing_file_id"],
  [SESSION_ROUTES, "POST", "/bibbi/conversations", { vault_id: 5 }, "invalid_body"],
  [SESSION_ROUTES, "GET", `/bibbi/conversations/${I}/export?format=pdf`, undefined, "invalid_query"],
  [SESSION_ROUTES, "POST", `/bibbi/conversations/${I}/proposals/approve`, { proposal_ids: [] }, "invalid_body"],
  [SESSION_ROUTES, "GET", "/bibbi/models?provider=claude", undefined, "invalid_query"],
];

describe("shape checks the handlers no longer repeat", () => {
  for (const [routes, method, full, body, code] of SCHEMA_ONLY) {
    const [path, qs] = full.split("?");
    it(`${method} ${path.replace(V, ":vaultId").replace(I, ":id")}${qs ? "?" + qs : ""} ${JSON.stringify(body) ?? ""} → 400 ${code}`, async () => {
      expect(await answerOn(routes, method, path, body, Object.fromEntries(new URLSearchParams(qs ?? "")))).toEqual({ status: 400, code });
    });
  }
});
