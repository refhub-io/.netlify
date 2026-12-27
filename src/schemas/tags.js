// Schemas for the tag routes (refhub-io/.netlify#101).
import { body, deleted, envelope, id, params, readOnly, uuid, vaultIdParams } from "./common.js";

export const tag = {
  type: "object",
  properties: {
    id,
    vault_id: { anyOf: [id, { type: "null" }] },
    user_id: { anyOf: [id, { type: "null" }], description: "who made it" },
    name: { type: "string" },
    color: { type: ["string", "null"] },
    parent_id: { anyOf: [id, { type: "null" }] },
    depth: { type: ["integer", "null"] },
    created_at: { type: "string" },
  },
  required: ["id", "name"],
};

const tagParams = params({ vaultId: "invalid_vault_id", tagId: "invalid_tag_id" });
const name = { type: "string", pattern: "\\S", "x-error-code": "invalid_body", description: "the tag's name; must not be blank" };
const color = { type: ["string", "null"], description: "a colour such as #6366f1; the default colour when left out or null" };
const parentId = { anyOf: [uuid, { type: "null" }], "x-error-code": "invalid_body", description: "the parent tag, for a nested tag" };
const attachBody = body({
  item_id: { ...uuid, "x-error-code": "invalid_body", description: "the paper (its id in this vault)" },
  tag_ids: { type: "array", items: uuid, minItems: 1, "x-error-code": "invalid_body", description: "tags of this vault" },
}, ["item_id", "tag_ids"]);
const attached = envelope({ type: "object", properties: { item_id: id, tag_ids: { type: "array", items: id } }, required: ["item_id", "tag_ids"] });

/** GET /vaults/:vaultId/tags */
export const listTags = {
  summary: "List a vault's tags",
  input: { params: vaultIdParams },
  output: { 200: envelope({ type: "array", items: tag }) },
};

/** POST /vaults/:vaultId/tags */
export const createTag = {
  summary: "Create a tag in a vault",
  input: { params: vaultIdParams, body: body({ name, color, parent_id: parentId }, ["name"]) },
  output: { 201: envelope(tag) },
};

/** PATCH /vaults/:vaultId/tags/:tagId */
export const updateTag = {
  summary: "Rename a tag, or change its colour or parent",
  input: { params: tagParams, body: body({ name, color, parent_id: parentId, ...readOnly(["id", "vault_id", "user_id", "depth", "created_at"]) }) },
  output: { 200: envelope(tag) },
};

/** DELETE /vaults/:vaultId/tags/:tagId */
export const deleteTag = {
  summary: "Delete a tag",
  input: { params: tagParams },
  output: { 200: deleted },
};

/** POST /vaults/:vaultId/tags/attach */
export const attachTags = {
  summary: "Add tags to a paper (tags it already has are kept)",
  input: { params: vaultIdParams, body: attachBody },
  output: { 200: attached },
};

/** POST /vaults/:vaultId/tags/detach */
export const detachTags = {
  summary: "Remove tags from a paper (tags it doesn't have are ignored)",
  input: { params: vaultIdParams, body: attachBody },
  output: { 200: attached },
};

/** POST /vaults/:vaultId/tags/apply */
export const applyTags = {
  summary: "Add and remove tags across up to 50 papers in one go: tags to add by id or name (a name the vault lacks is created), all or nothing",
  input: {
    params: vaultIdParams,
    body: body({
      item_ids: { type: "array", items: uuid, minItems: 1, maxItems: 50, uniqueItems: true, "x-error-code": "invalid_body", description: "the papers (their ids in this vault)" },
      add: { type: "array", items: uuid, maxItems: 10, "x-error-code": "invalid_body", description: "tags of this vault to add" },
      add_names: { type: "array", items: { type: "string", pattern: "\\S" }, maxItems: 10, "x-error-code": "invalid_body", description: "tags to add by name: matched in any case; one the vault lacks is created" },
      remove: { type: "array", items: uuid, maxItems: 10, "x-error-code": "invalid_body", description: "tags to remove" },
    }, ["item_ids"]),
  },
  output: {
    200: envelope({
      type: "object",
      properties: {
        item_ids: { type: "array", items: id },
        added_tag_ids: { type: "array", items: id },
        removed_tag_ids: { type: "array", items: id },
        created: { type: "array", items: { type: "object", properties: { id, name: { type: "string" } }, required: ["id", "name"] } },
        links_added: { type: "integer" },
        links_removed: { type: "integer" },
      },
      required: ["item_ids", "added_tag_ids", "removed_tag_ids", "created", "links_added", "links_removed"],
    }),
  },
};
