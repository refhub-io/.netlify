// The user's one custom OpenAI-compatible endpoint (refhub-io/refhub.io#447): https only, public
// addresses only, never a redirect, key optional.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "./bibbi-fake-db.js";

// The real transport dials with a checked DNS lookup (tests/bibbi-endpoint-fetch.test.js); here it
// goes through the stubbed global fetch so the tests can answer for the endpoint.
vi.mock("../src/bibbi/endpointFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  endpointFetch: (url, init) => fetch(url, { ...init, redirect: "manual" }),
}));

const { normalizeEndpointUrl, llmRequest, REASONING_EFFORTS } = await import("../src/bibbi/llmProviders.js");
const { streamChat } = await import("../src/bibbi/openaiChat.js");
const { listChatModels, parseSettings } = await import("../src/bibbi/settings.js");
const keys = await import("../src/providerKeys.js");
const routes = await import("../src/routes/provider-keys.js");
const { makeContext, parseBody } = await import("./helpers.js");

const CTX = makeContext();
const principal = { authType: "management_user", userId: "user-1", email: null };
const PUBLIC = "https://93.184.215.14/v1"; // a public IP literal: no DNS lookup in tests
const post = (body) => ({ httpMethod: "POST", headers: {}, body: JSON.stringify(body), isBase64Encoded: false });

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role");
  vi.stubEnv("REFHUB_API_KEY_PEPPER", "pepper");
  vi.stubEnv("PROVIDER_KEY_SECRET", "bibbi-test-secret");
  vi.stubEnv("BIBBI_LLM_BASE_URL_OVERRIDE", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("normalizeEndpointUrl", () => {
  it("keeps an https base URL, without a trailing slash", () => {
    expect(normalizeEndpointUrl("  https://openrouter.ai/api/v1/ ")).toBe("https://openrouter.ai/api/v1");
    expect(normalizeEndpointUrl("https://llm.example.org:8443/v1")).toBe("https://llm.example.org:8443/v1");
  });

  it.each([
    "http://openrouter.ai/api/v1",
    "ftp://x.example/v1",
    "https://user:pass@llm.example.org/v1",
    "https://llm.example.org/v1?key=abc",
    "https://llm.example.org/v1#x",
    "https://localhost:11434/v1",
    "https://ollama.localhost/v1",
    "https://127.0.0.1/v1",
    "https://10.0.0.5/v1",
    "https://192.168.1.10/v1",
    "https://169.254.169.254/latest",
    "https://[::1]/v1",
    "not a url",
    `https://llm.example.org/${"x".repeat(300)}`,
    "",
    null,
  ])("refuses %s", (value) => {
    expect(normalizeEndpointUrl(value)).toBeNull();
  });
});

describe("requests to the custom endpoint", () => {
  it("go to the stored URL, with the key only when there is one", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await llmRequest({ provider: "custom", baseUrl: PUBLIC, path: "/models", key: "" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${PUBLIC}/models`);
    expect(init.redirect).toBe("manual");
    expect(init.headers).not.toHaveProperty("Authorization");
    await llmRequest({ provider: "custom", baseUrl: PUBLIC, path: "/models", key: "sk-x" });
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe("Bearer sk-x");
  });

  it("never follow a redirect, which could carry the key elsewhere", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { location: "https://elsewhere.example/steal" } })));
    await expect(llmRequest({ provider: "custom", baseUrl: PUBLIC, path: "/models", key: "sk-x" })).rejects.toMatchObject({ code: "endpoint_redirected" });
  });

  it("refuse a host that resolves to a private address", async () => {
    vi.stubGlobal("fetch", vi.fn());
    await expect(llmRequest({ provider: "custom", baseUrl: "https://10.1.2.3/v1", path: "/models", key: "" })).rejects.toMatchObject({ code: "endpoint_not_allowed" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stream a chat from the custom endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("data: {\"choices\":[{\"delta\":{\"content\":\"hi\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const events = [];
    for await (const e of streamChat({ provider: "custom", baseUrl: PUBLIC, key: "", model: "m", messages: [], tools: [] })) events.push(e);
    expect(fetchMock.mock.calls[0][0]).toBe(`${PUBLIC}/chat/completions`);
    expect(events.filter((e) => e.type === "text").map((e) => e.delta).join("")).toBe("hi");
  });

  it("keep at most 500 model ids, none longer than 200 characters", async () => {
    const data = [...Array.from({ length: 600 }, (_, i) => ({ id: `m-${String(i).padStart(3, "0")}` })), { id: "x".repeat(201) }];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ data }), { status: 200 })));
    const result = await listChatModels("custom", "", PUBLIC);
    expect(result.models).toHaveLength(500);
    expect(result.models.every((m) => m.length <= 200)).toBe(true);
  });

  it("list no models when the endpoint has no /models", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not found", { status: 404 })));
    expect(await listChatModels("custom", "", PUBLIC)).toEqual({ ok: true, models: [] });
  });
});

describe("saving the custom endpoint", () => {
  it("checks it, then stores the https URL with an optional key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ id: "m" }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const db = fakeDb();
    const res = await routes.handleSetProviderKey(db, principal, CTX, "custom", post({ base_url: `${PUBLIC}/` }));
    expect(res.statusCode).toBe(200);
    expect(parseBody(res).data).toMatchObject({ provider: "custom", base_url: PUBLIC, hint: null, status: "ok" });
    expect(db.tables.user_provider_keys[0]).toMatchObject({ provider: "custom", base_url: PUBLIC, encrypted_key: null, key_hint: null });

    const withKey = await routes.handleSetProviderKey(db, principal, CTX, "custom", post({ base_url: PUBLIC, api_key: "sk-gateway-9876" }));
    expect(parseBody(withKey).data).toMatchObject({ hint: "9876" });
    expect(keys.decryptProviderKey(db.tables.user_provider_keys[0].encrypted_key)).toBe("sk-gateway-9876");
    expect(await keys.loadLlmKey(db, "user-1", "custom")).toEqual({ key: "sk-gateway-9876", status: "ok", baseUrl: PUBLIC });
  });

  it("refuses an http, private or unreachable endpoint, and one that rejects the key", async () => {
    const db = fakeDb();
    for (const base_url of ["http://openrouter.ai/api/v1", "https://192.168.1.10/v1", undefined]) {
      const res = await routes.handleSetProviderKey(db, principal, CTX, "custom", post({ base_url }));
      expect(res.statusCode, String(base_url)).toBe(400);
      expect(parseBody(res).error.code).toBe("invalid_base_url");
    }
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 401 })));
    expect(parseBody(await routes.handleSetProviderKey(db, principal, CTX, "custom", post({ base_url: PUBLIC, api_key: "sk-bad-0000" }))).error.code).toBe("provider_key_rejected");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 301, headers: { location: "https://x.example" } })));
    const redirected = await routes.handleSetProviderKey(db, principal, CTX, "custom", post({ base_url: PUBLIC }));
    expect(redirected.statusCode).toBe(422);
    expect(parseBody(redirected).error.code).toBe("endpoint_redirected");
    expect(db.tables.user_provider_keys ?? []).toEqual([]);
  });

  it("lists the custom endpoint with its URL, never a key", async () => {
    const db = fakeDb({ user_provider_keys: [{ user_id: "user-1", provider: "custom", base_url: PUBLIC, encrypted_key: keys.encryptProviderKey("sk-secret-1111"), key_hint: "1111", status: "ok", last_error: null, last_used_at: null, updated_at: "t" }] });
    const res = await routes.handleListProviderKeys(db, principal, CTX);
    expect(parseBody(res).data.keys.custom).toMatchObject({ hint: "1111", base_url: PUBLIC });
    expect(res.body).not.toContain("sk-secret");
  });
});

describe("settings with the custom endpoint", () => {
  it("accept provider custom with every reasoning effort", () => {
    expect(REASONING_EFFORTS.custom).toEqual(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
    expect(parseSettings({ provider: "custom", model: "meta-llama/llama-4", reasoning_effort: "max" })).toMatchObject({ ok: true });
  });
});
