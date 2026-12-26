// Schemas for the vault routes (refhub-io/.netlify#101).
import { body, deleted, envelope, id, params, readOnly, stringOrNull, vaultIdParams } from "./common.js";

const VISIBILITIES = ["private", "protected", "public"];
const ROLES = ["viewer", "editor"];

export const vault = {
  type: "object",
  properties: {
    id,
    user_id: id,
    name: { type: "string" },
    description: stringOrNull,
    color: stringOrNull,
    public_slug: stringOrNull,
    category: stringOrNull,
    abstract: stringOrNull,
    created_at: { type: "string" },
    updated_at: stringOrNull,
    visibility: { type: "string", enum: VISIBILITIES },
    archived_at: stringOrNull,
    bibbi_allowed: { type: ["boolean", "null"] },
  },
  required: ["id", "name", "visibility"],
};

export const share = {
  type: "object",
  properties: {
    id,
    vault_id: { anyOf: [id, { type: "null" }] },
    shared_with_email: stringOrNull,
    shared_with_user_id: { anyOf: [id, { type: "null" }] },
    shared_with_name: stringOrNull,
    role: { type: "string", enum: ROLES },
    shared_by: { anyOf: [id, { type: "null" }], description: "who shared it" },
    created_at: { type: "string" },
  },
  required: ["id"],
};

const shareParams = params({ vaultId: "invalid_vault_id", shareId: "invalid_share_id" });
const name = { type: "string", pattern: "\\S", "x-error-code": "invalid_body", description: "the vault's name; must not be blank" };
const slug = { type: ["string", "null"], "x-error-code": "invalid_body", description: "its public address, refhub.io/public/<slug>; required for public" };
const visibility = { type: "string", enum: VISIBILITIES, "x-error-code": "invalid_body" };
/** public needs a public_slug (the handler checks it too). */
const slugWhenPublic = { if: { properties: { visibility: { const: "public" } }, required: ["visibility"] }, then: { required: ["public_slug"], properties: { public_slug: { type: "string", minLength: 1, "x-error-code": "invalid_body" } } } };
const role = { type: "string", enum: ROLES, "x-error-code": "invalid_body" };

/** GET /vaults */
export const listVaults = {
  summary: "List the vaults this key can reach: yours and those shared with you",
  output: { 200: envelope({ type: "array", items: { ...vault, properties: { ...vault.properties, permission: { type: "string" }, item_count: { type: "integer" } } } }) },
};

/** POST /vaults */
export const createVault = {
  summary: "Create a vault",
  input: {
    body: {
      ...body({
        name,
        description: { type: ["string", "null"], description: "a line about the vault" },
        color: { type: ["string", "null"], description: "a colour such as #6366f1" },
        visibility: { ...visibility, description: "private when left out" },
        public_slug: slug,
        category: { type: ["string", "null"], description: "its codex category" },
        abstract: { type: ["string", "null"], description: "a longer description, shown in the codex" },
        bibbi_allowed: { type: "boolean", "x-error-code": "invalid_body", description: "let people it's shared with use bibbi in it; off when left out" },
      }, ["name"]),
      ...slugWhenPublic,
    },
  },
  output: { 201: envelope(vault) },
};

/** GET /vaults/:vaultId */
export const readVault = {
  summary: "Read a vault with its papers, tags, tag assignments and relations",
  input: { params: vaultIdParams },
  output: {
    200: envelope({
      type: "object",
      properties: {
        vault,
        permission: { type: "string" },
        publications: { type: "array", items: { type: "object" } },
        tags: { type: "array", items: { type: "object" } },
        publication_tags: { type: "array", items: { type: "object" } },
        publication_relations: { type: "array", items: { type: "object" } },
      },
      required: ["vault", "permission"],
    }),
  },
};

/** PATCH /vaults/:vaultId */
export const updateVault = {
  summary: "Change a vault's name, description, colour, category, abstract, visibility or bibbi setting",
  input: {
    params: vaultIdParams,
    body: { ...body({
      name,
      description: stringOrNull,
      color: stringOrNull,
      category: { type: ["string", "null"], description: "its codex category" },
      abstract: { type: ["string", "null"], description: "a longer description, shown in the codex" },
      visibility: { ...visibility, description: "as on the visibility route: public needs public_slug, private clears it" },
      public_slug: slug,
      bibbi_allowed: { type: "boolean", "x-error-code": "invalid_body", description: "let people it's shared with use bibbi in it" },
      ...readOnly(["id", "user_id", "created_at", "updated_at", "archived_at", "permission", "item_count"]),
    }), ...slugWhenPublic },
  },
  output: { 200: envelope(vault) },
};

/** DELETE /vaults/:vaultId */
export const deleteVault = {
  summary: "Delete a vault and everything in it",
  input: { params: vaultIdParams },
  output: { 200: deleted },
};

/** POST /vaults/:vaultId/archive */
export const archiveVault = {
  summary: "Archive a vault: it becomes read-only, for good",
  input: { params: vaultIdParams },
  noBody: "takes no body",
  output: { 200: envelope(vault) },
};

/** PATCH /vaults/:vaultId/visibility */
export const updateVisibility = {
  summary: "Make a vault private, protected or public",
  input: { params: vaultIdParams, body: { ...body({ visibility, public_slug: slug }, ["visibility"]), ...slugWhenPublic } },
  output: { 200: envelope(vault) },
};

/** GET /vaults/:vaultId/shares */
export const listShares = {
  summary: "List the people a vault is shared with",
  input: { params: vaultIdParams },
  output: { 200: envelope({ type: "array", items: share }) },
};

/** POST /vaults/:vaultId/shares */
export const createShare = {
  summary: "Share a vault with someone, by email",
  input: {
    params: vaultIdParams,
    body: body({
      email: { type: "string", pattern: "\\S", "x-error-code": "invalid_body", description: "their email address" },
      role: { ...role, description: "viewer when left out" },
      name: { type: ["string", "null"], description: "a name to show for them" },
    }, ["email"]),
  },
  output: { 201: envelope(share) },
};

/** PATCH /vaults/:vaultId/shares/:shareId */
export const updateShare = {
  summary: "Change a collaborator's role or the name shown for them",
  input: { params: shareParams, body: { ...body({ role, name: { type: ["string", "null"], description: "the name shown for them" }, ...readOnly(["id", "vault_id", "shared_with_email", "shared_with_user_id", "shared_with_name", "shared_by", "created_at"]) }), "x-error-code": "invalid_body", anyOf: [{ required: ["role"] }, { required: ["name"] }] } },
  output: { 200: envelope(share) },
};

/** DELETE /vaults/:vaultId/shares/:shareId */
export const deleteShare = {
  summary: "Stop sharing a vault with someone",
  input: { params: shareParams },
  output: { 200: deleted },
};
