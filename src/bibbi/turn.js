// One turn of a bibbi chat (refhub-io/refhub.io#447): prepareTurn checks the request and stores the
// user's message; streamTurn calls the model with the conversation so far and streams what comes
// back: text, reasoning, tool calls for the browser to run, then done (or an error). The history
// always comes from the database, never from the browser.
import { loadLlmKey, markProviderKeyStatus } from "../providerKeys.js";
import { appendMessage, getConversation, listMessages } from "./conversations.js";
import { getConfig } from "../config.js";
import { HISTORY_CHAR_BUDGET, MAX_TOOL_ROUNDS, MAX_USER_MESSAGE_CHARS } from "./limits.js";
import { LlmError, streamChat as realStreamChat } from "./openaiChat.js";
import { buildSystemPrompt } from "./prompt/index.js";
import { getBibbiSettings } from "./settings.js";
import { toolDefinitions } from "./tools.js";

/** @typedef {import('./conversations.js').Message} Message */
/** @typedef {import('./llmProviders.js').ChatProvider} LlmProvider */
/**
 * @typedef {{ type: "start"; conversation_id: string }
 *   | { type: "text"; delta: string } | { type: "reasoning"; delta: string }
 *   | { type: "tool_calls"; calls: { id: string; name: string; arguments: string }[] }
 *   | { type: "done"; message_id: string; usage: { prompt_tokens: number; completion_tokens: number } | null }
 *   | { type: "error"; code: string; message: string }} TurnEvent
 */
/**
 * @typedef {{ ok: false; status: number; code: string; message: string; details?: Record<string, unknown> }} TurnRefusal
 * @typedef {{
 *   ok: true; admin: import('../types.js').Supabase; principal: import('../types.js').Principal;
 *   conversation: import('./conversations.js').Conversation; settings: import('./settings.js').BibbiSettings;
 *   own: { key: string; status: string; baseUrl?: string | null }; messages: Message[];
 * }} PreparedTurn
 */

const refuse = (/** @type {number} */ status, /** @type {string} */ code, /** @type {string} */ message, /** @type {Record<string, unknown>} */ details = {}) =>
  /** @type {TurnRefusal} */ ({ ok: false, status, code, message, ...(Object.keys(details).length ? { details } : {}) });

/** Tool calls of the last assistant message that have no result yet. @param {Message[]} messages */
function unansweredCalls(messages) {
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  if (!lastAssistant?.tool_calls?.length) return [];
  const answered = new Set(messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id));
  return lastAssistant.tool_calls.map((c) => c.id).filter((id) => !answered.has(id));
}

/**
 * @param {{ admin: import('../types.js').Supabase; principal: import('../types.js').Principal; body: any }} options
 * @returns {Promise<PreparedTurn | TurnRefusal>}
 */
export async function prepareTurn({ admin, principal, body }) {
  if (!body || typeof body.conversation_id !== "string") return refuse(400, "invalid_body", "conversation_id is required");
  const hasMessage = body.message !== undefined && body.message !== null;
  const text = hasMessage ? (typeof body.message === "string" ? body.message.trim() : "") : null;
  if (hasMessage && (!text || text.length > MAX_USER_MESSAGE_CHARS)) {
    return refuse(400, "invalid_body", `message must be 1 to ${MAX_USER_MESSAGE_CHARS} characters`);
  }

  const conversation = await getConversation(admin, principal.userId, body.conversation_id);
  if (!conversation) return refuse(404, "conversation_not_found", "No such chat (chats are deleted 7 days after their last message)");
  const settings = await getBibbiSettings(admin, principal.userId);
  const own = settings ? await loadLlmKey(admin, principal.userId, settings.provider) : null;
  if (!settings || !own) return refuse(409, "bibbi_not_set_up", "Save a language model key and choose a model in your key settings first");

  let messages = await listMessages(admin, conversation.id);
  const pending = unansweredCalls(messages);
  if (pending.length && text === null) return refuse(409, "tool_calls_pending", "Run bibbi's pending tool calls first", { tool_call_ids: pending });
  if (pending.length) {
    // A new message after a stop or a reload: the calls bibbi was waiting on are cancelled, not
    // run. Each gets a result saying so (the provider needs one per call), and the chat goes on.
    const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
    for (const id of pending) {
      const call = lastAssistant?.tool_calls?.find((c) => c.id === id);
      try {
        await appendMessage(admin, conversation.id, {
          role: "tool",
          content: JSON.stringify({ error: "cancelled", message: "the user stopped this before it ran" }),
          tool_call_id: id,
          tool_name: call?.name ?? null,
        });
      } catch (caught) {
        // It ran after all, just now: keep its real result.
        if (/** @type {{ code?: string }} */ (caught)?.code !== "tool_call_done") throw caught;
      }
    }
    messages = await listMessages(admin, conversation.id);
  }
  if (text === null) {
    const last = messages.at(-1);
    if (!last || (last.role === "assistant" && !last.tool_calls?.length)) return refuse(409, "nothing_to_continue", "There's nothing for bibbi to continue");
  } else {
    messages.push(await appendMessage(admin, conversation.id, { role: "user", content: text }));
  }
  return { ok: true, admin, principal, conversation, settings, own, messages };
}

