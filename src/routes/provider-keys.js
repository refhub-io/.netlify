/**
 * Users' own Semantic Scholar / OpenAlex keys (#31), and their LLM keys for bibbi (openai,
 * mistral, deepseek, gemini; #103). Session only (signed-in users, from the web
 * app); API keys can't read or change them.
 *
 *   GET    /api/v1/provider-keys             each provider's key: configured, hint, status
 *   POST   /api/v1/provider-keys/:provider   { api_key }: checks it with the provider, then stores it
 *   DELETE /api/v1/provider-keys/:provider   back to refhub's shared key (an LLM key: none)
 *
 * `custom` is the user's one OpenAI-compatible endpoint: { base_url, api_key? }, base_url https.
 */
import { errorResponse, json, parseJsonBody } from "../http.js";
import { normalizeEndpointUrl } from "../bibbi/llmProviders.js";
import {
  KEY_PROVIDERS,
  encryptProviderKey,
  keyHint,
  isKeyProvider,
  normalizeProviderKey,
  providerKeysAvailable,
  verifyProviderKey,
} from "../providerKeys.js";

const notConfigured = (/** @type {import('../types.js').RequestContext} */ context) =>
  errorResponse(503, "provider_keys_not_configured", "Using your own provider keys isn't set up on this server", context.requestId);

const unknownProvider = (/** @type {import('../types.js').RequestContext} */ context) =>
  errorResponse(404, "unknown_provider", `Provider must be one of ${KEY_PROVIDERS.join(", ")}`, context.requestId);

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {string} userId
 */
async function listKeys(supabase, userId) {
  const { data, error } = await supabase
    .from("user_provider_keys")
    .select("provider, key_hint, status, last_error, last_used_at, updated_at, base_url")
    .eq("user_id", userId);
  if (error) throw error;
  /** @type {Record<string, { hint: string | null; status: string; last_error: string | null; last_used_at: string | null; updated_at: string; base_url?: string | null } | null>} */
  const keys = Object.fromEntries(KEY_PROVIDERS.map((p) => [p, null]));
  for (const row of data ?? []) {
    if (!isKeyProvider(row.provider)) continue;
    keys[row.provider] = {
      hint: row.key_hint,
      status: row.status,
      last_error: row.last_error,
      last_used_at: row.last_used_at,
      updated_at: row.updated_at,
      ...(row.provider === "custom" ? { base_url: row.base_url } : {}),
    };
  }
  return keys;
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 */
export async function handleListProviderKeys(supabase, principal, context) {
  if (!providerKeysAvailable()) {
    return json(200, { data: { available: false, keys: Object.fromEntries(KEY_PROVIDERS.map((p) => [p, null])) }, meta: { request_id: context.requestId } });
  }
  return json(200, { data: { available: true, keys: await listKeys(supabase, principal.userId) }, meta: { request_id: context.requestId } });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} provider
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleSetProviderKey(supabase, principal, context, provider, event) {
  if (!isKeyProvider(provider)) return unknownProvider(context);
  if (!providerKeysAvailable()) return notConfigured(context);
  const parsed = parseJsonBody(event);
  if (!parsed.ok) return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  const custom = provider === "custom";
  const baseUrl = custom ? normalizeEndpointUrl(parsed.value?.base_url) : null;
  if (custom && !baseUrl) {
    return errorResponse(400, "invalid_base_url", "base_url must be a public https URL, without credentials, query or fragment", context.requestId);
  }
  const rawKey = parsed.value?.api_key;
  const hasKey = !(custom && (rawKey === undefined || rawKey === null || rawKey === ""));
  const key = hasKey ? normalizeProviderKey(rawKey) : "";
  if (hasKey && !key) return errorResponse(400, "invalid_body", "api_key must be the provider's key, without spaces", context.requestId);

  const verdict = await verifyProviderKey(provider, key ?? "", baseUrl);
  if (verdict === "endpoint_not_allowed") {
    return errorResponse(422, "endpoint_not_allowed", "The endpoint must resolve to a public address", context.requestId);
  }
  if (verdict === "endpoint_redirected") {
    return errorResponse(422, "endpoint_redirected", "The endpoint redirected; save its final URL", context.requestId);
  }
  if (verdict === "rejected") {
    return errorResponse(422, "provider_key_rejected", "The provider didn't accept this key", context.requestId);
  }
  if (verdict === "unverified") {
    return errorResponse(502, "provider_unreachable", "The provider couldn't be reached to check the key; try again shortly", context.requestId);
  }

  const { error } = await supabase.from("user_provider_keys").upsert({
    user_id: principal.userId,
    provider,
    encrypted_key: key ? encryptProviderKey(key) : null,
    key_hint: key ? keyHint(key) : null,
    base_url: baseUrl,
    status: "ok",
    last_error: null,
  }, { onConflict: "user_id,provider" });
  if (error) throw error;
  return json(200, { data: { provider, ...(await listKeys(supabase, principal.userId))[provider] }, meta: { request_id: context.requestId } });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} provider
 */
export async function handleDeleteProviderKey(supabase, principal, context, provider) {
  if (!isKeyProvider(provider)) return unknownProvider(context);
  const { error } = await supabase.from("user_provider_keys").delete().eq("user_id", principal.userId).eq("provider", provider);
  if (error) throw error;
  return json(200, { data: { provider, deleted: true }, meta: { request_id: context.requestId } });
}
