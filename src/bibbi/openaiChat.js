// Streams a chat completion from one of bibbi's OpenAI-style providers (refhub-io/.netlify#103):
// openai, mistral, deepseek, gemini. Normalises their streams into one shape: text, reasoning
// (DeepSeek's reasoning_content, a plain `reasoning` field, or Mistral's thinking content parts),
// assembled tool calls, usage, done. Errors become an LlmError with a code the relay acts on; the
// key never appears in one.
import { randomBytes } from "node:crypto";
import { llmRequest } from "./llmProviders.js";

/**
 * @typedef {{ type: "text"; delta: string }
 *   | { type: "reasoning"; delta: string }
 *   | { type: "tool_calls"; calls: { id: string; name: string; arguments: string; extra_content?: unknown }[] }
 *   | { type: "usage"; prompt_tokens: number; completion_tokens: number }
 *   | { type: "done"; finish_reason: string }} ChatEvent
 */
/** @typedef {"llm_key_rejected" | "llm_rate_limited" | "llm_bad_request" | "llm_unreachable"} LlmErrorCode */

export class LlmError extends Error {
  /** @param {LlmErrorCode} code @param {number | undefined} status @param {string} providerMessage */
  constructor(code, status, providerMessage) {
    super(`${code}${status ? ` (${status})` : ""}`);
    this.name = "LlmError";
    this.code = code;
    this.status = status;
    this.providerMessage = providerMessage;
  }
}

/** Removes anything that looks like a key from a provider's error text. */
export const scrubKeys = (/** @type {string} */ text) => String(text)
  .replace(/\b(sk|rk|pk)[-_][A-Za-z0-9_\-.*]{4,}/g, "[key]")
  .replace(/\bAIza[0-9A-Za-z_-]{10,}/g, "[key]")
  .slice(0, 300);

/** @param {number} status @param {string} text */
function errorFor(status, text) {
  /** @type {string} */
  let message = text;
  try {
    const parsed = JSON.parse(text);
    message = parsed?.error?.message ?? parsed?.message ?? text;
    if (Array.isArray(parsed) && parsed[0]?.error?.message) message = parsed[0].error.message;
  } catch { /* plain text */ }
  const clean = scrubKeys(message);
  if (status === 401 || status === 403) return new LlmError("llm_key_rejected", status, clean);
  if (status === 400 && /api[ _-]?key/i.test(message)) return new LlmError("llm_key_rejected", status, clean);
  if (status === 429) return new LlmError("llm_rate_limited", status, clean);
  if (status >= 400 && status < 500) return new LlmError("llm_bad_request", status, clean);
  return new LlmError("llm_unreachable", status, clean);
}

/**
 * Yields the parts of a delta's content: text, or Mistral's thinking/text parts.
 * @param {unknown} content
 * @returns {Generator<ChatEvent>}
 */
function* contentEvents(content) {
  if (typeof content === "string") {
    if (content) yield { type: "text", delta: content };
    return;
  }
  if (!Array.isArray(content)) return;
  for (const part of content) {
    if (part?.type === "text" && typeof part.text === "string" && part.text) yield { type: "text", delta: part.text };
    if (part?.type === "thinking") {
      const pieces = Array.isArray(part.thinking) ? part.thinking : [part.thinking];
      for (const piece of pieces) {
        const text = typeof piece === "string" ? piece : piece?.text;
        if (typeof text === "string" && text) yield { type: "reasoning", delta: text };
      }
    }
  }
}

/**
 * @param {{
 *   provider: import('./llmProviders.js').ChatProvider; key: string; model: string; baseUrl?: string | null;
 *   reasoningEffort?: string | null; messages: unknown[]; tools?: unknown[]; signal?: AbortSignal;
 * }} options
 * @returns {AsyncGenerator<ChatEvent>}
 */