/** @param {Message} m */
const sizeOf = (m) => (m.content?.length ?? 0) + (m.reasoning?.length ?? 0) + JSON.stringify(m.tool_calls ?? "").length;

/**
 * The messages to send: the newest that fit HISTORY_CHAR_BUDGET, starting at a user message, in
 * the OpenAI shape. Tool calls without a result and results without their call are left out
 * (a stopped run). DeepSeek gets each assistant message's reasoning back, as it requires on tool
 * turns; no other provider sees it.
 * @param {Message[]} messages @param {LlmProvider} provider
 */
export function buildHistory(messages, provider) {
  let start = messages.length;
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    used += sizeOf(messages[i]);
    if (used > HISTORY_CHAR_BUDGET && start < messages.length) break;
    start = i;
  }
  // The user's latest message always goes, however large what followed it.
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].role === "user") { lastUser = i; break; }
  if (lastUser >= 0 && start > lastUser) start = lastUser;
  while (start < messages.length && messages[start].role !== "user") start += 1;
  const window = messages.slice(start);

  const results = new Set(window.filter((m) => m.role === "tool").map((m) => m.tool_call_id));
  const calls = new Set();
  /** @type {Record<string, unknown>[]} */
  const out = [];
  for (const m of window) {
    if (m.role === "user") out.push({ role: "user", content: m.content });
    if (m.role === "assistant") {
      const kept = (m.tool_calls ?? []).filter((c) => results.has(c.id));
      if (!kept.length && !m.content) continue;
      /** @type {Record<string, unknown>} */
      const entry = { role: "assistant", content: m.content ?? "" };
      if (kept.length) {
        entry.tool_calls = kept.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: c.arguments },
          ...(/** @type {{ extra_content?: unknown }} */ (c).extra_content ? { extra_content: /** @type {{ extra_content?: unknown }} */ (c).extra_content } : {}),
        }));
        for (const c of kept) calls.add(c.id);
      }
      if (provider === "deepseek") entry.reasoning_content = m.reasoning ?? "";
      out.push(entry);
    }
    if (m.role === "tool" && calls.has(m.tool_call_id)) out.push({ role: "tool", tool_call_id: m.tool_call_id, content: m.content });
  }
  return out;
}

/** The last word when a question has used all its tool steps. */
const OUT_OF_STEPS = `you have no more tool steps for this question. answer now from what you've read so far, and say what you couldn't get to. don't call or write out any tool calls.`;

/**
 * An answer without tool calls written out as text (<tool_call>…</tool_call>, as some models do
 * instead of calling the tool). When nothing else is left, a line saying bibbi ran out of steps.
 * @param {string} text
 */
export function withoutWrittenToolCalls(text) {
  if (!/<tool_call>/i.test(text)) return text;
  const kept = text.replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/gi, "").trim();
  const note = "_i ran out of steps before i could finish this: ask me to continue, or to narrow it down._";
  return kept ? `${kept}\n\n${note}` : note;
}

/** Tool-calling assistant messages since the user last spoke. @param {Message[]} messages */
function toolRoundsSinceUser(messages) {
  let rounds = 0;
  for (let i = messages.length - 1; i >= 0 && messages[i].role !== "user"; i -= 1) {
    if (messages[i].role === "assistant" && messages[i].tool_calls?.length) rounds += 1;
  }
  return rounds;
}

/** @param {LlmError} error @param {string} provider */
function userMessageFor(error, provider) {
  switch (error.code) {
    case "llm_key_rejected": return `Your ${provider} key was rejected. Replace it in your key settings.`;
    case "llm_rate_limited": return `Your ${provider} key hit its rate limit. Wait a moment and try again.`;
    case "llm_bad_request": return `The provider refused the request: ${error.providerMessage || "no reason given"}`;
    default: return "The provider couldn't be reached. Try again shortly.";
  }
}

