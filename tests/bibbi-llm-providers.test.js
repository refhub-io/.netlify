import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { LLM_PROVIDERS, isLlmProvider, llmBaseUrl, verifyLlmKey } = await import("../src/bibbi/llmProviders.js");

const ENV = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SERVICE_ROLE_KEY: "service-role",
  REFHUB_API_KEY_PEPPER: "pepper",
};

describe("bibbi LLM provider presets", () => {
  beforeEach(() => {
    for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);
    vi.stubEnv("BIBBI_LLM_BASE_URL_OVERRIDE", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("lists the four OpenAI-style presets, and nothing else counts as one", () => {
    expect(LLM_PROVIDERS).toEqual(["openai", "mistral", "deepseek", "gemini"]);
    expect(isLlmProvider("openai")).toBe(true);
    expect(isLlmProvider("anthropic")).toBe(false);
    expect(isLlmProvider("semantic_scholar")).toBe(false);
    expect(isLlmProvider(undefined)).toBe(false);
  });

  it("gives each preset its fixed base URL", () => {
    expect(llmBaseUrl("openai")).toBe("https://api.openai.com/v1");
    expect(llmBaseUrl("mistral")).toBe("https://api.mistral.ai/v1");
    expect(llmBaseUrl("deepseek")).toBe("https://api.deepseek.com");
    expect(llmBaseUrl("gemini")).toBe("https://generativelanguage.googleapis.com/v1beta/openai");
  });

  it("points every preset at BIBBI_LLM_BASE_URL_OVERRIDE when it's set, without a trailing slash", () => {
    vi.stubEnv("BIBBI_LLM_BASE_URL_OVERRIDE", "http://127.0.0.1:9999/v1/");
    expect(llmBaseUrl("gemini")).toBe("http://127.0.0.1:9999/v1");
    expect(llmBaseUrl("openai")).toBe("http://127.0.0.1:9999/v1");
  });

  it("checks a key with one GET to the preset's own models endpoint, the key as a bearer token", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await verifyLlmKey("mistral", "sk-test");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.mistral.ai/v1/models");
    expect(init.method).toBe("GET");
    expect(init.headers).toEqual({ Authorization: "Bearer sk-test" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    [200, "ok"],
    [429, "ok"],
    [400, "rejected"],
    [401, "rejected"],
    [403, "rejected"],
    [500, "unverified"],
  ])("a %i from the provider means %s", async (status, verdict) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status })));
    expect(await verifyLlmKey("openai", "sk-test")).toBe(verdict);
  });

  it("an unreachable provider means unverified", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    expect(await verifyLlmKey("deepseek", "sk-test")).toBe("unverified");
  });
});