export async function* streamChat({ provider, key, model, baseUrl = null, reasoningEffort = null, messages, tools = [], signal }) {
  /** @type {Record<string, unknown>} */
  const body = { model, messages, stream: true, stream_options: { include_usage: true } };
  if (tools.length) body.tools = tools;
  if (reasoningEffort) body.reasoning_effort = reasoningEffort;

  let response;
  try {
    response = await llmRequest({
      provider,
      baseUrl,
      path: "/chat/completions",
      key,
      init: { method: "POST", headers: { "Content-Type": "application/json", Accept: "text/event-stream" }, body: JSON.stringify(body), signal },
    });
  } catch (caught) {
    if (signal?.aborted) throw caught;
    const code = /** @type {{ code?: string }} */ (caught)?.code;
    if (code === "endpoint_not_allowed") throw new LlmError("llm_bad_request", undefined, "your endpoint isn't a public https address");
    if (code === "endpoint_redirected") throw new LlmError("llm_bad_request", undefined, "your endpoint redirected; save its final URL");
    throw new LlmError("llm_unreachable", undefined, "the provider couldn't be reached");
  }
  if (!response.ok || !response.body) throw errorFor(response.status, await response.text().catch(() => ""));

  /** @type {Map<number, { id: string; name: string; arguments: string; extra_content?: unknown }>} */
  const calls = new Map();
  let finish = "";
  let emittedCalls = false;
  const flushCalls = function* () {
    if (emittedCalls || calls.size === 0) return;
    emittedCalls = true;
    // Some providers (Gemini's compatibility layer) can leave a call's id out; its result needs one.
    const ordered = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => ({ ...c, id: c.id || `call_${randomBytes(6).toString("hex")}` }));
    yield /** @type {ChatEvent} */ ({ type: "tool_calls", calls: ordered });
  };

  const MAX_LINE = 1024 * 1024;
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let buffer = "";
  let done = false;
  while (!done) {
    let chunk;
    try {
      chunk = await reader.read();
    } catch (caught) {
      if (signal?.aborted) throw caught;
      // A custom endpoint past its byte cap (endpointFetch), or a broken connection.
      if (/** @type {{ code?: string }} */ (caught)?.code === "endpoint_too_large") throw new LlmError("llm_bad_request", undefined, "your endpoint sent more than a chat answer can be");
      throw new LlmError("llm_unreachable", undefined, "the provider's stream broke off");
    }
    const { value, done: streamDone } = chunk;
    if (streamDone) break;
    buffer += decoder.decode(value, { stream: true });
    if (buffer.length > MAX_LINE && buffer.indexOf("\n") < 0) throw new LlmError("llm_bad_request", undefined, "the provider sent a line too long to read");
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      if (payload === "[DONE]") { done = true; break; }
      let parsed;
      try { parsed = JSON.parse(payload); } catch { continue; }
      if (parsed?.error) throw errorFor(Number(parsed.error.code) || 500, JSON.stringify(parsed));
      if (parsed?.usage && (!parsed.choices || parsed.choices.length === 0)) {
        yield { type: "usage", prompt_tokens: Number(parsed.usage.prompt_tokens) || 0, completion_tokens: Number(parsed.usage.completion_tokens) || 0 };
      }
      for (const choice of parsed?.choices ?? []) {
        const delta = choice?.delta ?? {};
        for (const field of ["reasoning_content", "reasoning"]) {
          if (typeof delta[field] === "string" && delta[field]) yield { type: "reasoning", delta: delta[field] };
        }
        yield* contentEvents(delta.content);
        for (const part of delta.tool_calls ?? []) {
          const index = Number(part?.index ?? 0);
          const entry = calls.get(index) ?? { id: "", name: "", arguments: "" };
          if (part?.id) entry.id = part.id;
          if (part?.function?.name) entry.name = part.function.name;
          if (typeof part?.function?.arguments === "string") entry.arguments += part.function.arguments;
          // Gemini 3 puts a thought signature here and refuses the next turn without it.
          if (part?.extra_content && typeof part.extra_content === "object") entry.extra_content = part.extra_content;
          calls.set(index, entry);
        }
        if (choice?.finish_reason) {
          finish = choice.finish_reason;
          if (finish === "tool_calls") yield* flushCalls();
        }
      }
      // Some providers send usage alongside the last choice.
      if (parsed?.usage && parsed.choices?.length) {
        yield { type: "usage", prompt_tokens: Number(parsed.usage.prompt_tokens) || 0, completion_tokens: Number(parsed.usage.completion_tokens) || 0 };
      }
    }
  }
  yield* flushCalls();
  yield { type: "done", finish_reason: finish || (calls.size ? "tool_calls" : "stop") };
}
