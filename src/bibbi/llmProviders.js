// The LLM providers bibbi, refhub's research assistant, can use with a user's own key
// (refhub-io/.netlify#103). Each is a named preset with a fixed base URL, never a URL the user
// supplies: the API sends users' keys only to these hosts, and checks a key by asking the
// provider for its list of models. All four speak the OpenAI-style chat completions API;
// Anthropic gets its own connector later.
//
// Besides the presets, a user can save one custom OpenAI-compatible endpoint ("custom", #447):
// its URL is always https, and every request to it is checked against private and reserved
// addresses at connect time (endpointFetch.js) and never follows a redirect, which could carry
// the user's key to another host; what it sends back is capped. Its key is optional.
//
// BIBBI_LLM_BASE_URL_OVERRIDE points every preset (and the custom endpoint) at one base URL instead. It exists for local
// integration tests against a fake provider and is never set in production.
import net from "node:net";
import { getConfig } from "../config.js";
import { isBlockedAddress } from "../safeFetch.js";
import { endpointFetch } from "./endpointFetch.js";

/** @typedef {"openai" | "mistral" | "deepseek" | "gemini"} LlmProvider */
/** A preset, or the user's custom endpoint. @typedef {LlmProvider | "custom"} ChatProvider */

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
 * @type {Record<ChatProvider, string[]>}
 */
export const REASONING_EFFORTS = {
  // Nothing is known about a custom endpoint's model: every value, checked on save.
  custom: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
  openai: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
  gemini: ["none", "low", "medium", "high"],
  deepseek: ["none", "low", "high", "max"],
  mistral: ["none", "low", "medium", "high"],
};

/** @param {unknown} value @returns {value is LlmProvider} */
export const isLlmProvider = (value) => LLM_PROVIDERS.includes(/** @type {LlmProvider} */ (value));

/** @type {ChatProvider[]} */
export const CHAT_PROVIDERS = [...LLM_PROVIDERS, "custom"];

/** @param {unknown} value @returns {value is ChatProvider} */
export const isChatProvider = (value) => isLlmProvider(value) || value === "custom";

const MAX_ENDPOINT_LENGTH = 300;

/**
 * A custom endpoint's base URL as stored: https, no credentials, query or fragment, not localhost
 * or a private address literal, without a trailing slash. Null for anything else. (Hostnames are
 * checked against private addresses on every request, since DNS can change.)
 * @param {unknown} value
 */
export function normalizeEndpointUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ENDPOINT_LENGTH) return null;
  let url;
  try { url = new URL(trimmed); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost")) return null;
  if (net.isIP(host) && isBlockedAddress(host)) return null;
  const normalized = `${url.origin}${url.pathname}`.replace(/\/+$/, "");
  return normalized.length <= MAX_ENDPOINT_LENGTH ? normalized : null;
}

/** @param {string} code @param {string} message */
const endpointError = (code, message) => Object.assign(new Error(message), { code });

/**
 * One request to a chat provider: a preset's fixed host, or the user's custom endpoint, checked
 * against private addresses and refused if it redirects. The key goes only in Authorization, and
 * only when there is one.
 * @param {{ provider: ChatProvider; baseUrl?: string | null; path: string; key?: string | null; init?: RequestInit & { headers?: Record<string, string> } }} options
 * @returns {Promise<Response>}
 */
export async function llmRequest({ provider, baseUrl = null, path, key = null, init = {} }) {
  /** @type {Record<string, string>} */
  const headers = { .../** @type {Record<string, string>} */ (init.headers ?? {}), ...(key ? { Authorization: `Bearer ${key}` } : {}) };
  const override = getConfig().llmBaseUrlOverride;
  if (provider !== "custom" || override) {
    const base = override ? override.replace(/\/+$/, "") : llmBaseUrl(/** @type {LlmProvider} */ (provider));
    return fetch(`${base}${path}`, { ...init, headers });
  }
  const base = normalizeEndpointUrl(baseUrl);
  if (!base) throw endpointError("endpoint_not_allowed", "The endpoint must be a public https URL");
  // endpointFetch dials only addresses it checked (no DNS-rebinding gap), never follows a
  // redirect, and caps the body.
  const response = await endpointFetch(`${base}${path}`, {
    method: init.method,
    headers,
    body: typeof init.body === "string" ? init.body : undefined,
    signal: init.signal ?? undefined,
  });
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel?.();
    throw endpointError("endpoint_redirected", "The endpoint redirected; use its final URL");
  }
  return response;
}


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
 * A custom endpoint without a /models route (404) is accepted too: its model is typed by hand.
 * @param {ChatProvider} provider
 * @param {string} key
 * @param {string | null} [baseUrl]
 * @returns {Promise<"ok" | "rejected" | "unverified" | "endpoint_not_allowed" | "endpoint_redirected">}
 */
export async function verifyLlmKey(provider, key, baseUrl = null) {
  let response;
  try {
    response = await llmRequest({ provider, baseUrl, path: "/models", key, init: { method: "GET", signal: AbortSignal.timeout(8000) } });
  } catch (caught) {
    const code = /** @type {{ code?: string }} */ (caught)?.code;
    if (code === "endpoint_not_allowed" || code === "endpoint_redirected") return code;
    return "unverified";
  }
  if (response.status === 400 || response.status === 401 || response.status === 403) return "rejected";
  if (response.ok || response.status === 429 || (provider === "custom" && response.status === 404)) return "ok";
  return "unverified";
}
