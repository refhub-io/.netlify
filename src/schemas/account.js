// Schemas for a signed-in user's account routes: refhub API keys and their own provider keys
// (refhub-io/.netlify#101).
import { body, deleted, envelope, id, params, readOnly, stringOrNull, uuid } from "./common.js";
import { API_SCOPES } from "../auth.js";

export const apiKey = {
  type: "object",
  properties: {
    id,
    owner_user_id: { anyOf: [id, { type: "null" }] },
    created_by: { anyOf: [id, { type: "null" }] },
    label: { type: "string" },
    description: stringOrNull,
    key_prefix: { type: "string" },
    scopes: { type: "array", items: { type: "string" } },
    expires_at: stringOrNull,
    revoked_at: stringOrNull,
    last_used_at: stringOrNull,
    created_at: stringOrNull,
    vault_ids: { type: "array", items: id, description: "the vaults it's limited to; empty for every vault" },
    oauth_client_id: { ...stringOrNull, description: "the chat app this key was made for when someone approved it (a connected app); null for an ordinary key" },
  },
  required: ["id"],
};
const keyParams = params({ keyId: "invalid_key_id" });

/** GET /keys */
export const listApiKeys = {
  summary: "List your refhub API keys (their prefixes, never the secrets)",
  output: { 200: envelope({ type: "array", items: apiKey }) },
};

/** POST /keys */
export const createApiKey = {
  summary: "Create a refhub API key; its secret is shown once",
  input: {
    body: body({
      label: { type: "string", pattern: "\\S", "x-error-code": "invalid_label", description: "what the key is for" },
      description: { type: ["string", "null"], "x-error-code": "invalid_description" },
      scopes: { type: "array", items: { type: "string", enum: Object.values(API_SCOPES) }, "x-error-code": "invalid_scopes", description: "vaults:read is always included" },
      expires_at: { type: ["string", "null"], "x-error-code": "invalid_expires_at", description: "an ISO-8601 time; never when left out" },
      vault_ids: { type: ["array", "null"], items: { ...uuid, "x-error-code": "invalid_vault_ids" }, "x-error-code": "invalid_vault_ids", description: "limit the key to these vaults; all yours when left out" },
    }, ["label"]),
  },
  output: {
    201: {
      ...envelope(apiKey),
      properties: { ...envelope(apiKey).properties, secret: { type: "string", description: "the key itself, shown only now (beside data, not in it)" } },
      required: ["data", "meta", "secret"],
    },
  },
};

/** A key's scopes, expiry and vault limits never change: a different value answers immutable_field; the same one is fine. */
const immutable = (/** @type {string} */ what, /** @type {object} */ shape) => ({ ...shape, description: `${what}: may be sent back as it is, but a different value answers 400 immutable_field — make a new key` });

/** PATCH /keys/:keyId */
export const updateApiKey = {
  summary: "Rename a refhub API key or change its description",
  input: {
    params: keyParams,
    body: body({
      label: { type: "string", pattern: "\\S", "x-error-code": "invalid_label" },
      description: { type: ["string", "null"], "x-error-code": "invalid_description" },
      scopes: immutable("its scopes", { type: "array", items: { type: "string" } }),
      expires_at: immutable("its expiry", stringOrNull),
      vault_ids: immutable("its vault limits", { type: "array", items: { ...uuid, "x-error-code": "invalid_vault_ids" }, "x-error-code": "invalid_vault_ids" }),
      ...readOnly(["id", "owner_user_id", "created_by", "key_prefix", "created_at", "last_used_at", "revoked_at", "oauth_client_id"]),
    }),
  },
  output: { 200: envelope(apiKey) },
};

/** DELETE /keys/:keyId */
export const deleteApiKey = {
  summary: "Delete a refhub API key",
  input: { params: keyParams },
  output: { 200: deleted },
};

/** POST /keys/:keyId/revoke */
export const revokeApiKey = {
  summary: "Revoke a refhub API key: it stops working, its history stays",
  input: { params: keyParams },
  noBody: "takes no body",
  output: { 200: envelope(apiKey) },
};

const provider = { type: "string", description: "semantic_scholar, openalex, openai, mistral, deepseek, gemini or custom; another answers 404 unknown_provider" };
const providerParams = { type: "object", properties: { provider }, required: ["provider"] };

/** GET /provider-keys */
export const listProviderKeys = {
  summary: "List your own keys for outside providers (their last four characters only)",
  output: { 200: envelope({ type: "object" }) },
};

/** POST /provider-keys/:provider */
export const setProviderKey = {
  summary: "Save your own key for an outside provider; it's checked first",
  input: {
    params: providerParams,
    body: body({
      api_key: { type: "string", "x-error-code": "invalid_body", description: "the provider's key; optional for a custom endpoint" },
      base_url: { type: "string", "x-error-code": "invalid_base_url", description: "custom only: a public https address" },
    }),
  },
  output: { 200: envelope({ type: "object" }) },
};

/** DELETE /provider-keys/:provider */
export const deleteProviderKey = {
  summary: "Delete your key for an outside provider",
  input: { params: providerParams },
  output: { 200: envelope({ type: "object" }) },
};
