// Schemas for bibbi, refhub's research assistant: settings, models, chats and proposals
// (refhub-io/.netlify#101). The model calls themselves go through the bibbi-turn function.
import { body, envelope, id, params, stringOrNull, uuid } from "./common.js";

const CHAT_PROVIDERS = ["openai", "mistral", "deepseek", "gemini", "custom"];
const conversationParams = params({ conversationId: "invalid_conversation_id" });
const proposalParams = params({ proposalId: "invalid_proposal_id" });
const settings = { type: ["object", "null"], properties: { provider: { type: "string" }, model: { type: "string" }, reasoning_effort: stringOrNull } };
const conversation = { type: "object", properties: { id, title: stringOrNull, vault_id: { anyOf: [id, { type: "null" }] }, created_at: stringOrNull, updated_at: stringOrNull }, required: ["id"] };
const proposal = { type: "object", properties: { id, status: { type: "string" } }, required: ["id"] };

/** GET /bibbi/settings */
export const getSettings = {
  summary: "Your bibbi settings: provider, model and reasoning effort",
  output: { 200: envelope(settings) },
};

/** PUT /bibbi/settings */
export const putSettings = {
  summary: "Choose bibbi's provider, model and reasoning effort",
  input: {
    body: body({
      provider: { type: "string", enum: CHAT_PROVIDERS, "x-error-code": "invalid_body" },
      model: { type: "string", pattern: "^[A-Za-z0-9._:/-]{1,100}$", "x-error-code": "invalid_body", description: "the provider's model id" },
      reasoning_effort: { type: ["string", "null"], "x-error-code": "invalid_body", description: "one the provider documents; checked with a small request" },
    }, ["provider", "model"]),
  },
  output: { 200: envelope(settings) },
};

/** GET /bibbi/models */
export const listModels = {
  summary: "The models your key reaches at a provider",
  input: { query: { type: "object", properties: { provider: { type: "string", enum: CHAT_PROVIDERS, "x-error-code": "invalid_query" } }, required: ["provider"] } },
  output: { 200: envelope({ type: "array" }) },
};

/** GET /bibbi/conversations */
export const listConversations = {
  summary: "List your bibbi chats, newest first",
  output: { 200: envelope({ type: "array", items: conversation }) },
};

/** POST /bibbi/conversations */
export const createConversation = {
  summary: "Start a bibbi chat, about a vault or none",
  input: { body: body({ vault_id: { anyOf: [uuid, { type: "null" }], "x-error-code": "invalid_body", description: "the vault the chat is about" }, title: { type: ["string", "null"], maxLength: 120, "x-error-code": "invalid_title", description: "1 to 120 characters; the first message names it when left out" } }) },
  output: { 201: envelope(conversation) },
};

/** GET /bibbi/conversations/:conversationId */
export const getConversation = {
  summary: "A bibbi chat with its messages",
  input: { params: conversationParams },
  output: { 200: envelope({ type: "object" }) },
};

/** PATCH /bibbi/conversations/:conversationId */
export const renameConversation = {
  summary: "Rename a bibbi chat",
  input: { params: conversationParams, body: body({ title: { type: "string", "x-error-code": "invalid_title" } }, ["title"]) },
  output: { 200: envelope(conversation) },
};

/** DELETE /bibbi/conversations/:conversationId */
export const deleteConversation = {
  summary: "Delete a bibbi chat",
  input: { params: conversationParams },
  output: { 200: envelope({ type: "object" }) },
};

/** GET /bibbi/conversations/:conversationId/export */
export const exportConversation = {
  summary: "Export a bibbi chat as Markdown or JSON",
  input: { params: conversationParams, query: { type: "object", properties: { format: { type: "string", enum: ["markdown", "json"], "x-error-code": "invalid_query", description: "markdown when left out" } } } },
  output: { 200: { content: { "text/markdown": { schema: { type: "string" } }, "application/json": { schema: { type: "object" } } } } },
};

/** POST /bibbi/proposals/:proposalId/approve */
export const approveProposal = {
  summary: "Approve a change bibbi proposed; it's made as you",
  input: { params: proposalParams, body: body({}) },
  output: { 200: envelope(proposal) },
};

/** POST /bibbi/proposals/:proposalId/reject */
export const rejectProposal = {
  summary: "Reject a change bibbi proposed",
  input: { params: proposalParams, body: body({}) },
  output: { 200: envelope(proposal) },
};

/** POST /bibbi/conversations/:conversationId/proposals/approve */
export const approveProposals = {
  summary: "Approve several of a chat's proposals at once",
  input: { params: conversationParams, body: body({ proposal_ids: { type: "array", items: { type: "string" }, minItems: 1, "x-error-code": "invalid_body" } }, ["proposal_ids"]) },
  output: { 200: envelope({ type: "array", items: proposal }) },
};

/** POST /bibbi/conversations/:conversationId/tool-calls/:callId */
export const runToolCall = {
  summary: "Run one of bibbi's read tool calls and keep its result",
  input: {
    params: {
      ...params({ conversationId: "invalid_conversation_id" }),
      properties: {
        ...params({ conversationId: "invalid_conversation_id" }).properties,
        // The model's own id for the call (call_…, chatcmpl-tool-…, toolu_…), not a uuid; an unknown one is 404 tool_call_not_found.
        callId: { type: "string", minLength: 1, maxLength: 200, "x-error-code": "invalid_tool_call_id", description: "the tool call's id, as the model gave it" },
      },
      required: ["conversationId", "callId"],
    },
    body: body({}),
  },
  output: { 200: envelope({ type: "object" }) },
};
