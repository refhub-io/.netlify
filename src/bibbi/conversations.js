// bibbi's conversations and messages (refhub-io/refhub.io#447), in bibbi_conversations and
// bibbi_messages (service role only). A conversation lives RETENTION_DAYS after its last message:
// every read here treats an older one as gone, and the daily cleanup deletes it.
import { MAX_TOOL_RESULT_CHARS, RETENTION_DAYS, TITLE_CHARS } from "./limits.js";

/** @typedef {import('../types.js').Supabase} Supabase */
/** @typedef {{ id: string; user_id: string; title: string; vault_id: string | null; created_at: string; last_message_at: string }} Conversation */
/**
 * @typedef {{
 *   id: string; conversation_id: string; seq: number; role: "user" | "assistant" | "tool"; content: string;
 *   reasoning?: string | null; tool_calls?: { id: string; name: string; arguments: string }[] | null;
 *   tool_call_id?: string | null; tool_name?: string | null; usage?: Record<string, unknown> | null; created_at?: string;
 * }} Message
 */

const DAY_MS = 86400000;

/** The oldest last_message_at that's still live. */
export const liveSince = (now = new Date()) => new Date(now.getTime() - RETENTION_DAYS * DAY_MS).toISOString();

/** @param {Conversation} row */
export const publicConversation = (row) => ({
  id: row.id,
  title: row.title,
  vault_id: row.vault_id,
  created_at: row.created_at,
  last_message_at: row.last_message_at,
  expires_at: new Date(new Date(row.last_message_at).getTime() + RETENTION_DAYS * DAY_MS).toISOString(),
});

/**
 * The user's live conversation, or null (missing, someone else's, or expired: all the same).
 * @param {Supabase} supabase @param {string} userId @param {string} conversationId
 * @returns {Promise<Conversation | null>}
 */
export async function getConversation(supabase, userId, conversationId) {
  const { data, error } = await supabase
    .from("bibbi_conversations")
    .select("id, user_id, title, vault_id, created_at, last_message_at")
    .eq("id", conversationId)
    .eq("user_id", userId)
    .gte("last_message_at", liveSince())
    .maybeSingle();
  if (error) throw error;
  return /** @type {Conversation | null} */ (data);
}

/** @param {Supabase} supabase @param {string} userId */
export async function listConversations(supabase, userId) {
  const { data, error } = await supabase
    .from("bibbi_conversations")
    .select("id, user_id, title, vault_id, created_at, last_message_at")
    .eq("user_id", userId)
    .gte("last_message_at", liveSince())
    .order("last_message_at", { ascending: false })
    .limit(200);
  if (error) throw error;
  return /** @type {Conversation[]} */ (data ?? []);
}

/**
 * A vault the user owns, or null. bibbi only reads owned vaults in this version.
 * @param {Supabase} supabase @param {string} userId @param {string} vaultId
 * @returns {Promise<{ id: string; name: string } | null>}
 */
export async function getOwnedVault(supabase, userId, vaultId) {
  const { data, error } = await supabase
    .from("vaults")
    .select("id, name")
    .eq("id", vaultId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data ? { id: String(data.id), name: String(data.name) } : null;
}

/** @param {Supabase} supabase @param {string} userId @param {string | null} vaultId */
export async function createConversation(supabase, userId, vaultId) {
  const { data, error } = await supabase
    .from("bibbi_conversations")
    .insert({ user_id: userId, vault_id: vaultId, title: "", last_message_at: new Date().toISOString() })
    .select("id, user_id, title, vault_id, created_at, last_message_at")
    .single();
  if (error) throw error;
  return /** @type {Conversation} */ (data);
}

/** @param {Supabase} supabase @param {string} conversationId @returns {Promise<Message[]>} */
export async function listMessages(supabase, conversationId) {
  const { data, error } = await supabase
    .from("bibbi_messages")
    .select("id, conversation_id, seq, role, content, reasoning, tool_calls, tool_call_id, tool_name, usage, created_at")
    .eq("conversation_id", conversationId)
    .order("seq", { ascending: true });
  if (error) throw error;
  return /** @type {Message[]} */ (data ?? []);
}

/** @param {string} text */
const cutToolResult = (text) => (text.length > MAX_TOOL_RESULT_CHARS ? `${text.slice(0, MAX_TOOL_RESULT_CHARS)}…[truncated]` : text);

/**
 * Adds a message at the end, bumps the conversation's last_message_at, and names the conversation
 * after its first user message. A clash on seq (writes at once) is retried up to five times; a
 * second result for the same tool call throws { code: "tool_call_done" }.
 * @param {Supabase} supabase @param {string} conversationId
 * @param {Omit<Message, "id" | "conversation_id" | "seq">} message
 * @returns {Promise<Message>}
 */
export async function appendMessage(supabase, conversationId, message) {
  const row = {
    conversation_id: conversationId,
    role: message.role,
    content: message.role === "tool" ? cutToolResult(message.content ?? "") : message.content ?? "",
    reasoning: message.reasoning || null,
    tool_calls: /** @type {import('../generated/database.ts').Json} */ (message.tool_calls?.length ? message.tool_calls : null),
    tool_call_id: message.tool_call_id ?? null,
    tool_name: message.tool_name ?? null,
    usage: /** @type {import('../generated/database.ts').Json} */ (message.usage ?? null),
  };
  for (let attempt = 0; ; attempt += 1) {
    const { data: last, error: lastError } = await supabase
      .from("bibbi_messages")
      .select("seq")
      .eq("conversation_id", conversationId)
      .order("seq", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lastError) throw lastError;
    const { data, error } = await supabase
      .from("bibbi_messages")
      .insert({ ...row, seq: (last?.seq ?? 0) + 1 })
      .select("id, conversation_id, seq, role, content, reasoning, tool_calls, tool_call_id, tool_name, usage, created_at")
      .single();
    if (error?.code === "23505") {
      // The one-result-per-call index: this call's result is already stored.
      if (/one_result_per_call/.test(String(error.message))) throw Object.assign(new Error("tool call already has a result"), { code: "tool_call_done" });
      // Another write took this seq: try the next one.
      if (attempt < 5) continue;
    }
    if (error) throw error;

    /** @type {Record<string, string>} */
    const patch = { last_message_at: new Date().toISOString() };
    if (message.role === "user") {
      const { data: convo } = await supabase.from("bibbi_conversations").select("title").eq("id", conversationId).maybeSingle();
      if (convo && !convo.title) patch.title = String(message.content).replace(/\s+/g, " ").trim().slice(0, TITLE_CHARS);
    }
    const { error: bumpError } = await supabase.from("bibbi_conversations").update(patch).eq("id", conversationId);
    if (bumpError) throw bumpError;
    return /** @type {Message} */ (data);
  }
}

/** @param {Supabase} supabase @param {string} userId @param {string} conversationId */
export async function deleteConversation(supabase, userId, conversationId) {
  const { error } = await supabase.from("bibbi_conversations").delete().eq("id", conversationId).eq("user_id", userId);
  if (error) throw error;
}

/**
 * Deletes every conversation past its retention, with its messages (cascade). The daily job.
 * @param {Supabase} supabase @returns {Promise<number>} how many went
 */
export async function deleteExpiredConversations(supabase, now = new Date()) {
  const { error, count } = await supabase
    .from("bibbi_conversations")
    .delete({ count: "exact" })
    .lt("last_message_at", liveSince(now));
  if (error) throw error;
  return count ?? 0;
}
