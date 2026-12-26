// Schemas for the tag routes (refhub-io/.netlify#101).
import { envelope, id, uuid, vaultIdParams } from "./common.js";

const tag = {
  type: "object",
  properties: {
    id,
    name: { type: "string" },
    color: { type: ["string", "null"] },
    parent_id: { anyOf: [id, { type: "null" }] },
    depth: { type: ["integer", "null"] },
    created_at: { type: "string" },
  },
  required: ["id", "name"],
};

/** GET /vaults/:vaultId/tags */
export const listTags = {
  summary: "List a vault's tags",
  input: { params: vaultIdParams },
  output: { 200: envelope({ type: "array", items: tag }) },
};

/** POST /vaults/:vaultId/tags */
export const createTag = {
  summary: "Create a tag in a vault",
  input: {
    params: vaultIdParams,
    body: {
      type: "object",
      properties: {
        name: { type: "string", pattern: "\\S", "x-error-code": "invalid_body", description: "the tag's name; must not be blank" },
        color: { type: ["string", "null"], description: "a colour such as #6366f1; the default colour when left out" },
        parent_id: { anyOf: [uuid, { type: "null" }], description: "the parent tag, for a nested tag" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  output: { 201: envelope(tag) },
};
