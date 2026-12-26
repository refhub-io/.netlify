/**
 * V2 publication-relation route handlers.
 *
 * Covered endpoints:
 *   GET    /api/v1/vaults/:vaultId/relations                    handleListRelations
 *   POST   /api/v1/vaults/:vaultId/relations                    handleCreateRelation
 *   PATCH  /api/v1/vaults/:vaultId/relations/:relationId        handleUpdateRelation
 *   DELETE /api/v1/vaults/:vaultId/relations/:relationId        handleDeleteRelation
 *
 * publication_relations.publication_id references vault_publications.id
 * (confirmed via FK constraints in schema.sql).  Ownership is verified by
 * checking that the source publication belongs to the vault before acting.
 */

import { resolveVaultAccess, vaultAccessErrorMessage } from "../auth.js";
import { json, errorResponse, parseJsonBody } from "../http.js";
import { READABLE_PAPERS, fetchAllRows, fetchRelationsTouching, touchVaultUpdatedAt } from "./utils.js";

export const RELATION_SELECT = "id, publication_id, related_publication_id, relation_type, created_at, created_by";

// The one list of relation types; the database enforces the same list with a CHECK
// constraint (refhub.io migration). "related" is the default for new relations.
export const RELATION_TYPES = ["cites", "extends", "builds_on", "contradicts", "reviews", "related"];

/**
 * @param {string} requestId
 */
