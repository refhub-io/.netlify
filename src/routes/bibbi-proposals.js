/**
 * Deciding bibbi's proposals (refhub-io/refhub.io#447). Session only.
 *
 *   POST /api/v1/bibbi/proposals/:id/approve                       runs it, once
 *   POST /api/v1/bibbi/proposals/:id/reject
 *   POST /api/v1/bibbi/conversations/:id/proposals/approve         { proposal_ids }: approve all of a reply's
 *
 * Approving runs the change as the user, with access checked again; a change that can't be made any
 * more comes back `failed` with a reason, not as an error.
 */
import { errorResponse, json, parseJsonBody } from "../http.js";
import { getConversation } from "../bibbi/conversations.js";
import { decideProposal, publicProposal } from "../bibbi/proposals.js";

/** @typedef {import('../types.js').Supabase} Supabase */
/** @typedef {import('../types.js').Principal} Principal */
/** @typedef {import('../types.js').RequestContext} RequestContext */

export const MAX_BATCH = 20;

/** @param {{ status: number; proposal: any }} outcome @param {RequestContext} context */
function answer(outcome, context) {
  if (outcome.status === 404) return errorResponse(404, "proposal_not_found", "No such proposal", context.requestId);
  if (outcome.status === 409) return errorResponse(409, "proposal_decided", `That proposal was already ${outcome.proposal.status}`, context.requestId);
  return json(200, { data: outcome.proposal, meta: { request_id: context.requestId } });
}

/** @param {Supabase} supabase @param {Principal} principal @param {RequestContext} context @param {string} id @param {import('../bibbi/proposals.js').ProposalDeps} [deps] */
export async function handleApproveProposal(supabase, principal, context, id, deps) {
  return answer(await decideProposal({ admin: supabase, principal, id, decision: "approve", deps }), context);
}

/** @param {Supabase} supabase @param {Principal} principal @param {RequestContext} context @param {string} id */
export async function handleRejectProposal(supabase, principal, context, id) {
  return answer(await decideProposal({ admin: supabase, principal, id, decision: "reject" }), context);
}

/**
 * Approves several of a chat's proposals in order. Ones already decided are reported as they stand.
 * @param {Supabase} supabase @param {Principal} principal @param {RequestContext} context @param {string} conversationId
 * @param {import('../types.js').NetlifyEvent} event @param {import('../bibbi/proposals.js').ProposalDeps} [deps]
 */
export async function handleApproveProposals(supabase, principal, context, conversationId, event, deps) {
  const conversation = await getConversation(supabase, principal.userId, conversationId);
  if (!conversation) return errorResponse(404, "conversation_not_found", "No such chat", context.requestId);
  const parsed = parseJsonBody(event);
  if (!parsed.ok) return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  const ids = parsed.value?.proposal_ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_BATCH || !ids.every((id) => typeof id === "string" && id)) {
    return errorResponse(400, "invalid_body", `proposal_ids must be 1 to ${MAX_BATCH} proposal ids`, context.requestId);
  }
  const results = [];
  for (const id of [...new Set(/** @type {string[]} */ (ids))]) {
    const { data: row, error } = await supabase.from("bibbi_proposals").select("*").eq("id", id).eq("conversation_id", conversation.id).eq("user_id", principal.userId).maybeSingle();
    if (error) throw error;
    if (!row) continue;
    if (row.status !== "pending") { results.push(publicProposal(/** @type {any} */ (row))); continue; }
    const outcome = await decideProposal({ admin: supabase, principal, id, decision: "approve", deps });
    if (outcome.proposal) results.push(outcome.proposal);
  }
  return json(200, { data: results, meta: { request_id: context.requestId } });
}
