/**
 * V2 inbox route handlers.
 *
 * Covered endpoints:
 *   GET    /api/v1/inbox                handleListInboxItems
 *   POST   /api/v1/inbox                handleCreateInboxItem
 *   POST   /api/v1/inbox/:id/accept     handleAcceptInboxItem
 *   POST   /api/v1/inbox/:id/reject     handleRejectInboxItem
 *   POST   /api/v1/inbox/:id/merge      handleMergeInboxItem
 *   POST   /api/v1/inbox/:id/postpone   handlePostponeInboxItem
 *   DELETE /api/v1/inbox/:id            handleDeleteInboxItem
 *
 * Unlike every other V2 route family, these routes are NOT vault-scoped --
 * an inbox item belongs to the caller's account, with no vault at all
 * until handleAcceptInboxItem creates one. Every query below is scoped by
 * user_id explicitly instead of going through resolveVaultAccess. The routes
 * are documented in docs/API_USAGE.md.
 */

import { resolveVaultAccess, vaultAccessErrorMessage } from "../auth.js";
import { json, errorResponse, parseJsonBody } from "../http.js";
import { resolveDoiMetadata, cleanDoi } from "./import.js";
import { parseBibtex } from "../bibtex.js";
import { getConfig } from "../config.js";
import { READABLE_PAPERS, VAULT_PUBLICATION_SELECT, completePapers, parsePagination } from "./utils.js";

export const INBOX_ITEM_SELECT =
  "id, user_id, status, source_type, source_ref, parsed_fields, suggested_vault_id, suggested_tag_ids, duplicate_of_publication_id, duplicate_of_vault_publication_id, filed_publication_id, filed_vault_publication_id, sort_order, created_at, updated_at";

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleListInboxItems(supabase, principal, context, event) {
  const { page, perPage, from, to } = parsePagination(event?.queryStringParameters, { defaultPerPage: 50, maxPerPage: 200 });

  const { data, error } = await supabase
    .from("inbox_items")
    .select(INBOX_ITEM_SELECT)
    .eq("user_id", principal.userId)
    .eq("status", "pending")
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true })
    .range(from, to);

  if (error) throw error;

  return json(200, {
    data: data || [],
    // `limit` repeats `per_page` for clients written before the shared contract.
    meta: { request_id: context.requestId, page, per_page: perPage, limit: perPage },
  });
}

