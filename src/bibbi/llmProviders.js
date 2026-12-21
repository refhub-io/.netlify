// The LLM providers bibbi, refhub's research assistant, can use with a user's own key
// (refhub-io/.netlify#103). Each is a named preset with a fixed base URL, never a URL the user
// supplies: the API sends users' keys only to these hosts, and checks a key by asking the
// provider for its list of models. All four speak the OpenAI-style chat completions API;
// Anthropic gets its own connector later.
//
// BIBBI_LLM_BASE_URL_OVERRIDE points every preset at one base URL instead. It exists for local
// integration tests against a fake provider and is never set in production.
import { getConfig } from "../config.js";

/** @typedef {"openai" | "mistral" | "deepseek" | "gemini"} LlmProvider */

/** @type {Record<LlmProvider, string>} */
const BASE_URLS = {
  openai: "https://api.openai.com/v1",
  mistral: "https://api.mistral.ai/v1",
  deepseek: "https://api.deepseek.com",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
};

/** @type {LlmProvider[]} */
export const LLM_PROVIDERS = ["openai", "mistral", "deepseek", "gemini"];

/**
 * The reasoning_effort values each provider documents (2026-12). Which ones a given model accepts
 * isn't published anywhere, so a chosen effort is checked with one small request when it's saved.
 * @type {Record<LlmProvider, string[]>}
 */
export const REASONING_EFFORTS = {
  openai: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
  gemini: ["none", "low", "medium", "high"],
  deepseek: ["none", "low", "high", "max"],
  mistral: ["none", "low", "medium", "high"],
};

/** @param {unknown} value @returns {value is LlmProvider} */
export const isLlmProvider = (value) => LLM_PROVIDERS.includes(/** @type {LlmProvider} */ (value));

/** @param {LlmProvider} provider */
export function llmBaseUrl(provider) {
  const override = getConfig().llmBaseUrlOverride;
  return (override || BASE_URLS[provider]).replace(/\/+$/, "");
}

/**
 * Checks a key with one GET to the provider's models endpoint. "rejected" (400/401/403) means the
 * provider doesn't accept it (Gemini answers a bad key with 400, the others with 401); "unverified" means the provider couldn't be asked (network, 5xx).
 * A 429 is accepted: the key authenticated, its quota is just busy. Plain fetch, not safeFetch:
 * the host is always one of the fixed presets (or the test override).
 */
/**
 * @param {LlmProvider} provider
 * @param {string} key
 * @returns {Promise<"ok" | "rejected" | "unverified">}
 */
export async function verifyLlmKey(provider, key) {
  let response;
  try {
    response = await fetch(`${llmBaseUrl(provider)}/models`, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return "unverified";
  }
  if (response.status === 400 || response.status === 401 || response.status === 403) return "rejected";
  if (response.ok || response.status === 429) return "ok";
  return "unverified";
}
