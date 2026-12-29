import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/auth.js", async (importOriginal) => ({
  ...(await importOriginal()),
  authenticateApiKey: vi.fn(),
  authenticateManagementUser: vi.fn(),
}));
// No paced slots in these tests: the per-minute limiter path (as before the database has slots).
vi.mock("../src/semantic-scholar.js", async (importOriginal) => ({
  ...(await importOriginal()), takeSemanticScholarSlot: vi.fn(async () => null),
  fetchSemanticScholarSearch: vi.fn(),
}));
vi.mock("../src/openalex.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchOpenAlexSearch: vi.fn(),
}));

const { authenticateApiKey, authenticateManagementUser } = await import("../src/auth.js");
const { fetchSemanticScholarSearch } = await import("../src/semantic-scholar.js");
const { fetchOpenAlexSearch } = await import("../src/openalex.js");
const keys = await import("../src/providerKeys.js");
const routes = await import("../src/routes/provider-keys.js");
const { handler } = await import("../src/handler.js");
const { makeApiKeyPrincipal, makeContext, parseBody } = await import("./helpers.js");

const CTX = makeContext();
const SECRET = "provider-key-test-secret";
const managementPrincipal = { authType: "management_user", userId: "user-test" };

/** A Supabase stand-in for user_provider_keys rows and the rate-limit RPC, recording writes. */
function fakeSupabase(rows = []) {
  const writes = [];
  const rpcCalls = [];
  const table = () => {
    const state = { op: "select", filters: {}, payload: null };
    const builder = {
      select: () => builder,
      eq: (column, value) => { state.filters[column] = value; return builder; },
      update: (payload) => { state.op = "update"; state.payload = payload; return builder; },
      upsert: (payload) => { state.op = "upsert"; state.payload = payload; return builder; },
      delete: () => { state.op = "delete"; return builder; },
      then: (resolve, reject) => {
        if (state.op !== "select") writes.push({ op: state.op, filters: state.filters, payload: state.payload });
        if (state.op === "upsert") rows.splice(0, rows.length, ...rows.filter((r) => r.provider !== state.payload.provider), { ...state.payload, updated_at: "now" });
        const data = state.op === "select" ? rows.filter((r) => !state.filters.provider || r.provider === state.filters.provider) : null;
        return Promise.resolve({ data, error: null }).then(resolve, reject);
      },
    };
    return builder;
  };
  return {
    from: (name) => {
      if (name !== "user_provider_keys") throw new Error(`unexpected table ${name}`);
      return table();
    },
    rpc: (fn) => { rpcCalls.push(fn); return Promise.resolve({ data: [{ allowed: true, retry_after_seconds: 0 }], error: null }); },
    writes,
    rpcCalls,
  };
}

const saved = {};
beforeEach(() => {
  for (const key of ["PROVIDER_KEY_SECRET", "SEMANTIC_SCHOLAR_API_KEY", "OPENALEX_API_KEY"]) saved[key] = process.env[key];
  process.env.PROVIDER_KEY_SECRET = SECRET;
  process.env.SEMANTIC_SCHOLAR_API_KEY = "shared-s2-key";
  delete process.env.OPENALEX_API_KEY;
  vi.mocked(fetchSemanticScholarSearch).mockReset();
  vi.mocked(fetchOpenAlexSearch).mockReset();
  vi.mocked(authenticateApiKey).mockReset();
  vi.mocked(authenticateManagementUser).mockReset();
});
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("provider key encryption and parsing", () => {
  it("round-trips, and fails under another secret", () => {
    const stored = keys.encryptProviderKey("my-s2-key-123456");
    expect(stored).not.toContain("my-s2-key");
    expect(keys.decryptProviderKey(stored)).toBe("my-s2-key-123456");
    process.env.PROVIDER_KEY_SECRET = "another-secret";
    expect(() => keys.decryptProviderKey(stored)).toThrow();
  });

  it("accepts a plausible key, trimmed, and nothing else", () => {
    expect(keys.normalizeProviderKey("  abcdefgh12  ")).toBe("abcdefgh12");
    for (const bad of ["short", "has space inside", "x".repeat(600), null, 42]) expect(keys.normalizeProviderKey(bad)).toBeNull();
    expect(keys.keyHint("abcdefgh12")).toBe("gh12");
  });

  it("knows which failures are the key's", () => {
    expect(keys.isOwnKeyProblem({ code: "semantic_scholar_rate_limited" })).toBe(true);
    expect(keys.isOwnKeyProblem({ code: "semantic_scholar_error", details: { upstream_status: 403 } })).toBe(true);
    expect(keys.isOwnKeyProblem({ code: "openalex_error", details: { upstream_status: 401 } })).toBe(true);
    expect(keys.isOwnKeyProblem({ code: "semantic_scholar_error", details: { upstream_status: 500 } })).toBe(false);
    expect(keys.isOwnKeyProblem({ code: "paper_not_found" })).toBe(false);
  });
});

