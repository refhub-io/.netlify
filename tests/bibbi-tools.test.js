// Ids are uuids, as real ones are: the routes these tests reach check them (#101). item-1 = 000000c1…, v-own = 000000c3…, v-open = 000000c4…, v-shared = 000000c5…, v-gone = 000000c6….
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "./bibbi-fake-db.js";
import { expectRouteOutput } from "./helpers/output.js";

const { TOOLS, toolDefinitions } = await import("../src/bibbi/tools.js");
const { runTool } = await import("../src/bibbi/runTool.js");
const { handleRunToolCall } = await import("../src/routes/bibbi-tool-calls.js");
const { API_KEY_ROUTES } = await import("../src/router.js");
const { makeContext, parseBody } = await import("./helpers.js");

const CTX = makeContext();
const principal = { authType: "management_user", userId: "user-1", email: null };
const ok = (data, meta = {}) => ({ statusCode: 200, headers: {}, body: JSON.stringify({ data, meta }) });

/** Route stand-ins keyed by "METHOD path", recording what they were asked. */
function fakeRoutes(handlers) {
  const seen = [];
  const routes = Object.entries(handlers).map(([key, run]) => {
    const [method, path] = key.split(" ");
    const real = API_KEY_ROUTES.find((r) => r.method === method && r.path === path);
    return { ...real, run: async (args) => { seen.push({ key, params: args.params, query: args.event.queryStringParameters, body: args.event.body, supabase: args.supabase }); return run(args); } };
  });
  return { routes, seen };
}

const world = () => fakeDb({
  vaults: [
    { id: "000000c3-0000-4000-8000-0000000000c3", user_id: "user-1", name: "maps vs charts", bibbi_allowed: false },
    { id: "000000c5-0000-4000-8000-0000000000c5", user_id: "user-2", name: "shared with me", bibbi_allowed: false },
    { id: "000000c4-0000-4000-8000-0000000000c4", user_id: "user-2", name: "lab reading list", bibbi_allowed: true },
  ],
  vault_shares: [
    { vault_id: "000000c5-0000-4000-8000-0000000000c5", shared_with_user_id: "user-1", role: "editor" },
    { vault_id: "000000c4-0000-4000-8000-0000000000c4", shared_with_user_id: "user-1", role: "viewer" },
  ],
  bibbi_conversations: [{ id: "c1", user_id: "user-1", title: "t", vault_id: "000000c3-0000-4000-8000-0000000000c3", created_at: new Date().toISOString(), last_message_at: new Date().toISOString() }],
  bibbi_messages: [],
});
const call = (name, args) => ({ id: "call_1", name, arguments: typeof args === "string" ? args : JSON.stringify(args) });

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role");
  vi.stubEnv("REFHUB_API_KEY_PEPPER", "pepper");
});
afterEach(() => vi.unstubAllEnvs());

describe("the PDF tools (bibbi reads PDFs)", () => {
  const tool = (/** @type {string} */ name) => TOOLS.find((t) => t.name === name);

  it("pdf_outline asks for the paper's outline", () => {
    expect(tool("pdf_outline")?.route).toEqual({ method: "GET", path: "/vaults/:vaultId/items/:itemId/pdf/outline" });
    expect(tool("pdf_outline")?.toRequest({ vault_id: "v", item_id: "i" }, {})).toEqual({ params: { vaultId: "v", itemId: "i" } });
  });

  it("read_pdf asks for a section or a page range, and a part", () => {
    const read = tool("read_pdf");
    expect(read?.route).toEqual({ method: "GET", path: "/vaults/:vaultId/items/:itemId/pdf/text" });
    expect(read?.toRequest({ vault_id: "v", item_id: "i", section_id: "s3", part: 2 }, {})).toEqual({ params: { vaultId: "v", itemId: "i" }, query: { section: "s3", part: "2" } });
    expect(read?.toRequest({ vault_id: "v", item_id: "i", from_page: 4, to_page: 6 }, {})).toEqual({ params: { vaultId: "v", itemId: "i" }, query: { pages: "4-6" } });
  });

  it("paper_references lists the paper's references, trimmed", () => {
    const refs = tool("paper_references");
    expect(refs?.route).toEqual({ method: "GET", path: "/vaults/:vaultId/items/:itemId/references" });
    const shaped = refs?.shape({ source: "pdf", total: 1, truncated: false, references: [{ text: "x".repeat(600), year: 2020, doi: null, in_vaults: [] }] }, {});
    expect(shaped.references[0].text.length).toBeLessThanOrEqual(301);
  });

  it("search_papers and get_paper give each paper its bibkey: the stored key, else the export's", () => {
    const search = tool("search_papers");
    const shaped = search?.shape([
      { id: "a", title: "Kept", authors: ["Ann Smith"], year: 2020, bibtex_key: "smith2020x" },
      { id: "b", title: "FlashAttention: Fast and Memory-Efficient", authors: ["Tri Dao"], year: 2022, bibtex_key: null },
    ], {});
    expect(shaped.papers.map((p) => p.bibkey)).toEqual(["smith2020x", "dao2022flashattention"]);
    expect(tool("get_paper")?.shape({ id: "b", title: "FlashAttention: Fast", authors: ["Tri Dao"], year: 2022 }, {}).bibkey).toBe("dao2022flashattention");
    expect(tool("find_papers")?.shape([{ title: "Outside", authors: [] }], {}).papers[0].bibkey).toBeUndefined();
  });

  it("get_paper points at pdf_outline for the full text", () => {
    expect(tool("get_paper")?.description).toMatch(/pdf_outline/);
  });
});

