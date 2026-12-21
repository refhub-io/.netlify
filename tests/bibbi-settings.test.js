import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "./bibbi-fake-db.js";

const { encryptProviderKey } = await import("../src/providerKeys.js");
const { REASONING_EFFORTS } = await import("../src/bibbi/llmProviders.js");
const routes = await import("../src/routes/bibbi-settings.js");
const { handler } = await import("../src/handler.js");
const { makeContext, parseBody } = await import("./helpers.js");

const CTX = makeContext();
const principal = { authType: "management_user", userId: "user-1", email: null };
const put = (body) => ({ httpMethod: "PUT", headers: {}, body: JSON.stringify(body), isBase64Encoded: false, queryStringParameters: null });
const get = (query = null) => ({ httpMethod: "GET", headers: {}, body: null, isBase64Encoded: false, queryStringParameters: query });

const keyRow = (provider, key = "sk-good-key-1234", status = "ok") => ({ user_id: "user-1", provider, encrypted_key: encryptProviderKey(key), key_hint: key.slice(-4), status });
const jsonResponse = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role");
  vi.stubEnv("REFHUB_API_KEY_PEPPER", "pepper");
  vi.stubEnv("PROVIDER_KEY_SECRET", "bibbi-test-secret");
  vi.stubEnv("BIBBI_LLM_BASE_URL_OVERRIDE", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("GET /bibbi/settings", () => {
  it("is null before the user has chosen, and always lists the reasoning efforts per provider", async () => {
    const res = await routes.handleGetBibbiSettings(fakeDb(), principal, CTX);
    expect(res.statusCode).toBe(200);
    const body = parseBody(res);
    expect(body.data).toBeNull();
    expect(body.meta.reasoning_efforts).toEqual(REASONING_EFFORTS);
    expect(REASONING_EFFORTS).toEqual({
      custom: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
      openai: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
      gemini: ["none", "low", "medium", "high"],
      deepseek: ["none", "low", "high", "max"],
      mistral: ["none", "low", "medium", "high"],
    });
  });

  it("returns the saved provider, model and effort", async () => {
    const db = fakeDb({ bibbi_settings: [{ user_id: "user-1", provider: "deepseek", model: "deepseek-chat", reasoning_effort: null }] });
    expect(parseBody(await routes.handleGetBibbiSettings(db, principal, CTX)).data).toEqual({ provider: "deepseek", model: "deepseek-chat", reasoning_effort: null });
  });
});

describe("PUT /bibbi/settings", () => {
  it("saves provider and model without asking the provider when the effort is the model's default", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const db = fakeDb({ user_provider_keys: [keyRow("openai")] });
    const res = await routes.handlePutBibbiSettings(db, principal, CTX, put({ provider: "openai", model: "gpt-x", reasoning_effort: null }));
    expect(res.statusCode).toBe(200);
    expect(parseBody(res).data).toEqual({ provider: "openai", model: "gpt-x", reasoning_effort: null });
    expect(db.tables.bibbi_settings).toEqual([expect.objectContaining({ user_id: "user-1", provider: "openai", model: "gpt-x", reasoning_effort: null })]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a provider that isn't an LLM preset, a bad model id, or an effort that provider doesn't offer", async () => {
    const db = fakeDb({ user_provider_keys: [keyRow("deepseek"), keyRow("openai")] });
    for (const body of [
      { provider: "anthropic", model: "x" },
      { provider: "semantic_scholar", model: "x" },
      { provider: "openai", model: "" },
      { provider: "openai", model: "has spaces" },
      { provider: "openai", model: "x".repeat(101) },
      { provider: "deepseek", model: "deepseek-chat", reasoning_effort: "medium" },
      { provider: "openai", model: "gpt-x", reasoning_effort: "extreme" },
    ]) {
      const res = await routes.handlePutBibbiSettings(db, principal, CTX, put(body));
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(parseBody(res).error.code).toBe("invalid_body");
    }
    expect(db.tables.bibbi_settings ?? []).toEqual([]);
  });

  it("needs a saved key for the provider", async () => {
    const res = await routes.handlePutBibbiSettings(fakeDb(), principal, CTX, put({ provider: "mistral", model: "mistral-large-latest" }));
    expect(res.statusCode).toBe(409);
    expect(parseBody(res).error.code).toBe("llm_key_missing");
  });

  it("checks a chosen effort with one small request, and saves it when the model takes it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { choices: [{ message: { content: "ok" } }] }));
    vi.stubGlobal("fetch", fetchMock);
    const db = fakeDb({ user_provider_keys: [keyRow("openai")] });
    const res = await routes.handlePutBibbiSettings(db, principal, CTX, put({ provider: "openai", model: "gpt-x", reasoning_effort: "high" }));
    expect(res.statusCode).toBe(200);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(init.headers.Authorization).toBe("Bearer sk-good-key-1234");
    const sent = JSON.parse(init.body);
    expect(sent).toMatchObject({ model: "gpt-x", reasoning_effort: "high", messages: [{ role: "user", content: "reply with ok" }] });
    expect(sent).not.toHaveProperty("max_tokens");
    expect(sent).not.toHaveProperty("stream", true);
    expect(db.tables.bibbi_settings[0]).toMatchObject({ reasoning_effort: "high" });
  });

  it("says so, and saves nothing, when the model refuses the effort", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(400, { error: { message: "Unsupported value: 'reasoning_effort' does not support 'xhigh' with this model." } })));
    const db = fakeDb({ user_provider_keys: [keyRow("openai")] });
    const res = await routes.handlePutBibbiSettings(db, principal, CTX, put({ provider: "openai", model: "gpt-x", reasoning_effort: "xhigh" }));
    expect(res.statusCode).toBe(422);
    expect(parseBody(res).error.code).toBe("reasoning_effort_unsupported");
    expect(db.tables.bibbi_settings ?? []).toEqual([]);
  });

  it("tells a missing model and a rejected key apart from an unsupported effort", async () => {
    const db = fakeDb({ user_provider_keys: [keyRow("openai")] });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(404, { error: { message: "The model `gpt-nope` does not exist" } })));
    expect(parseBody(await routes.handlePutBibbiSettings(db, principal, CTX, put({ provider: "openai", model: "gpt-nope", reasoning_effort: "low" }))).error.code).toBe("model_unavailable");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(401, { error: { message: "Incorrect API key provided" } })));
    const rejected = await routes.handlePutBibbiSettings(db, principal, CTX, put({ provider: "openai", model: "gpt-x", reasoning_effort: "low" }));
    expect(rejected.statusCode).toBe(422);
    expect(parseBody(rejected).error.code).toBe("llm_key_rejected");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    expect((await routes.handlePutBibbiSettings(db, principal, CTX, put({ provider: "openai", model: "gpt-x", reasoning_effort: "low" }))).statusCode).toBe(502);
  });
});

