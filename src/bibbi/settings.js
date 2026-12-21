// bibbi's per-user model settings (refhub-io/refhub.io#447): which LLM provider and model it uses,
// and the reasoning effort ("model default" when null). Stored in bibbi_settings, service role only.
import { REASONING_EFFORTS, isChatProvider, llmRequest } from "./llmProviders.js";

/** @typedef {import('./llmProviders.js').ChatProvider} LlmProvider */
/** @typedef {{ provider: LlmProvider; model: string; reasoning_effort: string | null }} BibbiSettings */

export const MODEL_ID = /^[A-Za-z0-9._:/-]{1,100}$/;

/** Model ids in a provider's list that aren't chat models. */
const NOT_CHAT = /(embed|tts|whisper|dall-e|image|moderation|audio|transcribe|realtime|search)/i;

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {string} userId
 * @returns {Promise<BibbiSettings | null>}
 */
export async function getBibbiSettings(supabase, userId) {
  const { data, error } = await supabase
    .from("bibbi_settings")
    .select("provider, model, reasoning_effort")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data || !isChatProvider(data.provider)) return null;
  return { provider: data.provider, model: data.model, reasoning_effort: data.reasoning_effort ?? null };
}

/**
 * Checks a body for PUT /bibbi/settings: the settings, or why not.
 * @param {unknown} value
 * @returns {{ ok: true; settings: BibbiSettings } | { ok: false; message: string }}
 */
export function parseSettings(value) {
  const body = /** @type {Record<string, unknown> | null} */ (value && typeof value === "object" ? value : null);
  const provider = body?.provider;
  if (!isChatProvider(provider)) return { ok: false, message: "provider must be one of openai, mistral, deepseek, gemini, custom" };
  const model = typeof body?.model === "string" ? body.model.trim() : "";
  if (!MODEL_ID.test(model)) return { ok: false, message: "model must be the provider's model id: letters, digits and . _ : / -, at most 100" };
  const effort = body?.reasoning_effort ?? null;
  if (effort !== null && (typeof effort !== "string" || !REASONING_EFFORTS[provider].includes(effort))) {
    return { ok: false, message: `reasoning_effort for ${provider} must be null or one of ${REASONING_EFFORTS[provider].join(", ")}` };
  }
  return { ok: true, settings: { provider, model, reasoning_effort: /** @type {string | null} */ (effort) } };
}

/**
 * Asks the model one tiny question with the chosen effort, since no provider publishes which
 * efforts a model accepts. No token cap: reasoning models refuse max_tokens. A 429 counts as
 * accepted (it authenticated; the quota is just busy).
 * @param {BibbiSettings} settings
 * @param {string} key
 * @param {string | null} [baseUrl] the custom endpoint's
 * @returns {Promise<"ok" | "reasoning_effort_unsupported" | "model_unavailable" | "llm_key_rejected" | "provider_unreachable" | "endpoint_not_allowed" | "endpoint_redirected">}
 */
export async function checkReasoningEffort(settings, key, baseUrl = null) {
  let response;
  try {
    response = await llmRequest({
      provider: settings.provider,
      baseUrl,
      path: "/chat/completions",
      key,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: settings.model,
          messages: [{ role: "user", content: "reply with ok" }],
          reasoning_effort: settings.reasoning_effort,
        }),
        signal: AbortSignal.timeout(20000),
      },
    });
  } catch (caught) {
    const code = /** @type {{ code?: string }} */ (caught)?.code;
    if (code === "endpoint_not_allowed" || code === "endpoint_redirected") return code;
    return "provider_unreachable";
  }
  if (response.ok || response.status === 429) return "ok";
  const text = await response.text().catch(() => "");
  if (response.status === 401 || response.status === 403) return "llm_key_rejected";
  if (response.status === 400 && /api[ _-]?key/i.test(text)) return "llm_key_rejected";
  if (response.status === 400 && /reasoning/i.test(text)) return "reasoning_effort_unsupported";
  if (response.status === 400 || response.status === 404 || response.status === 422) return "model_unavailable";
  return "provider_unreachable";
}

/**
 * The provider's chat models for this key, sorted.
 * @param {LlmProvider} provider
 * @param {string} key
 * @param {string | null} [baseUrl] the custom endpoint's
 * @returns {Promise<{ ok: true; models: string[] } | { ok: false; code: "llm_key_rejected" | "provider_unreachable" | "endpoint_not_allowed" | "endpoint_redirected" }>}
 */
export async function listChatModels(provider, key, baseUrl = null) {
  let response;
  try {
    response = await llmRequest({ provider, baseUrl, path: "/models", key, init: { method: "GET", signal: AbortSignal.timeout(8000) } });
  } catch (caught) {
    const code = /** @type {{ code?: string }} */ (caught)?.code;
    if (code === "endpoint_not_allowed" || code === "endpoint_redirected") return { ok: false, code };
    return { ok: false, code: "provider_unreachable" };
  }
  // A custom endpoint may have no model list: its model is typed by hand.
  if (provider === "custom" && response.status === 404) return { ok: true, models: [] };
  if (response.status === 400 || response.status === 401 || response.status === 403) return { ok: false, code: "llm_key_rejected" };
  if (!response.ok) return { ok: false, code: "provider_unreachable" };
  const payload = /** @type {{ data?: { id?: unknown }[] } | null} */ (await response.json().catch(() => null));
  const ids = (payload?.data ?? [])
    .map((m) => (typeof m?.id === "string" ? m.id.replace(/^models\//, "") : ""))
    .filter((id) => id && id.length <= 200 && !NOT_CHAT.test(id));
  // A custom endpoint could list anything: keep the list to something a picker can show.
  return { ok: true, models: [...new Set(ids)].sort().slice(0, 500) };
}