/** @param {import('./import.js').DoiMetadata} metadata */
function doiMetadataToParsedFields(metadata) {
  const { type, ...rest } = metadata;
  return { ...rest, publication_type: type || "article" };
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {string} sourceType
 * @param {string} sourceRef
 * @param {{ [key: string]: import('../types.js').Json | undefined }} parsedFields A JSON object (the column is non-null JSON).
 */
async function insertInboxItem(supabase, principal, sourceType, sourceRef, parsedFields) {
  const { data, error } = await supabase
    .from("inbox_items")
    .insert({
      user_id: principal.userId,
      status: "pending",
      source_type: sourceType,
      source_ref: sourceRef,
      parsed_fields: parsedFields,
    })
    .select(INBOX_ITEM_SELECT)
    .single();

  if (error) throw error;
  return data;
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleCreateInboxItem(supabase, principal, context, event) {
  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};
  const sourceType = body.source_type;

  if (!["doi", "bibtex", "manual"].includes(sourceType)) {
    return errorResponse(400, "invalid_body", "source_type must be one of doi, bibtex, manual", context.requestId);
  }

  if (sourceType === "manual") {
    const title = body.parsed_fields?.title;
    if (!title || typeof title !== "string" || !title.trim()) {
      return errorResponse(400, "invalid_body", "parsed_fields.title is required for manual capture", context.requestId);
    }
    // Preserve every field the caller sent, not just title -- a CLI/agent
    // manual capture may include authors/year/doi/etc. alongside the title.
    const item = await insertInboxItem(supabase, principal, "manual", title.trim(), { ...body.parsed_fields, title: title.trim() });
    return json(201, { data: item, meta: { request_id: context.requestId } });
  }

  if (sourceType === "doi") {
    if (!body.source_ref || typeof body.source_ref !== "string") {
      return errorResponse(400, "invalid_body", "source_ref must be a DOI string", context.requestId);
    }
    const doi = cleanDoi(body.source_ref);
    let parsedFields;
    if (body.parsed_fields) {
      // Same doi-stamping requirement as the resolveDoiMetadata branch below:
      // a caller-supplied parsed_fields with no doi key would otherwise file
      // with publications.doi left NULL once accepted.
      parsedFields = { ...body.parsed_fields, doi };
    } else {
      // Neither fetchFromCrossRef nor fetchFromOpenAlex (both in import.js)
      // put a `doi` key in their returned metadata -- handleImportDoi (the
      // sibling vault-import route) papers over this itself with an
      // explicit `metadata.doi = doi` before use. Do the same here: without
      // it, a successfully-resolved DOI capture would file into a vault
      // with publications.doi left NULL once accepted, silently losing the
      // one field its whole capture path exists to preserve.
      const metadata = await resolveDoiMetadata(doi);
      parsedFields = metadata ? { ...doiMetadataToParsedFields(metadata), doi } : { title: doi, doi };
    }
    const item = await insertInboxItem(supabase, principal, "doi", doi, parsedFields);
    return json(201, { data: item, meta: { request_id: context.requestId } });
  }

  // bibtex
  if (!body.source_ref || typeof body.source_ref !== "string") {
    return errorResponse(400, "invalid_body", "source_ref must be a BibTeX string", context.requestId);
  }
  const { maxBulkItems } = getConfig();
  const entries = parseBibtex(body.source_ref);
  if (entries.length === 0) {
    return errorResponse(400, "invalid_bibtex", "No valid BibTeX entries found", context.requestId);
  }
  if (entries.length > maxBulkItems) {
    return errorResponse(400, "too_many_items", `BibTeX content contains ${entries.length} entries; maximum is ${maxBulkItems}`, context.requestId);
  }

  // One entry that fails to save doesn't discard the others (#40). `data` stays the array of items
  // created; the entries that failed are listed in `errors`, by their position in the BibTeX, with
  // the same safe message an unhandled error gets (the cause is logged, not returned).
  const created = [];
  const errors = [];
  let firstError = null;
  const skipped = [];
  for (const [index, { skipped_fields: skippedFields, ...entry }] of entries.entries()) {
    const sourceRef = entry.bibtex_key || entry.title || "untitled";
    if (skippedFields.length > 0) skipped.push({ index, source_ref: sourceRef, fields: skippedFields });
    try {
      created.push(await insertInboxItem(supabase, principal, "bibtex", sourceRef, entry));
    } catch (caught) {
      const error = /** @type {import('../types.js').CodedError} */ (caught);
      firstError ??= error;
      console.error("Inbox BibTeX entry failed to save", {
        requestId: context.requestId,
        index,
        code: error?.code,
        message: error?.message,
      });
      errors.push({ index, source_ref: sourceRef, error: { code: "internal_error", message: "Could not save this entry" } });
    }
  }

  // Nothing saved: fail as a single entry always has.
  if (created.length === 0) throw firstError;

  return json(201, {
    data: created,
    ...(errors.length > 0 ? { errors } : {}),
    // BibTeX fields refhub has no place for (address, month, note, ...), per entry.
    ...(skipped.length > 0 ? { skipped_fields: skipped } : {}),
    meta: { request_id: context.requestId },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} itemId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleAcceptInboxItem(supabase, principal, context, itemId, event) {
  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};
  if (!body.vault_id || typeof body.vault_id !== "string") {
    return errorResponse(400, "invalid_body", "Body must include vault_id", context.requestId);
  }

  const access = await resolveVaultAccess(supabase, principal, body.vault_id, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const tagIds = Array.isArray(body.tag_ids) ? body.tag_ids : [];

  // A user-scoped client (#49) calls the web app's three-argument accept_inbox_item(), which takes
  // the user from the session; the service role names the user with p_user_id.
  const { data, error } = await supabase.rpc("accept_inbox_item", {
    p_inbox_item_id: itemId,
    p_target_vault_id: body.vault_id,
    p_tag_ids: tagIds,
    ...(supabase.actsAsUser ? {} : { p_user_id: principal.userId }),
  });

  if (error) {
    if (error.code === "P0002") {
      return errorResponse(404, "inbox_item_not_found", "Inbox item not found", context.requestId);
    }
    if (error.code === "23514") {
      return errorResponse(409, "item_not_pending", "Inbox item is not pending", context.requestId);
    }
    throw error;
  }

  const result = Array.isArray(data) ? data[0] : data;

  // The filed paper itself, complete, next to its ids (#101).
  const { data: filed, error: filedError } = await supabase
    .from(READABLE_PAPERS)
    .select(VAULT_PUBLICATION_SELECT)
    .eq("id", result.vault_publication_id)
    .maybeSingle();
  if (filedError) throw filedError;
  const [item] = filed ? await completePapers(supabase, [filed], principal.userId) : [null];

  return json(200, {
    data: { vault_publication_id: result.vault_publication_id, publication_id: result.publication_id, item },
    meta: { request_id: context.requestId },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {string} itemId
 * @param {import('../types.js').RequestContext} context
 * @param {string} [selectCols]
 */
async function fetchOwnPendingItem(supabase, principal, itemId, context, selectCols = "id, status") {
  const { data, error } = await supabase
    .from("inbox_items")
    .select(selectCols)
    .eq("id", itemId)
    .eq("user_id", principal.userId)
    .maybeSingle();

  if (error) throw error;
  // The columns vary by caller (selectCols), so the row's type is stated here.
  const item = /** @type {{ id: string; status: string; duplicate_of_publication_id?: string | null; duplicate_of_vault_publication_id?: string | null } | null} */ (/** @type {unknown} */ (data));
  if (!item) return { errorResponse: errorResponse(404, "inbox_item_not_found", "Inbox item not found", context.requestId) };
  if (item.status !== "pending") {
    return { errorResponse: errorResponse(409, "item_not_pending", "Inbox item is not pending", context.requestId) };
  }
  return { item };
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} itemId
 */
export async function handleRejectInboxItem(supabase, principal, context, itemId) {
  const found = await fetchOwnPendingItem(supabase, principal, itemId, context);
  if (found.errorResponse) return found.errorResponse;

  // The pending check above is a separate read from this write -- a
  // concurrent accept/merge/postpone could commit in between, so this
  // update repeats the pending predicate and treats a zero-row result as
  // "no longer pending" rather than assuming the earlier check still holds.
  const { data, error } = await supabase
    .from("inbox_items")
    .update({ status: "rejected" })
    .eq("id", itemId)
    .eq("user_id", principal.userId)
    .eq("status", "pending")
    .select(INBOX_ITEM_SELECT)
    .maybeSingle();

  if (error) throw error;
  if (!data) return errorResponse(409, "item_not_pending", "Inbox item is not pending", context.requestId);

  return json(200, { data, meta: { request_id: context.requestId } });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} itemId
 */
export async function handlePostponeInboxItem(supabase, principal, context, itemId) {
  const found = await fetchOwnPendingItem(supabase, principal, itemId, context);
  if (found.errorResponse) return found.errorResponse;

  const { data: pending, error: pendingError } = await supabase
    .from("inbox_items")
    .select("sort_order")
    .eq("user_id", principal.userId)
    .eq("status", "pending");

  if (pendingError) throw pendingError;

  const maxSortOrder = (pending || []).reduce((max, item) => Math.max(max, item.sort_order), 0);

  const { data, error } = await supabase
    .from("inbox_items")
    .update({ sort_order: maxSortOrder + 1 })
    .eq("id", itemId)
    .eq("user_id", principal.userId)
    .eq("status", "pending")
    .select(INBOX_ITEM_SELECT)
    .maybeSingle();

  if (error) throw error;
  if (!data) return errorResponse(409, "item_not_pending", "Inbox item is not pending", context.requestId);

  return json(200, { data, meta: { request_id: context.requestId } });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} itemId
 */
export async function handleMergeInboxItem(supabase, principal, context, itemId) {
  const found = await fetchOwnPendingItem(supabase, principal, itemId, context, "id, status, duplicate_of_publication_id, duplicate_of_vault_publication_id");
  if (found.errorResponse) return found.errorResponse;

  // The duplicate is a library record, or a vault copy with none (forks and imports make those):
  // the item is filed as that one, in the matching column (refhub.io 3.15.6).
  const item = found.item;
  const filed = item.duplicate_of_publication_id
    ? { filed_publication_id: item.duplicate_of_publication_id, filed_vault_publication_id: null }
    : item.duplicate_of_vault_publication_id
      ? { filed_publication_id: null, filed_vault_publication_id: item.duplicate_of_vault_publication_id }
      : null;
  if (!filed) {
    return errorResponse(409, "no_duplicate_target", "This item has no known duplicate to merge into", context.requestId);
  }

  const { data, error } = await supabase
    .from("inbox_items")
    .update({ status: "merged", ...filed })
    .eq("id", itemId)
    .eq("user_id", principal.userId)
    .eq("status", "pending")
    .select(INBOX_ITEM_SELECT)
    .maybeSingle();

  if (error) throw error;
  if (!data) return errorResponse(409, "item_not_pending", "Inbox item is not pending", context.requestId);

  return json(200, { data, meta: { request_id: context.requestId } });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} itemId
 */
export async function handleDeleteInboxItem(supabase, principal, context, itemId) {
  const { data, error } = await supabase
    .from("inbox_items")
    .delete()
    .eq("id", itemId)
    .eq("user_id", principal.userId)
    .select("id")
    .maybeSingle();

  if (error) throw error;
  if (!data) return errorResponse(404, "inbox_item_not_found", "Inbox item not found", context.requestId);

  return json(200, { data: { id: data.id }, meta: { request_id: context.requestId } });
}