describe("GET /bibbi/models", () => {
  it("lists the provider's chat models with the user's key, sorted, without embedding/audio/image models", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { data: [
      { id: "text-embedding-3-small" }, { id: "whisper-1" }, { id: "gpt-x" }, { id: "dall-e-3" }, { id: "gpt-a" }, { id: "omni-moderation-latest" }, { id: "tts-1" },
    ] }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await routes.handleListBibbiModels(fakeDb({ user_provider_keys: [keyRow("openai")] }), principal, CTX, get({ provider: "openai" }));
    expect(res.statusCode).toBe(200);
    expect(parseBody(res).data.models).toEqual(["gpt-a", "gpt-x"]);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.openai.com/v1/models");
  });

  it("needs a known provider and a saved key, and marks a key the provider rejects", async () => {
    expect((await routes.handleListBibbiModels(fakeDb(), principal, CTX, get({ provider: "anthropic" }))).statusCode).toBe(400);
    expect(parseBody(await routes.handleListBibbiModels(fakeDb(), principal, CTX, get({ provider: "gemini" }))).error.code).toBe("llm_key_missing");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(401, {})));
    const db = fakeDb({ user_provider_keys: [keyRow("gemini")] });
    const res = await routes.handleListBibbiModels(db, principal, CTX, get({ provider: "gemini" }));
    expect(res.statusCode).toBe(422);
    expect(parseBody(res).error.code).toBe("llm_key_rejected");
    expect(db.tables.user_provider_keys[0]).toMatchObject({ status: "failing", last_error: "rejected" });
  });
});

describe("bibbi routes are session only", () => {
  it("refuses an API key", async () => {
    const res = await handler({ httpMethod: "GET", path: "/api/v1/bibbi/settings", headers: { authorization: "Bearer rhk_live_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }, queryStringParameters: null, body: null, isBase64Encoded: false });
    expect(res.statusCode).toBe(401);
    expect(parseBody(res).error.code).toBe("refhub_api_key_not_supported");
  });
});

describe("CORS for the settings PUT", () => {
  it("allows PUT from an allowed origin, so the browser's preflight passes", async () => {
    const { createCorsHeaders } = await import("../src/http.js");
    const headers = createCorsHeaders({ headers: { origin: "https://refhub.io" } }, ["https://refhub.io"]);
    expect(headers["access-control-allow-methods"].split(",")).toContain("PUT");
  });
});

describe("CORS for bibbi's export download", () => {
  it("lets the browser read the download's file name", async () => {
    const { createCorsHeaders } = await import("../src/http.js");
    const headers = createCorsHeaders({ headers: { origin: "https://refhub.io" } }, ["https://refhub.io"]);
    expect(headers["access-control-expose-headers"]?.toLowerCase()).toContain("content-disposition");
  });
});
