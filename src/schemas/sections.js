// Schemas for a vault's curated sections (refhub-io/.netlify#101).
import { body, deleted, envelope, id, params, readOnly, uuid, vaultIdParams } from "./common.js";

export const section = {
  type: "object",
  properties: {
    id,
    vault_id: id,
    name: { type: "string" },
    description: { type: ["string", "null"] },
    position: { type: ["integer", "null"] },
    created_at: { type: "string" },
    updated_at: { type: ["string", "null"] },
  },
  required: ["id", "name"],
};

const sectionParams = params({ vaultId: "invalid_vault_id", sectionId: "invalid_section_id" });
const name = { type: "string", pattern: "\\S", "x-error-code": "invalid_body", description: "the section's name; must not be blank" };
const description = { type: ["string", "null"], description: "a line about the section" };
const position = { type: "integer", "x-error-code": "invalid_body", description: "its place among the vault's sections" };

/** GET /vaults/:vaultId/sections */
export const listSections = {
  summary: "List a vault's sections, in order",
  input: { params: vaultIdParams },
  output: { 200: envelope({ type: "array", items: section }) },
};

/** POST /vaults/:vaultId/sections */
export const createSection = {
  summary: "Create a section in a vault",
  input: { params: vaultIdParams, body: body({ name, description, position }, ["name"]) },
  output: { 201: envelope(section) },
};

/** PATCH /vaults/:vaultId/sections/:sectionId */
export const updateSection = {
  summary: "Change a section's name, description or position",
  input: { params: sectionParams, body: body({ name, description, position, ...readOnly(["id", "vault_id", "created_at", "updated_at"]) }) },
  output: { 200: envelope(section) },
};

/** DELETE /vaults/:vaultId/sections/:sectionId */
export const deleteSection = {
  summary: "Delete a section (its papers stay in the vault)",
  input: { params: sectionParams },
  output: { 200: deleted },
};

/** POST /vaults/:vaultId/sections/arrange */
export const arrangeSections = {
  summary: "Arrange a vault's sections in one go (owner only): make, rename, order and fill them, and remove some; all or nothing",
  input: {
    params: vaultIdParams,
    body: body({
      sections: {
        type: "array",
        maxItems: 12,
        "x-error-code": "invalid_body",
        description: "sections in their new order; sections left out keep their order after these. May be left out when only removing",
        items: {
          type: "object",
          properties: {
            section_id: { ...uuid, description: "a section of this vault; leave out to make one" },
            name,
            description,
            item_ids: { type: "array", items: uuid, description: "papers filed here in this order (the section's others leave it); leave out to keep its papers" },
          },
          required: ["name"],
          additionalProperties: false,
        },
      },
      remove_section_ids: { type: "array", items: uuid, "x-error-code": "invalid_body", description: "sections to delete (their papers leave them)" },
    }),
  },
  output: {
    200: envelope({
      type: "object",
      properties: { section_ids: { type: "array", items: id }, placed: { type: "integer" }, emptied: { type: "integer" }, removed: { type: "integer" } },
      required: ["section_ids", "placed", "emptied", "removed"],
    }),
  },
};
