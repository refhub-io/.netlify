// Users' own Semantic Scholar and OpenAlex API keys (#31). A user's key is used for their discovery
// requests instead of refhub's shared one, without the shared rate limit or budget; when it fails
// (rejected, or its own limit reached) the request carries on along the shared path, as before,
// and the key is marked failing for the settings page. Keys are stored encrypted (AES-256-GCM,
// PROVIDER_KEY_SECRET) in user_provider_keys, which only this service role can read; responses
// carry the last four characters at most. Without PROVIDER_KEY_SECRET the feature is off and
// everything uses the shared keys.
//
// The same table and routes also hold bibbi's LLM keys (openai, mistral, deepseek, gemini; #103):
// KEY_PROVIDERS is every provider a key can be stored for, PROVIDERS only the discovery ones.
// Discovery (loadProviderKeys, withOwnKeyOr) never sees an LLM key, and an LLM key has no shared
// fallback.
import crypto from "node:crypto";
import { getConfig } from "./config.js";
import { CHAT_PROVIDERS, isChatProvider, verifyLlmKey } from "./bibbi/llmProviders.js";

/** @typedef {"semantic_scholar" | "openalex"} Provider */
/** A user's key for a provider, and whether it last worked. @typedef {{ key: string; status: string }} OwnKey */

/** @type {Provider[]} */
export const PROVIDERS = ["semantic_scholar", "openalex"];

/** @param {unknown} value @returns {value is Provider} */
export const isProvider = (value) => PROVIDERS.includes(/** @type {Provider} */ (value));

/** Every provider a user can store a key for: discovery first, then bibbi's LLM presets. */
/** @type {(Provider | import('./bibbi/llmProviders.js').ChatProvider)[]} */
export const KEY_PROVIDERS = [...PROVIDERS, ...CHAT_PROVIDERS];

/** @param {unknown} value @returns {value is Provider | import('./bibbi/llmProviders.js').ChatProvider} */
export const isKeyProvider = (value) => isProvider(value) || isChatProvider(value);
const MIN_KEY_LENGTH = 8;
const MAX_KEY_LENGTH = 512;

const keyFrom = (/** @type {string | null} */ secret) => crypto.createHash("sha256").update(`provider-keys:${secret}`, "utf8").digest();

export function providerKeysAvailable() {
  return Boolean(getConfig().providerKeySecret);
}

/** @param {string} plaintext */
export function encryptProviderKey(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyFrom(getConfig().providerKeySecret), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [iv, encrypted, cipher.getAuthTag()].map((part) => part.toString("base64url")).join(".");
}

/** @param {string | null | undefined} value */
export function decryptProviderKey(value) {
  const [iv, encrypted, tag] = String(value ?? "").split(".");
  if (!iv || !encrypted || !tag) throw new Error("stored provider key is malformed");
  const decipher = crypto.createDecipheriv("aes-256-gcm", keyFrom(getConfig().providerKeySecret), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]).toString("utf8");
}

/** A pasted key, trimmed, or null when it can't be one. */
/** @param {unknown} value */
export function normalizeProviderKey(value) {
  if (typeof value !== "string") return null;
  const key = value.trim();
  if (key.length < MIN_KEY_LENGTH || key.length > MAX_KEY_LENGTH || /\s/.test(key)) return null;
  return key;
}

export const keyHint = (/** @type {string} */ key) => key.slice(-4);

/**
 * The user's usable keys, by provider: { key, status } or null. Never throws: a problem reading or
 * decrypting them only means the shared keys are used, and is logged.
 */
/**
 * @param {import('./types.js').Supabase} supabase
 * @param {string | null | undefined} userId
 * @returns {Promise<Record<Provider, OwnKey | null>>}
 */
export async function loadProviderKeys(supabase, userId) {
  /** @type {Record<Provider, OwnKey | null>} */
  const none = { semantic_scholar: null, openalex: null };
  if (!userId || !providerKeysAvailable()) return none;
  try {
    const { data, error } = await supabase
      .from("user_provider_keys")
      .select("provider, encrypted_key, status")
      .eq("user_id", userId);
    if (error) throw error;
    const keys = { ...none };
    for (const row of data ?? []) {
      const provider = /** @type {Provider} */ (row.provider);
      if (!PROVIDERS.includes(provider)) continue;
      try {
        keys[provider] = { key: decryptProviderKey(row.encrypted_key), status: row.status };
      } catch (decryptError) {
        console.error("Provider key could not be decrypted; using the shared key", { provider: row.provider, message: /** @type {Error} */ (decryptError).message });
      }
    }
    return keys;
  } catch (caught) {
    const error = /** @type {import('./types.js').CodedError | null | undefined} */ (caught);
    console.error("Provider keys could not be loaded; using the shared keys", { code: error?.code, message: error?.message });
    return none;
  }
}

/**
 * The user's own key for one of bibbi's LLM providers, decrypted, or null (none saved, the feature
 * is off, or it can't be decrypted: logged, never thrown). There's no shared key to fall back to.
 */