function invalidRelationType(requestId) {
  return errorResponse(
    400,
    "invalid_relation_type",
    `relation_type must be one of: ${RELATION_TYPES.join(", ")}`,
    requestId,
    { allowed: RELATION_TYPES },
  );
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleListRelations(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "viewer");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  // Every item id in the vault, not just the first 1000 (fetchAllRows).
  const vaultPubs = await fetchAllRows(() => supabase
    .from(READABLE_PAPERS)
    .select("id")
    .eq("vault_id", vaultId)
    .order("id", { ascending: true }));

  const pubIds = vaultPubs.map((p) => p.id);
  if (pubIds.length === 0) {
    return json(200, {
      data: [],
      meta: { request_id: context.requestId, vault_id: vaultId },
    });
  }

  const params = (event && event.queryStringParameters) || {};
  // In batches of ids, both sides, each relation once (fetchRelationsTouching): one .or() over a
  // large vault's ids is a URL PostgREST refuses.
  const data = await fetchRelationsTouching(supabase, pubIds, RELATION_SELECT,
    (query) => (params.type ? query.eq("relation_type", params.type) : query));

  return json(200, {
    data: data || [],
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleCreateRelation(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};
  if (!body.publication_id || !body.related_publication_id) {
    return errorResponse(
      400,
      "invalid_body",
      "Body must include publication_id and related_publication_id",
      context.requestId,
    );
  }
  if (body.relation_type !== undefined && !RELATION_TYPES.includes(body.relation_type)) {
    return invalidRelationType(context.requestId);
  }
  if (body.publication_id === body.related_publication_id) {
    return errorResponse(
      400,
      "invalid_body",
      "publication_id and related_publication_id must be different",
      context.requestId,
    );
  }

  // Verify both items belong to this vault
  const { data: pubs, error: pubsError } = await supabase
    .from("vault_publications")
    .select("id")
    .eq("vault_id", vaultId)
    .in("id", [body.publication_id, body.related_publication_id]);

  if (pubsError) throw pubsError;

  const foundIds = new Set((pubs || []).map((p) => p.id));
  if (!foundIds.has(body.publication_id)) {
    return errorResponse(404, "item_not_found", `Item ${body.publication_id} not found in this vault`, context.requestId);
  }
  if (!foundIds.has(body.related_publication_id)) {
    return errorResponse(404, "item_not_found", `Item ${body.related_publication_id} not found in this vault`, context.requestId);
  }

  const row = {
    publication_id: body.publication_id,
    related_publication_id: body.related_publication_id,
    relation_type: body.relation_type || "related",
    created_by: principal.userId,
  };

  const { data: relation, error } = await supabase
    .from("publication_relations")
    .insert(row)
    .select(RELATION_SELECT)
    .single();

  // The database allows one relation per ordered pair, whatever its type (unique_relation): answer
  // with the one that's there, so the caller can update its type instead.
  if (error?.code === "23505") {
    const { data: existing } = await supabase
      .from("publication_relations")
      .select(RELATION_SELECT)
      .eq("publication_id", body.publication_id)
      .eq("related_publication_id", body.related_publication_id)
      .maybeSingle();
    return errorResponse(
      409,
      "relation_exists",
      "These two items already have a relation in this direction; change its type with PATCH instead",
      context.requestId,
      existing ? { relation_id: existing.id, relation_type: existing.relation_type } : undefined,
    );
  }
  if (error) throw error;

  await touchVaultUpdatedAt(supabase, vaultId);

  return json(201, {
    data: relation,
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} relationId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleUpdateRelation(supabase, principal, context, vaultId, relationId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};
  // The type, or either paper (refhub-io/.netlify#101): a moved relation gets create's checks.
  const movesTo = body.publication_id !== undefined || body.related_publication_id !== undefined;
  if (body.relation_type === undefined && !movesTo) {
    return errorResponse(400, "invalid_body", "Give relation_type, publication_id or related_publication_id", context.requestId);
  }
  if (body.relation_type !== undefined && !RELATION_TYPES.includes(body.relation_type)) {
    return invalidRelationType(context.requestId);
  }

  // Fetch the relation and verify it belongs to this vault via its source publication
  const { data: relation, error: findError } = await supabase
    .from("publication_relations")
    .select(RELATION_SELECT)
    .eq("id", relationId)
    .maybeSingle();

  if (findError) throw findError;
  if (!relation) return errorResponse(404, "relation_not_found", "Relation not found", context.requestId);

  const { data: pub, error: pubError } = await supabase
    .from("vault_publications")
    .select("id")
    .eq("id", relation.publication_id)
    .eq("vault_id", vaultId)
    .maybeSingle();

  if (pubError) throw pubError;
  if (!pub) return errorResponse(404, "relation_not_found", "Relation not found in this vault", context.requestId);

  /** @type {{ relation_type?: string; publication_id?: string; related_publication_id?: string }} */
  const updateRow = {};
  if (body.relation_type !== undefined) updateRow.relation_type = body.relation_type;
  if (movesTo) {
    const from = body.publication_id ?? relation.publication_id;
    const to = body.related_publication_id ?? relation.related_publication_id;
    if (from === to) {
      return errorResponse(400, "invalid_body", "publication_id and related_publication_id must be different", context.requestId);
    }
    const { data: pubs, error: pubsError } = await supabase.from("vault_publications").select("id").eq("vault_id", vaultId).in("id", [from, to]);
    if (pubsError) throw pubsError;
    const found = new Set((pubs || []).map((p) => p.id));
    for (const paper of [from, to]) {
      if (!found.has(paper)) return errorResponse(404, "item_not_found", `Item ${paper} not found in this vault`, context.requestId);
    }
    if (body.publication_id !== undefined) updateRow.publication_id = body.publication_id;
    if (body.related_publication_id !== undefined) updateRow.related_publication_id = body.related_publication_id;
  }

  const { data: updated, error } = await supabase
    .from("publication_relations")
    .update(updateRow)
    .eq("id", relationId)
    .select(RELATION_SELECT)
    .maybeSingle();

  if (error?.code === "23505") {
    return errorResponse(409, "relation_exists", "These two items already have a relation in this direction", context.requestId);
  }
  if (error) throw error;
  // The relation exists in this vault (checked above): no row back means the database refused it.
  if (!updated) return errorResponse(403, "insufficient_vault_access", vaultAccessErrorMessage("insufficient_vault_access"), context.requestId);

  await touchVaultUpdatedAt(supabase, vaultId);

  return json(200, {
    data: updated,
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} relationId
 */
export async function handleDeleteRelation(supabase, principal, context, vaultId, relationId) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  // Fetch the relation and verify vault ownership
  const { data: relation, error: findError } = await supabase
    .from("publication_relations")
    .select("id, publication_id")
    .eq("id", relationId)
    .maybeSingle();

  if (findError) throw findError;
  if (!relation) return errorResponse(404, "relation_not_found", "Relation not found", context.requestId);

  const { data: pub, error: pubError } = await supabase
    .from("vault_publications")
    .select("id")
    .eq("id", relation.publication_id)
    .eq("vault_id", vaultId)
    .maybeSingle();

  if (pubError) throw pubError;
  if (!pub) return errorResponse(404, "relation_not_found", "Relation not found in this vault", context.requestId);

  const { data: deleted, error } = await supabase.from("publication_relations").delete().eq("id", relationId).select("id");
  if (error) throw error;
  // As for updates: the relation exists, so deleting nothing means the database refused it.
  if (!deleted?.length) return errorResponse(403, "insufficient_vault_access", vaultAccessErrorMessage("insufficient_vault_access"), context.requestId);

  await touchVaultUpdatedAt(supabase, vaultId);

  return json(200, {
    data: { id: relationId },
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}
