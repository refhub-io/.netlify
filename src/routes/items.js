// @ts-check
/**
 * Item route handlers: read, add, update, delete, bulk upsert and import preview.
 *
 * Covered endpoints:
 *   GET    /api/v1/vaults/:vaultId/items/:itemId          handleGetItem
 *   DELETE /api/v1/vaults/:vaultId/items/:itemId          handleDeleteItem
 *   POST   /api/v1/vaults/:vaultId/items/upsert           handleBulkUpsertItems
 *   POST   /api/v1/vaults/:vaultId/items/import-preview   handleImportPreview
 */

import { resolveVaultAccess, vaultAccessErrorMessage } from "../auth.js";
import { json, errorResponse, parseJsonBody } from "../http.js";
import { getConfig } from "../config.js";
import {
  VAULT_PUBLICATION_SELECT,
  createVaultPublicationAs,
  pickPublicationFields,
  pickPublicationFieldsForUpdate,
  touchVaultUpdatedAt,
  attachDrivePdfUrls,
  validateVaultTagIds,
  entryErrorMessage,
  updateVaultPublicationAs,
} from "./utils.js";

// In-memory idempotency cache for bulk upsert (TTL: 5 min)
const upsertIdempotencyCache = new Map();
const IDEMPOTENCY_TTL_MS = 5 * 60 * 1000;

// ─── Get ─────────────────────────────────────────────────────────────────────

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} itemId
 */
export async function handleGetItem(supabase, principal, context, vaultId, itemId) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "viewer");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const { data: item, error } = await supabase
    .from("vault_publications")
    .select(VAULT_PUBLICATION_SELECT)
    .eq("id", itemId)
    .eq("vault_id", vaultId)
    .maybeSingle();

  if (error) throw error;
  if (!item) return errorResponse(404, "item_not_found", "Item not found", context.requestId);

  const [enrichedItem] = await attachDrivePdfUrls(supabase, [item], principal.userId);

  return json(200, {
    data: enrichedItem,
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}

// ─── Delete ───────────────────────────────────────────────────────────────────

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} itemId
 */
export async function handleDeleteItem(supabase, principal, context, vaultId, itemId) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const { data: existing, error: findError } = await supabase
    .from("vault_publications")
    .select("id")
    .eq("id", itemId)
    .eq("vault_id", vaultId)
    .maybeSingle();

  if (findError) throw findError;
  if (!existing) return errorResponse(404, "item_not_found", "Item not found", context.requestId);

  const { error } = await supabase.from("vault_publications").delete().eq("id", itemId);
  if (error) throw error;

  await touchVaultUpdatedAt(supabase, vaultId);

  return json(200, {
    data: { id: itemId },
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}

// ─── Bulk upsert ──────────────────────────────────────────────────────────────

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleBulkUpsertItems(supabase, principal, context, vaultId, event) {
  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};

  // Idempotency check — scoped to principal + vault so keys never leak across tenants.
  const idempotencyCacheKey = body.idempotency_key
    ? `${principal.userId}:${vaultId}:${body.idempotency_key}`
    : null;
  if (idempotencyCacheKey) {
    const cached = upsertIdempotencyCache.get(idempotencyCacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return json(200, cached.result);
    }
  }

  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const { maxBulkItems } = getConfig();

  if (!Array.isArray(body.items) || body.items.length === 0) {
    return errorResponse(400, "invalid_body", "Body must include a non-empty items array", context.requestId);
  }
  if (body.items.length > maxBulkItems) {
    return errorResponse(400, "too_many_items", `Maximum bulk size is ${maxBulkItems}`, context.requestId);
  }

  // Pre-fetch existing items matching DOIs or bibtex_keys for deduplication
  /** @type {Record<string, any>[]} */
  const entries = body.items;
  const dois = entries.filter((i) => i?.doi).map((i) => i.doi);
  const bibtexKeys = entries.filter((i) => i?.bibtex_key && !i.doi).map((i) => i.bibtex_key);

  const existingByDoi = new Map();
  const existingByBibtexKey = new Map();

  if (dois.length > 0) {
    const { data, error } = await supabase
      .from("vault_publications")
      .select("id, doi, bibtex_key, version")
      .eq("vault_id", vaultId)
      .in("doi", dois);
    if (error) throw error;
    for (const row of data || []) existingByDoi.set(row.doi, row);
  }

  if (bibtexKeys.length > 0) {
    const { data, error } = await supabase
      .from("vault_publications")
      .select("id, doi, bibtex_key, version")
      .eq("vault_id", vaultId)
      .in("bibtex_key", bibtexKeys);
    if (error) throw error;
    for (const row of data || []) existingByBibtexKey.set(row.bibtex_key, row);
  }

  const created = [];
  const updated = [];
  const errors = [];

  for (const item of body.items) {
    if (!item?.title || typeof item.title !== "string") {
      errors.push({ title: item?.title ?? null, error: "Each item must include a title" });
      continue;
    }

    const existing =
      (item.doi && existingByDoi.get(item.doi)) ||
      (item.bibtex_key && existingByBibtexKey.get(item.bibtex_key));

    try {
      if (existing) {
        // Through the sync rule, as single-item updates are: the edit reaches the canonical record
        // and the paper's other copies, forks excepted. The rollup bumps version and updated_at.
        const { error: rollupError } = await updateVaultPublicationAs(supabase, {
          itemId: existing.id,
          vaultId,
          patch: pickPublicationFieldsForUpdate(item),
          actorUserId: principal.userId,
        });
        if (rollupError) throw rollupError;

        const { data: updatedItem, error: readError } = await supabase
          .from("vault_publications")
          .select(VAULT_PUBLICATION_SELECT)
          .eq("id", existing.id)
          .single();

        if (readError) throw readError;
        updated.push(updatedItem);
      } else {
        // One transaction: the canonical record and the vault's copy, or neither.
        created.push(await createVaultPublicationAs(supabase, vaultId, pickPublicationFields(item), principal.userId));
      }
    } catch (caught) {
      const err = /** @type {import('../types.js').CodedError} */ (caught);
      // The cause is logged, not returned: database error text names tables and constraints (#12).
      console.error("Bulk item failed to save", { requestId: context.requestId, code: err?.code, message: err?.message });
      errors.push({ title: item.title, error: entryErrorMessage(err, "Could not save this item") });
    }
  }

  if (created.length > 0 || updated.length > 0) {
    await touchVaultUpdatedAt(supabase, vaultId);
  }

  const result = {
    data: { created, updated, errors },
    meta: { request_id: context.requestId, vault_id: vaultId },
  };

  if (idempotencyCacheKey) {
    upsertIdempotencyCache.set(idempotencyCacheKey, {
      result,
      expiresAt: Date.now() + IDEMPOTENCY_TTL_MS,
    });
  }

  return json(200, result);
}