describe("loadProviderKeys", () => {
  it("is off without PROVIDER_KEY_SECRET", async () => {
    delete process.env.PROVIDER_KEY_SECRET;
    const supabase = fakeSupabase([{ provider: "semantic_scholar", encrypted_key: "x", status: "ok" }]);
    expect(await keys.loadProviderKeys(supabase, "user-test")).toEqual({ semantic_scholar: null, openalex: null });
  });

  it("skips a key it can't decrypt, and says so in the log only", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const supabase = fakeSupabase([
      { provider: "semantic_scholar", encrypted_key: keys.encryptProviderKey("good-key-123"), status: "ok" },
      { provider: "openalex", encrypted_key: "garbage", status: "ok" },
    ]);
    expect(await keys.loadProviderKeys(supabase, "user-test")).toEqual({ semantic_scholar: { key: "good-key-123", status: "ok" }, openalex: null });
    expect(log).toHaveBeenCalled();
  });
});

describe("withOwnKeyOr", () => {
  const args = (own, run, shared, supabase = fakeSupabase()) => ({ supabase, userId: "user-test", provider: "semantic_scholar", own, run, shared });

  it("uses the shared path without an own key", async () => {
    expect(await keys.withOwnKeyOr(args(null, vi.fn(), async () => "shared"))).toBe("shared");
  });

  it("uses the own key, and marks a failing one ok again when it works", async () => {
    const supabase = fakeSupabase();
    const run = vi.fn(async (key) => `own:${key}`);
    expect(await keys.withOwnKeyOr(args({ key: "mine", status: "failing" }, run, async () => "shared", supabase))).toBe("own:mine");
    expect(supabase.writes).toEqual([expect.objectContaining({ op: "update", payload: expect.objectContaining({ status: "ok", last_error: null }) })]);
  });

  it("falls back to the shared path when the key is rejected or busy, and marks it failing", async () => {
    const supabase = fakeSupabase();
    const run = vi.fn(async () => { throw Object.assign(new Error("x"), { code: "semantic_scholar_error", details: { upstream_status: 403 } }); });
    expect(await keys.withOwnKeyOr(args({ key: "mine", status: "ok" }, run, async () => "shared", supabase))).toBe("shared");
    expect(supabase.writes[0].payload).toMatchObject({ status: "failing", last_error: "rejected" });
  });

  it("doesn't fall back for errors that aren't the key's", async () => {
    const run = vi.fn(async () => { throw Object.assign(new Error("gone"), { code: "paper_not_found" }); });
    await expect(keys.withOwnKeyOr(args({ key: "mine", status: "ok" }, run, async () => "shared"))).rejects.toMatchObject({ code: "paper_not_found" });
  });
});