/**
 * @param {import('./types.js').Supabase} supabase
 * @param {string} userId
 * @param {import('./bibbi/llmProviders.js').ChatProvider} provider
 * @returns {Promise<(OwnKey & { baseUrl: string | null }) | null>}
 */
export async function loadLlmKey(supabase, userId, provider) {
  if (!userId || !providerKeysAvailable() || !isChatProvider(provider)) return null;
  const { data, error } = await supabase
    .from("user_provider_keys")
    .select("encrypted_key, status, base_url")
    .eq("user_id", userId)
    .eq("provider", provider)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  try {
    // The custom endpoint may have no key: an empty one sends no Authorization header.
    return { key: data.encrypted_key ? decryptProviderKey(data.encrypted_key) : "", status: data.status, baseUrl: data.base_url ?? null };
  } catch (decryptError) {
    console.error("LLM key could not be decrypted", { provider, message: /** @type {Error} */ (decryptError).message });
    return null;
  }
}

/** Whether an error means the user's own key was the problem: rejected, or at its own limit. */
/** @param {unknown} caught */
export function isOwnKeyProblem(caught) {
  const error = /** @type {(Omit<import('./types.js').CodedError, "details"> & { details?: { upstream_status?: unknown } }) | null | undefined} */ (caught);
  if (error?.code === "semantic_scholar_rate_limited") return true;
  const upstream = Number(error?.details?.upstream_status);
  return upstream === 401 || upstream === 403 || upstream === 429;
}

/**
 * Records whether a user's key last worked: "failing" with "rejected" or "rate_limited", or "ok".
 * @param {import('./types.js').Supabase} supabase
 * @param {string} userId
 * @param {Provider | import('./bibbi/llmProviders.js').ChatProvider} provider
 * @param {string} status
 * @param {string | null} lastError
 */
export async function markProviderKeyStatus(supabase, userId, provider, status, lastError) {
  const { error } = await supabase
    .from("user_provider_keys")
    .update({ status, last_error: lastError, last_used_at: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("provider", provider);
  if (error) console.error("Provider key status could not be saved", { provider, code: error.code, message: error.message });
}

/**
 * Runs `run(key)` with the user's own key for `provider` when they have one, else `shared()`. When
 * the own key fails because of the key, it's marked failing and `shared()` runs instead; a key that
 * was failing and works again is marked ok.
 */
/**
 * @template T
 * @param {{
 *   supabase: import('./types.js').Supabase;
 *   userId: string;
 *   provider: Provider;
 *   own: OwnKey | null | undefined;
 *   run: (key: string) => Promise<T>;
 *   shared: () => Promise<T>;
 * }} options
 * @returns {Promise<T>}
 */
export async function withOwnKeyOr({ supabase, userId, provider, own, run, shared }) {
  if (!own?.key) return shared();
  try {
    const result = await run(own.key);
    if (own.status === "failing") await markProviderKeyStatus(supabase, userId, provider, "ok", null);
    return result;
  } catch (caught) {
    if (!isOwnKeyProblem(caught)) throw caught;
    const error = /** @type {(Omit<import('./types.js').CodedError, "details"> & { details?: { upstream_status?: unknown } }) | null | undefined} */ (caught);
    const upstream = error?.details?.upstream_status ?? error?.status ?? null;
    await markProviderKeyStatus(supabase, userId, provider, "failing", upstream === 429 || error?.code === "semantic_scholar_rate_limited"
      ? "rate_limited"
      : "rejected");
    return shared();
  }
}

const TEST_DOI = "10.48550/arXiv.1706.03762";

/**
 * Checks a key with one cheap request to the provider. "rejected" (401/403) means it isn't a key
 * the provider accepts; "unverified" means the provider couldn't be asked (network, 5xx). A 429 is
 * accepted: the key authenticated, its quota is just busy.
 */
/**
 * @param {Provider | import('./bibbi/llmProviders.js').ChatProvider} provider
 * @param {string} key
 * @param {string | null} [baseUrl] the custom endpoint's
 * @returns {Promise<"ok" | "rejected" | "unverified" | "endpoint_not_allowed" | "endpoint_redirected">}
 */
export async function verifyProviderKey(provider, key, baseUrl = null) {
  if (isChatProvider(provider)) return verifyLlmKey(provider, key, baseUrl);
  const request = provider === "semantic_scholar"
    ? fetch(`https://api.semanticscholar.org/graph/v1/paper/DOI:${TEST_DOI}?fields=title`, { headers: { "x-api-key": key }, signal: AbortSignal.timeout(8000) })
    : fetch(`https://api.openalex.org/works/doi:${TEST_DOI}?select=id&api_key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(8000) });
  let response;
  try {
    response = await request;
  } catch {
    return "unverified";
  }
  if (response.status === 401 || response.status === 403) return "rejected";
  if (response.ok || response.status === 429 || response.status === 404) return "ok";
  return "unverified";
}
