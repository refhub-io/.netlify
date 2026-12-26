// Schemas for the relations between papers (refhub-io/.netlify#101).
import { body, deleted, envelope, id, params, readOnly, uuid, vaultIdParams } from "./common.js";

/** Kept in step with src/routes/relations.js's RELATION_TYPES (tests/route-schemas.test.js checks). */
export const RELATION_TYPE_NAMES = ["cites", "extends", "builds_on", "contradicts", "reviews", "related"];

export const relation = {
  type: "object",
  properties: {
    id,
    publication_id: id,
    related_publication_id: id,
    relation_type: { type: "string" },
    created_at: { type: "string" },
    created_by: { type: ["string", "null"] },
  },
  required: ["id", "publication_id", "related_publication_id", "relation_type"],
};

const relationParams = params({ vaultId: "invalid_vault_id", relationId: "invalid_relation_id" });
const relationType = { type: "string", enum: RELATION_TYPE_NAMES, "x-error-code": "invalid_relation_type", description: "how the first paper relates to the second" };

/** GET /vaults/:vaultId/relations */
export const listRelations = {
  summary: "List the relations between a vault's papers",
  input: { params: vaultIdParams, query: { type: "object", properties: { type: { type: "string", description: "only relations of this type" } } } },
  output: { 200: envelope({ type: "array", items: relation }) },
};

/** POST /vaults/:vaultId/relations */
export const createRelation = {
  summary: "Relate two papers in a vault (one relation per direction per pair)",
  input: {
    params: vaultIdParams,
    body: body({
      publication_id: { ...uuid, "x-error-code": "invalid_body", description: "the paper the relation starts from" },
      related_publication_id: { ...uuid, "x-error-code": "invalid_body", description: "the paper it points to" },
      relation_type: { ...relationType, description: `${relationType.description}; related when left out` },
    }, ["publication_id", "related_publication_id"]),
  },
  output: { 201: envelope(relation) },
};

/** PATCH /vaults/:vaultId/relations/:relationId */
export const updateRelation = {
  summary: "Change a relation's type, or either of its papers",
  input: {
    params: relationParams,
    body: {
      ...body({
        relation_type: relationType,
        publication_id: { ...uuid, "x-error-code": "invalid_body", description: "move the relation to start from this paper (in this vault)" },
        related_publication_id: { ...uuid, "x-error-code": "invalid_body", description: "move it to point at this paper (in this vault)" },
        ...readOnly(["id", "created_at", "created_by"]),
      }),
      "x-error-code": "invalid_body",
      anyOf: [{ required: ["relation_type"] }, { required: ["publication_id"] }, { required: ["related_publication_id"] }],
    },
  },
  output: { 200: envelope(relation) },
};

/** DELETE /vaults/:vaultId/relations/:relationId */
export const deleteRelation = {
  summary: "Delete a relation",
  input: { params: relationParams },
  output: { 200: deleted },
};