describe("provider key routes", () => {
  const event = (body) => ({ httpMethod: "POST", headers: {}, body: JSON.stringify(body), isBase64Encoded: false });

  it("lists each provider's key without the key itself", async () => {
    const supabase = fakeSupabase([{ provider: "openalex", key_hint: "ab12", status: "failing", last_error: "rejected", last_used_at: null, updated_at: "t" }]);
    const res = await routes.handleListProviderKeys(supabase, managementPrincipal, CTX);
    expect(parseBody(res).data).toEqual({ available: true, keys: { semantic_scholar: null, openalex: { hint: "ab12", status: "failing", last_error: "rejected", last_used_at: null, updated_at: "t" }, openai: null, mistral: null, deepseek: null, gemini: null, custom: null } });
  });

  it("says when the server isn't set up for it", async () => {
    delete process.env.PROVIDER_KEY_SECRET;
    expect(parseBody(await routes.handleListProviderKeys(fakeSupabase(), managementPrincipal, CTX)).data.available).toBe(false);
    expect((await routes.handleSetProviderKey(fakeSupabase(), managementPrincipal, CTX, "openalex", event({ api_key: "abcdefgh12" }))).statusCode).toBe(503);
  });

  it("checks a key with the provider before storing it, encrypted", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const supabase = fakeSupabase();
    const res = await routes.handleSetProviderKey(supabase, managementPrincipal, CTX, "semantic_scholar", event({ api_key: "  s2-secret-key-9876 " }));

    expect(res.statusCode).toBe(200);
    expect(fetchMock.mock.calls[0][1].headers["x-api-key"]).toBe("s2-secret-key-9876");
    expect(parseBody(res).data).toMatchObject({ provider: "semantic_scholar", hint: "9876", status: "ok" });
    expect(res.body).not.toContain("s2-secret-key");
    const stored = supabase.writes.find((w) => w.op === "upsert").payload;
    expect(stored).toMatchObject({ user_id: "user-test", provider: "semantic_scholar", key_hint: "9876", status: "ok" });
    expect(stored.encrypted_key).not.toContain("s2-secret-key");
    expect(keys.decryptProviderKey(stored.encrypted_key)).toBe("s2-secret-key-9876");
  });

  it("refuses a key the provider rejects, and one it couldn't check", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 401 })));
    const rejected = await routes.handleSetProviderKey(fakeSupabase(), managementPrincipal, CTX, "openalex", event({ api_key: "oa-bad-key-0000" }));
    expect(rejected.statusCode).toBe(422);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const unchecked = await routes.handleSetProviderKey(fakeSupabase(), managementPrincipal, CTX, "openalex", event({ api_key: "oa-key-00000" }));
    expect(unchecked.statusCode).toBe(502);
  });

  it("refuses a bad body or an unknown provider, and deletes a key", async () => {
    expect((await routes.handleSetProviderKey(fakeSupabase(), managementPrincipal, CTX, "openalex", event({ api_key: "short" }))).statusCode).toBe(400);
    expect((await routes.handleSetProviderKey(fakeSupabase(), managementPrincipal, CTX, "google", event({ api_key: "abcdefgh12" }))).statusCode).toBe(404);
    const supabase = fakeSupabase();
    expect((await routes.handleDeleteProviderKey(supabase, managementPrincipal, CTX, "openalex")).statusCode).toBe(200);
    expect(supabase.writes[0]).toMatchObject({ op: "delete", filters: { user_id: "user-test", provider: "openalex" } });
  });

  it("is session-only: an API key can't reach it", async () => {
    const res = await handler({ httpMethod: "GET", path: "/api/v1/provider-keys", headers: { authorization: "Bearer rhk_live_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }, queryStringParameters: null, body: null, isBase64Encoded: false });
    expect(res.statusCode).toBe(401);
    expect(parseBody(res).error.code).toBe("refhub_api_key_not_supported");
  });
});

describe("bibbi's LLM keys on the provider key routes (#103)", () => {
  const event = (body) => ({ httpMethod: "POST", headers: {}, body: JSON.stringify(body), isBase64Encoded: false });

  it("lists an LLM key with its hint and status, never the stored key", async () => {
    const supabase = fakeSupabase([{ provider: "openai", key_hint: "1234", status: "ok", last_error: null, last_used_at: null, updated_at: "t", encrypted_key: "ciphertext" }]);
    const res = await routes.handleListProviderKeys(supabase, managementPrincipal, CTX);
    expect(parseBody(res).data.keys.openai).toEqual({ hint: "1234", status: "ok", last_error: null, last_used_at: null, updated_at: "t" });
    expect(res.body).not.toContain("ciphertext");
  });

  it("checks a pasted LLM key with the provider's models endpoint, trimmed, and stores it encrypted", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const supabase = fakeSupabase();
    const res = await routes.handleSetProviderKey(supabase, managementPrincipal, CTX, "openai", event({ api_key: "  sk-test-key-1234\n" }));

    expect(res.statusCode).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.openai.com/v1/models");
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: "Bearer sk-test-key-1234" });
    expect(parseBody(res).data).toMatchObject({ provider: "openai", hint: "1234", status: "ok" });
    expect(res.body).not.toContain("sk-test-key-1234");
    const stored = supabase.writes.find((w) => w.op === "upsert").payload;
    expect(stored).toMatchObject({ provider: "openai", key_hint: "1234" });
    expect(keys.decryptProviderKey(stored.encrypted_key)).toBe("sk-test-key-1234");
  });

  it("stores nothing when the provider rejects the key or can't be reached", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 401 })));
    const rejectedDb = fakeSupabase();
    const rejected = await routes.handleSetProviderKey(rejectedDb, managementPrincipal, CTX, "mistral", event({ api_key: "sk-bad-key-0000" }));
    expect(rejected.statusCode).toBe(422);
    expect(parseBody(rejected).error.code).toBe("provider_key_rejected");
    expect(rejectedDb.writes).toEqual([]);

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 500 })));
    const downDb = fakeSupabase();
    const down = await routes.handleSetProviderKey(downDb, managementPrincipal, CTX, "gemini", event({ api_key: "sk-key-down-0000" }));
    expect(down.statusCode).toBe(502);
    expect(parseBody(down).error.code).toBe("provider_unreachable");
    expect(downDb.writes).toEqual([]);
  });

  it("refuses anthropic for now, naming the six providers it accepts, without asking anyone", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await routes.handleSetProviderKey(fakeSupabase(), managementPrincipal, CTX, "anthropic", event({ api_key: "sk-ant-key-1234" }));
    expect(res.statusCode).toBe(404);
    const { code, message } = parseBody(res).error;
    expect(code).toBe("unknown_provider");
    for (const name of ["semantic_scholar", "openalex", "openai", "mistral", "deepseek", "gemini"]) expect(message).toContain(name);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("deletes an LLM key", async () => {
    const supabase = fakeSupabase();
    expect((await routes.handleDeleteProviderKey(supabase, managementPrincipal, CTX, "deepseek")).statusCode).toBe(200);
    expect(supabase.writes[0]).toMatchObject({ op: "delete", filters: { user_id: "user-test", provider: "deepseek" } });
  });

  it("leaves discovery alone: loadProviderKeys ignores LLM keys", async () => {
    const supabase = fakeSupabase([
      { provider: "openai", encrypted_key: keys.encryptProviderKey("sk-openai-1234"), status: "ok" },
      { provider: "semantic_scholar", encrypted_key: keys.encryptProviderKey("s2-key-5678"), status: "ok" },
    ]);
    expect(await keys.loadProviderKeys(supabase, "user-test")).toEqual({ semantic_scholar: { key: "s2-key-5678", status: "ok" }, openalex: null });
  });
});

