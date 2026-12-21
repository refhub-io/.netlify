/**
 * bibbi's model settings (refhub-io/refhub.io#447). Session only.
 *
 *   GET /api/v1/bibbi/settings            { provider, model, reasoning_effort } or null; meta.reasoning_efforts
 *   PUT /api/v1/bibbi/settings            { provider, model, reasoning_effort? }: a chosen effort is checked first
 *   GET /api/v1/bibbi/models?provider=…   the provider's chat models, with the user's key
 */
import { errorResponse, json, parseJsonBody } from "../http.js";
import { REASONING_EFFORTS, isChatProvider } from "../bibbi/llmProviders.js";
import { checkReasoningEffort, getBibbiSettings, listChatModels, parseSettings } from "../bibbi/settings.js";
import { loadLlmKey, markProviderKeyStatus } from "../providerKeys.js";

/** @typedef {import('../types.js').Supabase} Supabase */
/** @typedef {import('../types.js').Principal} Principal */
/** @typedef {import('../types.js').RequestContext} RequestContext */

const MESSAGES = {
  reasoning_effort_unsupported: "This model doesn't accept that reasoning effort; pick another level or the model default",
  model_unavailable: "The provider doesn't offer this model to your key",
  llm_key_rejected: "The provider rejected your key; replace it in your key settings",
  provider_unreachable: "The provider couldn't be reached; try again shortly",
  endpoint_not_allowed: "Your endpoint must be a public https address",
  endpoint_redirected: "Your endpoint redirected; save its final URL",
};

/** @param {RequestContext} context @param {string} provider */
const keyMissing = (context, provider) =>
  errorResponse(409, "llm_key_missing", `Save a ${provider} key first`, context.requestId);

/** @param {Supabase} supabase @param {Principal} principal @param {RequestContext} context */
export async function handleGetBibbiSettings(supabase, principal, context) {
  return json(200, {
    data: await getBibbiSettings(supabase, principal.userId),
    meta: { request_id: context.requestId, reasoning_efforts: REASONING_EFFORTS },
  });
}

/**
 * @param {Supabase} supabase @param {Principal} principal @param {RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handlePutBibbiSettings(supabase, principal, context, event) {
  const parsed = parseJsonBody(event);
  if (!parsed.ok) return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  const checked = parseSettings(parsed.value);
  if (!checked.ok) return errorResponse(400, "invalid_body", checked.message, context.requestId);
  const { settings } = checked;

  const own = await loadLlmKey(supabase, principal.userId, settings.provider);
  if (!own) return keyMissing(context, settings.provider);

  if (settings.reasoning_effort !== null) {
    const verdict = await checkReasoningEffort(settings, own.key, own.baseUrl);
    if (verdict === "llm_key_rejected") await markProviderKeyStatus(supabase, principal.userId, settings.provider, "failing", "rejected");
    if (verdict !== "ok") {
      return errorResponse(verdict === "provider_unreachable" ? 502 : 422, verdict, MESSAGES[verdict], context.requestId);
    }
  }

  const { error } = await supabase.from("bibbi_settings").upsert({ user_id: principal.userId, ...settings }, { onConflict: "user_id" });
  if (error) throw error;
  return json(200, { data: settings, meta: { request_id: context.requestId, reasoning_efforts: REASONING_EFFORTS } });
}

/**
 * @param {Supabase} supabase @param {Principal} principal @param {RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleListBibbiModels(supabase, principal, context, event) {
  const provider = event.queryStringParameters?.provider;
  if (!isChatProvider(provider)) {
    return errorResponse(400, "invalid_query", "provider must be one of openai, mistral, deepseek, gemini, custom", context.requestId);
  }
  const own = await loadLlmKey(supabase, principal.userId, provider);
  if (!own) return keyMissing(context, provider);
  const result = await listChatModels(provider, own.key, own.baseUrl);
  if (!result.ok) {
    if (result.code === "llm_key_rejected") await markProviderKeyStatus(supabase, principal.userId, provider, "failing", "rejected");
    return errorResponse(result.code === "provider_unreachable" ? 502 : 422, result.code, MESSAGES[result.code], context.requestId);
  }
  if (own.status === "failing") await markProviderKeyStatus(supabase, principal.userId, provider, "ok", null);
  return json(200, { data: { provider, models: result.models }, meta: { request_id: context.requestId } });
}
