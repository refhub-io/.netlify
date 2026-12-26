/**
 * bibbi's conversations (refhub-io/refhub.io#447). Session only; another user's conversation and an
 * expired one (7 days after the last message) are both 404 conversation_not_found.
 *
 *   GET    /api/v1/bibbi/conversations                      the user's live conversations, newest first
 *   POST   /api/v1/bibbi/conversations                      { vault_id? }: a new one, about a vault bibbi may read (owned, or shared and allowed)
 *   GET    /api/v1/bibbi/conversations/:id                  { conversation, messages }
 *   DELETE /api/v1/bibbi/conversations/:id
 *   PATCH  /api/v1/bibbi/conversations/:id                  rename: { title } (1–120 characters)
 *   GET    /api/v1/bibbi/conversations/:id/export?format=   markdown | json, as a download
 */
import { listProposals } from "../bibbi/proposals.js";
import { errorResponse, json, parseJsonBody } from "../http.js";
import {
  createConversation,
  deleteConversation,
  renameConversation,
  getConversation,
  getReadableVault,
  listReadableVaultIds,
  listConversations,
  listMessages,
  publicConversation,
} from "../bibbi/conversations.js";
import { citedItemIds, conversationToMarkdown, exportFileStem } from "../bibbi/exportConversation.js";

/** @typedef {import('../types.js').Supabase} Supabase */
/** @typedef {import('../types.js').Principal} Principal */
/** @typedef {import('../types.js').RequestContext} RequestContext */

/** @param {RequestContext} context */
const notFound = (context) => errorResponse(404, "conversation_not_found", "No such chat (chats are deleted 7 days after their last message)", context.requestId);

/** @param {Supabase} supabase @param {Principal} principal @param {RequestContext} context */
export async function handleListConversations(supabase, principal, context) {
  const rows = await listConversations(supabase, principal.userId);
  return json(200, { data: rows.map(publicConversation), meta: { request_id: context.requestId } });
}

/** @param {Supabase} supabase @param {Principal} principal @param {RequestContext} context @param {import('../types.js').NetlifyEvent} event */
export async function handleCreateConversation(supabase, principal, context, event) {
  const parsed = parseJsonBody(event);
  if (!parsed.ok) return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  const vaultId = parsed.value?.vault_id ?? null;
  if (vaultId !== null && typeof vaultId !== "string") return errorResponse(400, "invalid_body", "vault_id must be a vault id or null", context.requestId);
  if (vaultId && !(await getReadableVault(supabase, principal.userId, vaultId))) {
    return errorResponse(404, "vault_not_found", "bibbi can only be about a vault you own or one shared with you that allows bibbi", context.requestId);
  }
  // A title can be given now too, by rename's rules (refhub-io/.netlify#101); without one, the first message names it.
  let title = "";
  if (parsed.value?.title !== undefined && parsed.value?.title !== null) {
    title = typeof parsed.value.title === "string" ? parsed.value.title.replace(/\s+/g, " ").trim() : "";
    if (!title || title.length > RENAME_TITLE_CHARS) {
      return errorResponse(400, "invalid_title", `title must be text of 1 to ${RENAME_TITLE_CHARS} characters`, context.requestId);
    }
  }
  const row = await createConversation(supabase, principal.userId, vaultId, title);
  return json(201, { data: publicConversation(row), meta: { request_id: context.requestId } });
}

/** @param {Supabase} supabase @param {Principal} principal @param {RequestContext} context @param {string} id */
export async function handleGetConversation(supabase, principal, context, id) {
  const row = await getConversation(supabase, principal.userId, id);
  if (!row) return notFound(context);
  const [messages, proposals] = await Promise.all([listMessages(supabase, row.id), listProposals(supabase, principal.userId, row.id)]);
  return json(200, { data: { conversation: publicConversation(row), messages, proposals }, meta: { request_id: context.requestId } });
}

/** The longest name a user may give a chat. */
export const RENAME_TITLE_CHARS = 120;

/** @param {Supabase} supabase @param {Principal} principal @param {RequestContext} context @param {string} id @param {import('../types.js').NetlifyEvent} event */
export async function handleRenameConversation(supabase, principal, context, id, event) {
  const parsed = parseJsonBody(event);
  if (!parsed.ok) return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  const raw = parsed.value?.title;
  const title = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!title || title.length > RENAME_TITLE_CHARS) {
    return errorResponse(400, "invalid_title", `title must be text of 1 to ${RENAME_TITLE_CHARS} characters`, context.requestId);
  }
  const row = await getConversation(supabase, principal.userId, id);
  if (!row) return notFound(context);
  const renamed = await renameConversation(supabase, principal.userId, row.id, title);
  if (!renamed) return notFound(context);
  return json(200, { data: publicConversation(renamed), meta: { request_id: context.requestId } });
}

/** @param {Supabase} supabase @param {Principal} principal @param {RequestContext} context @param {string} id */
export async function handleDeleteConversation(supabase, principal, context, id) {
  const row = await getConversation(supabase, principal.userId, id);
  if (!row) return notFound(context);
  await deleteConversation(supabase, principal.userId, row.id);
  return json(200, { data: { id: row.id, deleted: true }, meta: { request_id: context.requestId } });
}

/**
 * Titles of cited papers in vaults bibbi may read for the user.
 * @param {Supabase} supabase @param {string} userId @param {string[]} ids
 */
async function citedTitles(supabase, userId, ids) {
  /** @type {Map<string, string>} */
  const titles = new Map();
  if (!ids.length) return titles;
  const readable = await listReadableVaultIds(supabase, userId);
  if (!readable.length) return titles;
  const { data, error } = await supabase.from("vault_publications").select("id, title, vault_id").in("id", [...new Set(ids)]).in("vault_id", readable);
  if (error) throw error;
  for (const row of data ?? []) titles.set(row.id, row.title);
  return titles;
}

/**
 * @param {Supabase} supabase @param {Principal} principal @param {RequestContext} context @param {string} id
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleExportConversation(supabase, principal, context, id, event) {
  const format = event.queryStringParameters?.format ?? "markdown";
  if (format !== "markdown" && format !== "json") return errorResponse(400, "invalid_query", "format must be markdown or json", context.requestId);
  const row = await getConversation(supabase, principal.userId, id);
  if (!row) return notFound(context);
  const messages = await listMessages(supabase, row.id);
  const stem = exportFileStem(row.title);
  if (format === "json") {
    return {
      statusCode: 200,
      headers: { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="${stem}.json"`, "cache-control": "no-store" },
      body: JSON.stringify({ conversation: publicConversation(row), messages, proposals: await listProposals(supabase, principal.userId, row.id) }, null, 2),
    };
  }
  const titles = await citedTitles(supabase, principal.userId, messages.flatMap((m) => (m.role === "assistant" ? citedItemIds(m.content) : [])));
  return {
    statusCode: 200,
    headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename="${stem}.md"`, "cache-control": "no-store" },
    body: conversationToMarkdown(row, messages, titles),
  };
}
