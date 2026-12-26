// Schemas for the inbox: papers captured to file later (refhub-io/.netlify#101).
import { body, deleted, envelope, id, params, stringOrNull, uuid } from "./common.js";
import { paper } from "./papers.js";

export const inboxItem = {
  type: "object",
  properties: {
    id,
    status: { type: "string", description: "pending, accepted, rejected or merged" },
    source_type: { type: "string" },
    source_ref: stringOrNull,
    parsed_fields: { type: ["object", "null"] },
    suggested_vault_id: { anyOf: [id, { type: "null" }] },
    suggested_tag_ids: { type: ["array", "null"] },
    duplicate_of_publication_id: { anyOf: [id, { type: "null" }] },
    duplicate_of_vault_publication_id: { anyOf: [id, { type: "null" }] },
    filed_publication_id: { anyOf: [id, { type: "null" }], description: "the paper it became, once accepted or merged" },
    filed_vault_publication_id: { anyOf: [id, { type: "null" }] },
    sort_order: { type: ["number", "null"] },
    user_id: { anyOf: [id, { type: "null" }] },
    created_at: stringOrNull,
    updated_at: stringOrNull,
  },
  required: ["id"],
};
const inboxParams = params({ itemId: "invalid_inbox_item_id" });
const paging = {
  page: { type: "integer", minimum: 1, "x-error-code": "invalid_query" },
  per_page: { type: "integer", minimum: 1, "x-error-code": "invalid_query", description: "capped at 200" },
  limit: { type: "integer", minimum: 1, "x-error-code": "invalid_query", deprecated: true, description: "use per_page" },
};

/** GET /inbox */
export const listInbox = {
  summary: "List your inbox's pending papers, oldest first",
  input: { query: { type: "object", properties: paging } },
  output: { 200: envelope({ type: "array", items: inboxItem }) },
};

/** POST /inbox */
export const captureInbox = {
  summary: "Capture papers into your inbox by DOI, BibTeX or a title",
  input: {
    body: body({
      source_type: { type: "string", enum: ["doi", "bibtex", "manual"], "x-error-code": "invalid_body", description: "doi and bibtex need source_ref; manual needs parsed_fields.title" },
      source_ref: { type: "string", "x-error-code": "invalid_body", description: "the DOI, or the BibTeX text" },
      parsed_fields: { type: "object", "x-error-code": "invalid_body", description: "paper fields you already know; manual needs a title" },
    }, ["source_type"]),
  },
  output: { 201: envelope({ anyOf: [inboxItem, { type: "array", items: inboxItem }] }) },
};

/** POST /inbox/:itemId/accept */
export const acceptInbox = {
  summary: "File an inbox paper into a vault",
  input: {
    params: inboxParams,
    body: body({
      vault_id: { ...uuid, "x-error-code": "invalid_body", description: "a vault you can edit" },
      tag_ids: { type: ["array", "null"], items: uuid, "x-error-code": "invalid_body", description: "tags of that vault" },
    }, ["vault_id"]),
  },
  output: { 200: envelope({ type: "object", properties: { vault_publication_id: id, publication_id: id, item: { anyOf: [paper, { type: "null" }], description: "the filed paper, complete" } }, required: ["vault_publication_id", "item"] }) },
};

/** POST /inbox/:itemId/reject */
export const rejectInbox = {
  summary: "Discard an inbox paper",
  input: { params: inboxParams },
  noBody: "takes no body",
  output: { 200: envelope(inboxItem) },
};

/** POST /inbox/:itemId/merge */
export const mergeInbox = {
  summary: "File an inbox paper as the duplicate it matched",
  input: { params: inboxParams },
  noBody: "takes no body",
  output: { 200: envelope(inboxItem) },
};

/** POST /inbox/:itemId/postpone */
export const postponeInbox = {
  summary: "Move an inbox paper to the end of the queue",
  input: { params: inboxParams },
  noBody: "takes no body",
  output: { 200: envelope(inboxItem) },
};

/** DELETE /inbox/:itemId */
export const deleteInbox = {
  summary: "Delete an inbox paper",
  input: { params: inboxParams },
  output: { 200: deleted },
};
