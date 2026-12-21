// BIBBI_LLM_BASE_URL_OVERRIDE is for local tests only: it must never take effect in production,
// even if it's set there by mistake.
import { afterEach, describe, expect, it, vi } from "vitest";

const { getConfig } = await import("../src/config.js");

const env = (supabaseUrl, override) => {
  vi.stubEnv("SUPABASE_URL", supabaseUrl);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role");
  vi.stubEnv("REFHUB_API_KEY_PEPPER", "pepper");
  vi.stubEnv("BIBBI_LLM_BASE_URL_OVERRIDE", override);
};
afterEach(() => vi.unstubAllEnvs());

describe("BIBBI_LLM_BASE_URL_OVERRIDE", () => {
  it("applies against a local database, to a local address", () => {
    env("http://127.0.0.1:54321", "http://127.0.0.1:9911/v1");
    expect(getConfig().llmBaseUrlOverride).toBe("http://127.0.0.1:9911/v1");
    env("http://localhost:54321", "http://localhost:9911/v1");
    expect(getConfig().llmBaseUrlOverride).toBe("http://localhost:9911/v1");
  });

  it("never applies with a hosted database (production), whatever it points at", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    env("https://abcdefghijklmnopqrst.supabase.co", "http://127.0.0.1:9911/v1");
    expect(getConfig().llmBaseUrlOverride).toBeNull();
    env("https://abcdefghijklmnopqrst.supabase.co", "https://evil.example/v1");
    expect(getConfig().llmBaseUrlOverride).toBeNull();
  });

  it("never sends keys to a non-local address, even locally", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    env("http://127.0.0.1:54321", "https://evil.example/v1");
    expect(getConfig().llmBaseUrlOverride).toBeNull();
  });
});