// ─── Import preview ───────────────────────────────────────────────────────────

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleImportPreview(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "viewer");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};
  const { maxBulkItems } = getConfig();

  if (!Array.isArray(body.items) || body.items.length === 0) {
    return errorResponse(400, "invalid_body", "Body must include a non-empty items array", context.requestId);
  }
  if (body.items.length > maxBulkItems) {
    return errorResponse(400, "too_many_items", `Maximum bulk size is ${maxBulkItems}`, context.requestId);
  }

  /** @type {Record<string, any>[]} */
  const entries = body.items;
  const dois = entries.filter((i) => i?.doi).map((i) => i.doi);
  const bibtexKeys = entries.filter((i) => i?.bibtex_key && !i.doi).map((i) => i.bibtex_key);

  const existingByDoi = new Map();
  const existingByBibtexKey = new Map();

  if (dois.length > 0) {
    const { data, error } = await supabase
      .from("vault_publications")
      .select("id, doi, title")
      .eq("vault_id", vaultId)
      .in("doi", dois);
    if (error) throw error;
    for (const row of data || []) existingByDoi.set(row.doi, row);
  }

  if (bibtexKeys.length > 0) {
    const { data, error } = await supabase
      .from("vault_publications")
      .select("id, bibtex_key, title")
      .eq("vault_id", vaultId)
      .in("bibtex_key", bibtexKeys);
    if (error) throw error;
    for (const row of data || []) existingByBibtexKey.set(row.bibtex_key, row);
  }

  const wouldCreate = [];
  const wouldUpdate = [];
  const invalid = [];

  for (const item of body.items) {
    if (!item?.title) {
      invalid.push({ title: item?.title ?? null, reason: "missing title" });
      continue;
    }

    const existing =
      (item.doi && existingByDoi.get(item.doi)) ||
      (item.bibtex_key && existingByBibtexKey.get(item.bibtex_key));

    if (existing) {
      wouldUpdate.push({
        incoming: { title: item.title, doi: item.doi ?? null },
        existing: { id: existing.id, title: existing.title },
      });
    } else {
      wouldCreate.push({ title: item.title, doi: item.doi ?? null });
    }
  }

  return json(200, {
    data: { would_create: wouldCreate, would_update: wouldUpdate, invalid },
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
export async function handleAddItems(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const parsedBody = parseJsonBody(event);
  if (!parsedBody.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const items = parsedBody.value?.items;
  const { maxBulkItems } = getConfig();

  if (!Array.isArray(items) || items.length === 0) {
    return errorResponse(400, "invalid_body", "Body must include a non-empty items array", context.requestId);
  }

  if (items.length > maxBulkItems) {
    return errorResponse(400, "too_many_items", `Maximum bulk size is ${maxBulkItems}`, context.requestId);
  }

  for (const item of items) {
    if (!item?.title || typeof item.title !== "string") {
      return errorResponse(400, "invalid_item", "Each item must include a title", context.requestId);
    }
  }

  const normalizedItems = [];
  for (const item of items) {
    const tagIds = await validateVaultTagIds(supabase, vaultId, item.tag_ids || []);
    normalizedItems.push({
      tagIds,
      publicationRow: {
        ...pickPublicationFields(item),
        user_id: principal.userId,
      },
      vaultPublicationRow: {
        vault_id: vaultId,
        created_by: principal.userId,
        version: 1,
        ...pickPublicationFields(item),
      },
    });
  }

  const created = [];
  const createdPublicationIds = [];
  const createdVaultPublicationIds = [];

  try {
    for (const { tagIds, publicationRow, vaultPublicationRow } of normalizedItems) {
      const publicationInsert = await supabase
        .from("publications")
        // The entry's title was checked when it was normalized above.
        .insert(/** @type {import('../types.js').Insert<'publications'>} */ (publicationRow))
        .select("id")
        .single();

      if (publicationInsert.error) {
        throw publicationInsert.error;
      }

      createdPublicationIds.push(publicationInsert.data.id);

      const vaultPublicationInsert = await supabase
        .from("vault_publications")
        .insert(/** @type {import('../types.js').Insert<'vault_publications'>} */ ({
          ...vaultPublicationRow,
          original_publication_id: publicationInsert.data.id,
        }))
        .select(VAULT_PUBLICATION_SELECT)
        .single();

      if (vaultPublicationInsert.error) {
        throw vaultPublicationInsert.error;
      }

      createdVaultPublicationIds.push(vaultPublicationInsert.data.id);

      if (tagIds.length > 0) {
        const tagRows = tagIds.map((tagId) => ({
          publication_id: null,
          vault_publication_id: vaultPublicationInsert.data.id,
          tag_id: tagId,
        }));

        const tagInsert = await supabase.from("publication_tags").insert(tagRows);
        if (tagInsert.error) {
          throw tagInsert.error;
        }
      }

      created.push(vaultPublicationInsert.data);
    }
  } catch (caught) {
    const error = /** @type {import('../types.js').CodedError} */ (caught);
    let rollbackFailed = false;

    if (createdVaultPublicationIds.length > 0) {
      const tagDeleteResult = await supabase
        .from("publication_tags")
        .delete()
        .in("vault_publication_id", createdVaultPublicationIds);
      rollbackFailed = rollbackFailed || Boolean(tagDeleteResult.error);
    }

    if (createdVaultPublicationIds.length > 0) {
      const vaultDeleteResult = await supabase
        .from("vault_publications")
        .delete()
        .in("id", createdVaultPublicationIds);
      rollbackFailed = rollbackFailed || Boolean(vaultDeleteResult.error);
    }

    if (createdPublicationIds.length > 0) {
      const publicationDeleteResult = await supabase
        .from("publications")
        .delete()
        .in("id", createdPublicationIds);
      rollbackFailed = rollbackFailed || Boolean(publicationDeleteResult.error);
    }

    if (rollbackFailed) {
      console.error("Bulk insert rollback failed", {
        requestId: context.requestId,
        vaultId,
        createdPublicationIds,
        createdVaultPublicationIds,
        code: error?.code,
      });

      return errorResponse(
        500,
        "bulk_insert_partial_failure",
        "Bulk insert failed after partial writes; manual reconciliation may be required",
        context.requestId,
      );
    }

    console.error("Bulk insert failed and was rolled back", {
      requestId: context.requestId,
      vaultId,
      itemCount: normalizedItems.length,
      code: error?.code,
    });

    return errorResponse(
      500,
      "bulk_insert_failed",
      "Bulk insert failed and all staged writes were rolled back",
      context.requestId,
    );
  }

  return json(201, {
    data: created,
    meta: {
      request_id: context.requestId,
      vault_id: vaultId,
    },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} itemId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleUpdateItem(supabase, principal, context, vaultId, itemId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const parsedBody = parseJsonBody(event);
  if (!parsedBody.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsedBody.value || {};
  const updateRow = pickPublicationFieldsForUpdate(body);

  const existingResult = await supabase
    .from("vault_publications")
    .select(VAULT_PUBLICATION_SELECT)
    .eq("id", itemId)
    .eq("vault_id", vaultId)
    .maybeSingle();

  if (existingResult.error || !existingResult.data) {
    return errorResponse(404, "item_not_found", "Vault item not found", context.requestId);
  }

  // section_id/section_position/featured/featured_note are vault-specific
  // curation state (#196), not canonical publication fields -- they never
  // go through the rollup RPC below. Gated at owner level, matching
  // enforce_vault_section_owner_only's intent: that trigger fully trusts
  // this backend's own check for service-role connections (see
  // 20260908000000_vault_sections_service_role_bypass.sql in refhub.io),
  // so this is the only enforcement for this specific patch.
  const SECTION_FEATURED_FIELDS = ["section_id", "section_position", "featured", "featured_note"];
  /** @type {Record<string, any>} */
  const sectionFeaturedPatch = {};
  for (const field of SECTION_FEATURED_FIELDS) {
    if (body[field] !== undefined) sectionFeaturedPatch[field] = body[field];
  }

  if (Object.keys(sectionFeaturedPatch).length > 0) {
    const ownerAccess = await resolveVaultAccess(supabase, principal, vaultId, "owner");
    if (!ownerAccess.ok) {
      const message =
        ownerAccess.code === "insufficient_vault_access"
          ? "Only the vault owner can change section/featured state"
          : vaultAccessErrorMessage(ownerAccess.code);
      return errorResponse(ownerAccess.status, ownerAccess.code, message, context.requestId);
    }

    if ("section_id" in sectionFeaturedPatch && sectionFeaturedPatch.section_id !== null) {
      const sectionCheck = await supabase
        .from("vault_sections")
        .select("id")
        .eq("id", sectionFeaturedPatch.section_id)
        .eq("vault_id", vaultId)
        .maybeSingle();
      if (sectionCheck.error) {
        // 22P02 = invalid_text_representation, e.g. a malformed/empty UUID —
        // that's a client error, not an infra failure, so map it to the same
        // 400 a "doesn't belong to this vault" miss would return.
        if (sectionCheck.error.code === "22P02") {
          return errorResponse(400, "invalid_body", "section_id is not a valid UUID", context.requestId);
        }
        throw sectionCheck.error;
      }
      if (!sectionCheck.data) {
        return errorResponse(400, "invalid_body", "section_id does not belong to this vault", context.requestId);
      }
    }

    const sectionPatchResult = await supabase
      .from("vault_publications")
      .update(sectionFeaturedPatch)
      .eq("id", itemId)
      .eq("vault_id", vaultId);

    if (sectionPatchResult.error) throw sectionPatchResult.error;
  }

  if (Object.keys(updateRow).length > 0) {
    const rollupResult = await updateVaultPublicationAs(supabase, {
      itemId,
      vaultId,
      patch: updateRow,
      actorUserId: principal.userId,
    });

    if (rollupResult.error) {
      // P0002 is the SQL function's own not-found raise (its WHERE id/vault_id
      // matched nothing) — this can happen via a race even though we just
      // checked existence above (item deleted in between). Map it to the same
      // 404 the pre-check above would have returned, rather than the generic
      // 502 reserved for genuine rollup/infrastructure failures.
      if (rollupResult.error.code === "P0002") {
        return errorResponse(404, "item_not_found", "Vault item not found", context.requestId);
      }
      // Under RLS (#49) update_vault_publication() refuses a paper the caller can't edit with 42501.
      if (rollupResult.error.code === "42501") {
        return errorResponse(403, "insufficient_vault_access", vaultAccessErrorMessage("insufficient_vault_access"), context.requestId);
      }

      console.error("Publication rollup failed", { requestId: context.requestId, code: rollupResult.error.code, message: rollupResult.error.message });
      return errorResponse(
        502,
        "publication_rollup_failed",
        "Failed to apply the update across the canonical publication and its vault copies",
        context.requestId,
      );
    }
  }

  if (body.tag_ids !== undefined) {
    const tagIds = await validateVaultTagIds(supabase, vaultId, body.tag_ids || []);

    const deleteResult = await supabase
      .from("publication_tags")
      .delete()
      .eq("vault_publication_id", itemId);

    if (deleteResult.error) {
      throw deleteResult.error;
    }

    if (tagIds.length > 0) {
      const insertResult = await supabase.from("publication_tags").insert(
        tagIds.map((tagId) => ({
          publication_id: null,
          vault_publication_id: itemId,
          tag_id: tagId,
        })),
      );

      if (insertResult.error) {
        throw insertResult.error;
      }
    }
  }

  const refreshed = await supabase
    .from("vault_publications")
    .select(VAULT_PUBLICATION_SELECT)
    .eq("id", itemId)
    .single();

  if (refreshed.error) {
    throw refreshed.error;
  }

  const [enrichedItem] = await attachDrivePdfUrls(supabase, [refreshed.data], principal.userId);

  return json(200, {
    data: enrichedItem,
    meta: {
      request_id: context.requestId,
      vault_id: vaultId,
    },
  });
}
