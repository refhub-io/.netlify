/**
 * Runs one tool call bibbi made (refhub-io/refhub.io#447). Session only.
 *
 *   POST /api/v1/bibbi/conversations/:id/tool-calls/:callId
 *
 * Only a call in the conversation's last assistant message runs, and only once: the browser can't
 * invent calls or replay them. The result is stored as a tool message for the next turn.
 */
import { errorResponse, json } from "../http.js";
import { appendMessage, getConversation, listMessages } from "../bibbi/conversations.js";
import { runTool } from "../bibbi/runTool.js";

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} conversationId
 * @param {string} callId
 * @param {import('../bibbi/runTool.js').ToolDeps} [deps]
 */
export async function handleRunToolCall(supabase, principal, context, conversationId, callId, deps) {
  const conversation = await getConversation(supabase, principal.userId, conversationId);
  if (!conversation) return errorResponse(404, "conversation_not_found", "No such chat", context.requestId);
  const messages = await listMessages(supabase, conversation.id);
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const call = lastAssistant?.tool_calls?.find((c) => c.id === callId);
  if (!call) return errorResponse(404, "tool_call_not_found", "bibbi didn't ask for that tool call", context.requestId);
  if (messages.some((m) => m.role === "tool" && m.tool_call_id === callId)) {
    return errorResponse(409, "tool_call_done", "That tool call has already run", context.requestId);
  }
  const outcome = await runTool({ admin: supabase, principal, call, conversationId: conversation.id, deps });
  try {
    await appendMessage(supabase, conversation.id, { role: "tool", content: JSON.stringify(outcome.result), tool_call_id: call.id, tool_name: call.name });
  } catch (caught) {
    // Two requests for the same call at once: the other stored its result first.
    if (/** @type {{ code?: string }} */ (caught)?.code === "tool_call_done") {
      return errorResponse(409, "tool_call_done", "That tool call has already run", context.requestId);
    }
    throw caught;
  }
  return json(200, { data: { tool_call_id: call.id, name: call.name, ok: outcome.ok, summary: outcome.summary, ...(outcome.proposal ? { proposal: outcome.proposal } : {}) }, meta: { request_id: context.requestId } });
}