/**
 * @param {PreparedTurn} prepared
 * A turn stops itself after deadlineMs (BIBBI_TURN_DEADLINE_MS, 50 s by default): Netlify ends a
 * streaming function at 60 s, some sites at 30, and a cut-off stream would just stop. What arrived
 * is kept, marked cut off, and the browser gets a turn_too_long error instead.
 * @param {{ signal?: AbortSignal; deadlineMs?: number; deps?: { streamChat?: typeof realStreamChat } }} [options]
 * @returns {AsyncGenerator<TurnEvent>}
 */
export async function* streamTurn(prepared, { signal, deadlineMs, deps = {} } = {}) {
  const { admin, principal, conversation, settings, own, messages } = prepared;
  const streamChat = deps.streamChat ?? realStreamChat;
  yield { type: "start", conversation_id: conversation.id };

  const { data: vaultRows, error: vaultError } = await admin
    .from("vaults")
    .select("id, name, archived_at")
    .eq("user_id", principal.userId)
    .order("name", { ascending: true });
  if (vaultError) throw vaultError;
  const vaults = (vaultRows ?? []).filter((v) => !v.archived_at).map((v) => ({ id: String(v.id), name: String(v.name) }));
  const scopeVault = vaults.find((v) => v.id === conversation.vault_id) ?? null;
  const system = buildSystemPrompt({ vaults, scopeVault, now: new Date() });
  const outOfSteps = toolRoundsSinceUser(messages) >= MAX_TOOL_ROUNDS;
  const tools = outOfSteps ? [] : toolDefinitions();
  // Without tools, say so: some models otherwise write the next call out as text.
  const lastWord = outOfSteps ? [{ role: "system", content: OUT_OF_STEPS }] : [];

  const inner = new AbortController();
  let timedOut = false;
  const onAbort = () => inner.abort();
  signal?.addEventListener("abort", onAbort);
  if (signal?.aborted) inner.abort();
  const timer = setTimeout(() => { timedOut = true; inner.abort(); }, deadlineMs ?? getConfig().bibbiTurnDeadlineMs);

  let text = "";
  let reasoning = "";
  /** @type {{ id: string; name: string; arguments: string }[]} */
  let calls = [];
  /** @type {{ prompt_tokens: number; completion_tokens: number } | null} */
  let usage = null;
  try {
    for await (const event of streamChat({
      provider: settings.provider,
      key: own.key,
      baseUrl: own.baseUrl,
      model: settings.model,
      reasoningEffort: settings.reasoning_effort,
      messages: [{ role: "system", content: system }, ...buildHistory(messages, settings.provider), ...lastWord],
      tools,
      signal: inner.signal,
    })) {
      if (event.type === "text") { text += event.delta; yield event; }
      if (event.type === "reasoning") { reasoning += event.delta; yield event; }
      if (event.type === "tool_calls") calls = event.calls;
      if (event.type === "usage") usage = { prompt_tokens: event.prompt_tokens, completion_tokens: event.completion_tokens };
    }
  } catch (caught) {
    if (timedOut) {
      if (text) await appendMessage(admin, conversation.id, { role: "assistant", content: `${text}\n\n_[cut off: took too long]_`, reasoning });
      yield { type: "error", code: "turn_too_long", message: "bibbi took too long to answer and was cut off. Try again, ask for something shorter, or pick a lower reasoning effort." };
      return;
    }
    if (signal?.aborted) {
      if (text) await appendMessage(admin, conversation.id, { role: "assistant", content: `${text}\n\n_[stopped]_`, reasoning });
      return;
    }
    if (caught instanceof LlmError) {
      if (caught.code === "llm_key_rejected") await markProviderKeyStatus(admin, principal.userId, settings.provider, "failing", "rejected");
      if (caught.code === "llm_rate_limited") await markProviderKeyStatus(admin, principal.userId, settings.provider, "failing", "rate_limited");
      console.warn("bibbi turn: provider error", { provider: settings.provider, code: caught.code, status: caught.status });
      yield { type: "error", code: caught.code, message: userMessageFor(caught, settings.provider) };
      return;
    }
    throw caught;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }

  if (own.status === "failing") await markProviderKeyStatus(admin, principal.userId, settings.provider, "ok", null);
  const stored = await appendMessage(admin, conversation.id, { role: "assistant", content: withoutWrittenToolCalls(text), reasoning, tool_calls: calls, usage });
  if (calls.length) yield { type: "tool_calls", calls };
  yield { type: "done", message_id: stored.id, usage };
}