describe("discovery with the user's own key", () => {
  const search = (query) => handler({
    httpMethod: "POST",
    path: "/api/v1/semantic-scholar/search",
    headers: { authorization: "Bearer rhk_test_secret" },
    queryStringParameters: null,
    body: JSON.stringify({ query, limit: 2 }),
    isBase64Encoded: false,
  });
  const asUserWith = (rows) => {
    const supabase = fakeSupabase(rows);
    vi.mocked(authenticateApiKey).mockResolvedValue({ supabase, principal: makeApiKeyPrincipal({ scopes: ["vaults:read"] }) });
    return supabase;
  };

  it("uses the user's key for an API-key request, without the shared rate limit", async () => {
    const supabase = asUserWith([{ provider: "semantic_scholar", encrypted_key: keys.encryptProviderKey("users-own-s2"), status: "ok" }]);
    vi.mocked(fetchSemanticScholarSearch).mockResolvedValue([{ paper_id: "p1", title: "Paper" }]);

    const res = await search(`own key ${Math.random()}`);

    expect(res.statusCode).toBe(200);
    expect(fetchSemanticScholarSearch).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "users-own-s2" }));
    expect(supabase.rpcCalls).not.toContain("take_semantic_scholar_rate_limit");
  });

  it("falls back to the shared key, rate-limited, when the user's key is rejected, and marks it failing", async () => {
    const supabase = asUserWith([{ provider: "semantic_scholar", encrypted_key: keys.encryptProviderKey("revoked-s2"), status: "ok" }]);
    vi.mocked(fetchSemanticScholarSearch)
      .mockRejectedValueOnce(Object.assign(new Error("forbidden"), { code: "semantic_scholar_error", status: 502, details: { upstream_status: 403 } }))
      .mockResolvedValueOnce([{ paper_id: "p2", title: "Paper" }]);

    const res = await search(`revoked key ${Math.random()}`);

    expect(res.statusCode).toBe(200);
    expect(vi.mocked(fetchSemanticScholarSearch).mock.calls.map(([args]) => args.apiKey)).toEqual(["revoked-s2", "shared-s2-key"]);
    expect(supabase.rpcCalls).toContain("take_semantic_scholar_rate_limit");
    expect(supabase.writes).toEqual([expect.objectContaining({ op: "update", payload: expect.objectContaining({ status: "failing", last_error: "rejected" }) })]);
  });

  it("uses the shared key, as before, for a user without one", async () => {
    const supabase = asUserWith([]);
    vi.mocked(fetchSemanticScholarSearch).mockResolvedValue([]);
    await search(`no key ${Math.random()}`);
    expect(fetchSemanticScholarSearch).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "shared-s2-key" }));
    expect(supabase.rpcCalls).toContain("take_semantic_scholar_rate_limit");
  });

  it("uses the user's OpenAlex key without the shared budget", async () => {
    const supabase = asUserWith([{ provider: "openalex", encrypted_key: keys.encryptProviderKey("users-own-oa"), status: "ok" }]);
    vi.mocked(fetchOpenAlexSearch).mockResolvedValue([{ paper_id: "W1", title: "Paper" }]);

    const res = await search(`own oa ${Math.random()}`);

    expect(res.statusCode).toBe(200);
    expect(fetchOpenAlexSearch).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "users-own-oa" }));
    expect(supabase.rpcCalls).not.toContain("take_openalex_budget");
    expect(fetchSemanticScholarSearch).not.toHaveBeenCalled();
  });

  it("falls through to Semantic Scholar when the user's OpenAlex key is rejected, and marks it failing", async () => {
    const supabase = asUserWith([{ provider: "openalex", encrypted_key: keys.encryptProviderKey("revoked-oa"), status: "ok" }]);
    vi.mocked(fetchOpenAlexSearch).mockRejectedValue(Object.assign(new Error("unauthorized"), { code: "openalex_error", status: 502, details: { upstream_status: 401 } }));
    vi.mocked(fetchSemanticScholarSearch).mockResolvedValue([{ paper_id: "p3", title: "Paper" }]);

    const res = await search(`revoked oa ${Math.random()}`);

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).data[0].paper_id).toBe("p3");
    expect(fetchSemanticScholarSearch).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "shared-s2-key" }));
    expect(supabase.writes).toEqual([expect.objectContaining({ op: "update", filters: expect.objectContaining({ provider: "openalex" }), payload: expect.objectContaining({ status: "failing" }) })]);
  });
});