describe("tool definitions", () => {
  it("offers the ten read tools and the propose tools, as OpenAI-style function definitions", () => {
    expect(TOOLS.map((t) => t.name)).toEqual([
      "list_vaults", "search_papers", "get_paper", "list_tags", "list_relations", "list_sections", "find_papers",
      "pdf_outline", "read_pdf", "paper_references",
      "propose_tags", "propose_relation", "propose_inbox_capture", "propose_note", "propose_paper_state", "propose_sections", "propose_visibility",
    ]);
    for (const def of toolDefinitions()) {
      expect(def.type).toBe("function");
      expect(def.function.parameters.type).toBe("object");
      expect(def.function.description.length).toBeGreaterThan(20);
    }
  });
});

describe("runTool", () => {
  const userDb = { marker: "user-scoped" };

  it("runs a read route as the user and keeps only what the model needs", async () => {
    const { routes, seen } = fakeRoutes({
      "GET /vaults/:vaultId/search": () => ok([
        { id: "000000c1-0000-4000-8000-0000000000c1", vault_id: "000000c3-0000-4000-8000-0000000000c3", title: "Maps beat charts?", authors: ["A", "B", "C", "D", "E", "F"], year: 2020, journal: "VIS", doi: "10.1/x", abstract: "y".repeat(900), notes: "private notes", pdf_url: null },
      ], { total: 1, page: 1 }),
    });
    const result = await runTool({ admin: world(), principal, call: call("search_papers", { vault_id: "000000c3-0000-4000-8000-0000000000c3", q: "maps" }), deps: { routes, userSupabase: () => userDb } });
    expect(result.ok).toBe(true);
    expect(seen[0].params).toEqual({ vaultId: "000000c3-0000-4000-8000-0000000000c3" });
    expect(seen[0].query).toMatchObject({ q: "maps", limit: "20" });
    expect(seen[0].supabase).toBe(userDb);
    const [paper] = result.result.papers;
    expect(paper).toMatchObject({ id: "000000c1-0000-4000-8000-0000000000c1", title: "Maps beat charts?", year: 2020, venue: "VIS", doi: "10.1/x" });
    expect(paper.authors).toEqual(["A", "B", "C", "D", "E"]);
    expect(paper.abstract.length).toBeLessThanOrEqual(401);
    expect(paper).not.toHaveProperty("notes");
    expect(result.result).toMatchObject({ total: 1, page: 1 });
    expect(result.summary).toBe('searching_papers: "maps" in maps vs charts');
  });

  it("lists the user's own vaults and shared ones whose owner allows bibbi, marking which are shared", async () => {
    const { routes } = fakeRoutes({
      "GET /vaults": () => ok([
        { id: "000000c3-0000-4000-8000-0000000000c3", name: "maps vs charts", description: "d", permission: "owner", item_count: 3, bibbi_allowed: false },
        { id: "000000c5-0000-4000-8000-0000000000c5", name: "shared with me", description: null, permission: "editor", item_count: 9, bibbi_allowed: false },
        { id: "000000c4-0000-4000-8000-0000000000c4", name: "lab reading list", description: null, permission: "viewer", item_count: 4, bibbi_allowed: true },
        { id: "000000c6-0000-4000-8000-0000000000c6", name: "archived", description: null, permission: "viewer", item_count: 1, bibbi_allowed: true, archived_at: "2026-12-01T00:00:00Z" },
      ]),
    });
    const result = await runTool({ admin: world(), principal, call: call("list_vaults", {}), deps: { routes, userSupabase: () => userDb } });
    expect(result.result.vaults).toEqual([
      { id: "000000c3-0000-4000-8000-0000000000c3", name: "maps vs charts", description: "d", item_count: 3, shared: false, visibility: null },
      { id: "000000c4-0000-4000-8000-0000000000c4", name: "lab reading list", description: null, item_count: 4, shared: true, visibility: null },
    ]);
  });

  it("runs search_papers on a shared vault whose owner allows bibbi", async () => {
    const { routes, seen } = fakeRoutes({ "GET /vaults/:vaultId/search": () => ok([], { total: 0, page: 1 }) });
    const result = await runTool({ admin: world(), principal, call: call("search_papers", { vault_id: "000000c4-0000-4000-8000-0000000000c4", q: "maps" }), deps: { routes, userSupabase: () => userDb } });
    expect(result.ok).toBe(true);
    expect(seen[0].params).toEqual({ vaultId: "000000c4-0000-4000-8000-0000000000c4" });
    expect(result.summary).toBe('searching_papers: "maps" in lab reading list');
  });

  it("refuses a shared vault once the owner turns bibbi off", async () => {
    const admin = world();
    admin.tables.vaults.find((v) => v.id === "000000c4-0000-4000-8000-0000000000c4").bibbi_allowed = false;
    const { routes, seen } = fakeRoutes({ "GET /vaults/:vaultId/search": () => ok([]) });
    const result = await runTool({ admin, principal, call: call("search_papers", { vault_id: "000000c4-0000-4000-8000-0000000000c4", q: "maps" }), deps: { routes, userSupabase: () => userDb } });
    expect(result.ok).toBe(false);
    expect(result.result).toEqual({ error: "vault_not_available", message: "bibbi can't read this vault: it isn't yours, or its owner hasn't allowed bibbi" });
    expect(seen).toEqual([]);
  });

  it("refuses a shared vault that doesn't allow bibbi, without running the route", async () => {
    const { routes, seen } = fakeRoutes({ "GET /vaults/:vaultId/tags": () => ok([]) });
    const result = await runTool({ admin: world(), principal, call: call("list_tags", { vault_id: "000000c5-0000-4000-8000-0000000000c5" }), deps: { routes, userSupabase: () => userDb } });
    expect(result.ok).toBe(false);
    expect(result.result).toEqual({ error: "vault_not_available", message: "bibbi can't read this vault: it isn't yours, or its owner hasn't allowed bibbi" });
    expect(seen).toEqual([]);
  });

  it("answers bad arguments with an error the model can read", async () => {
    const { routes } = fakeRoutes({});
    const deps = { routes, userSupabase: () => userDb };
    const notJson = await runTool({ admin: world(), principal, call: call("search_papers", "{not json"), deps });
    expect(notJson.result.error).toBe("invalid_arguments");
    const missing = await runTool({ admin: world(), principal, call: call("get_paper", { vault_id: "000000c3-0000-4000-8000-0000000000c3" }), deps });
    expect(missing.result).toMatchObject({ error: "invalid_arguments" });
    expect(JSON.stringify(missing.result.details)).toContain("item_id");
    const unknown = await runTool({ admin: world(), principal, call: call("delete_everything", {}), deps });
    expect(unknown.result.error).toBe("unknown_tool");
  });

  it("passes an API error through as a short result instead of throwing", async () => {
    const { routes } = fakeRoutes({ "GET /vaults/:vaultId/items/:itemId": () => ({ statusCode: 404, headers: {}, body: JSON.stringify({ error: { code: "item_not_found", message: "Item not found" } }) }) });
    const result = await runTool({ admin: world(), principal, call: call("get_paper", { vault_id: "000000c3-0000-4000-8000-0000000000c3", item_id: "99999999-9999-4999-8999-999999999999" }), deps: { routes, userSupabase: () => userDb } });
    expect(result).toMatchObject({ ok: false, result: { error: "item_not_found" } });
  });

  it("runs outside paper search with the service role, and says the results aren't in the library", async () => {
    const admin = world();
    const { routes, seen } = fakeRoutes({
      "POST /semantic-scholar/search": () => ok({ papers: [{ title: "Outside", authors: [{ name: "X" }], year: 2021, venue: "CHI", external_ids: { DOI: "10.2/y" }, abstract: "a" }] }),
    });
    const result = await runTool({ admin, principal, call: call("find_papers", { query: "maps", limit: 50 }), deps: { routes, userSupabase: () => userDb } });
    expect(seen[0].supabase).toBe(admin);
    expect(JSON.parse(seen[0].body)).toEqual({ query: "maps", limit: 10 });
    expect(result.result.note).toMatch(/not in the user's library/);
    expect(result.result.papers[0]).toMatchObject({ title: "Outside", authors: ["X"], doi: "10.2/y" });
  });

  it("refuses to read vaults when the server can't query as the user", async () => {
    const { routes } = fakeRoutes({ "GET /vaults": () => ok([]) });
    const result = await runTool({ admin: world(), principal, call: call("list_vaults", {}), deps: { routes, userSupabase: () => null } });
    expect(result.result.error).toBe("not_configured");
  });
});

describe("POST /bibbi/conversations/:id/tool-calls/:callId", () => {
  const withAssistantCall = (db, calls = [{ id: "call_1", name: "list_vaults", arguments: "{}" }]) => {
    db.tables.bibbi_messages.push(
      { id: "m1", conversation_id: "c1", seq: 1, role: "user", content: "hi" },
      { id: "m2", conversation_id: "c1", seq: 2, role: "assistant", content: "", tool_calls: calls },
    );
    return db;
  };
  const deps = (routes) => ({ routes, userSupabase: () => ({}) });

  it("runs a call from the last assistant message once, stores its result, and refuses a replay", async () => {
    const db = withAssistantCall(world());
    const { routes } = fakeRoutes({ "GET /vaults": () => ok([{ id: "000000c3-0000-4000-8000-0000000000c3", name: "maps vs charts", permission: "owner", item_count: 1 }]) });
    const res = await handleRunToolCall(db, principal, CTX, "c1", "call_1", deps(routes));
    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleRunToolCall", res);
    expect(parseBody(res).data).toMatchObject({ tool_call_id: "call_1", name: "list_vaults", ok: true });
    const stored = db.tables.bibbi_messages.find((m) => m.role === "tool");
    expect(stored).toMatchObject({ tool_call_id: "call_1", tool_name: "list_vaults", seq: 3 });
    expect(JSON.parse(stored.content).vaults).toHaveLength(1);
    const again = await handleRunToolCall(db, principal, CTX, "c1", "call_1", deps(routes));
    expect(again.statusCode).toBe(409);
    expect(parseBody(again).error.code).toBe("tool_call_done");
  });

  it("refuses a call id the model didn't make, and another user's conversation", async () => {
    const db = withAssistantCall(world());
    const { routes } = fakeRoutes({});
    const unknown = await handleRunToolCall(db, principal, CTX, "c1", "call_invented", deps(routes));
    expect(unknown.statusCode).toBe(404);
    expect(parseBody(unknown).error.code).toBe("tool_call_not_found");
    const other = await handleRunToolCall(db, { ...principal, userId: "user-2" }, CTX, "c1", "call_1", deps(routes));
    expect(parseBody(other).error.code).toBe("conversation_not_found");
  });

  it("answers 409 when a second request for the same call loses the race to store its result", async () => {
    const db = withAssistantCall(world());
    const realFrom = db.from;
    db.from = (table) => {
      const builder = realFrom(table);
      if (table !== "bibbi_messages") return builder;
      builder.insert = () => ({ select: () => ({ single: async () => ({ data: null, error: { code: "23505", message: "duplicate key value violates unique constraint \"bibbi_messages_one_result_per_call_idx\"" } }) }) });
      return builder;
    };
    const { routes } = fakeRoutes({ "GET /vaults": () => ok([]) });
    const res = await handleRunToolCall(db, principal, CTX, "c1", "call_1", deps(routes));
    expect(res.statusCode).toBe(409);
    expect(parseBody(res).error.code).toBe("tool_call_done");
  });

  it("stores a huge result cut to 12 000 characters", async () => {
    const db = withAssistantCall(world(), [{ id: "call_1", name: "get_paper", arguments: JSON.stringify({ vault_id: "000000c3-0000-4000-8000-0000000000c3", item_id: "000000c1-0000-4000-8000-0000000000c1" }) }]);
    const { routes } = fakeRoutes({ "GET /vaults/:vaultId/items/:itemId": () => ok({ id: "000000c1-0000-4000-8000-0000000000c1", title: "T", abstract: "a".repeat(30000), notes: "n" }) });
    await handleRunToolCall(db, principal, CTX, "c1", "call_1", deps(routes));
    expect(db.tables.bibbi_messages.find((m) => m.role === "tool").content.length).toBeLessThanOrEqual(12020);
  });
});

describe("a malformed id from the model", () => {
  it("comes back as the route's own code, so the model can tell it used the wrong id", async () => {
    const { routes } = fakeRoutes({ "GET /vaults/:vaultId/items/:itemId": () => { throw new Error("the route ran"); } });
    const result = await runTool({ admin: world(), principal, call: call("get_paper", { vault_id: "000000c3-0000-4000-8000-0000000000c3", item_id: "Attention maps" }), deps: { routes, userSupabase: () => ({}) } });
    expect(result).toMatchObject({ ok: false, result: { error: "invalid_item_id" } });
  });
});
