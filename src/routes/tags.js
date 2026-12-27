/**
 * V2 tag route handlers.
 *
 * Covered endpoints:
 *   GET    /api/v1/vaults/:vaultId/tags               handleListTags
 *   POST   /api/v1/vaults/:vaultId/tags               handleCreateTag
 *   PATCH  /api/v1/vaults/:vaultId/tags/:tagId        handleUpdateTag
 *   DELETE /api/v1/vaults/:vaultId/tags/:tagId        handleDeleteTag
 *   POST   /api/v1/vaults/:vaultId/tags/attach        handleAttachTags
 *   POST   /api/v1/vaults/:vaultId/tags/detach        handleDetachTags
 *
 * All write operations call touchVaultUpdatedAt so that the vault's
 * updated_at reflects the latest tag change.
 */

import { resolveVaultAccess, vaultAccessErrorMessage } from "../auth.js";
import { json, errorResponse, parseJsonBody } from "../http.js";
import { touchVaultUpdatedAt, writeFunctionErrorResponse, writesUnavailable } from "./utils.js";

/** tags.color's database default. */
const DEFAULT_TAG_COLOR = "#6366f1";

export const TAG_SELECT = "id, vault_id, user_id, name, color, parent_id, depth, created_at";

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 */
export async function handleListTags(supabase, principal, context, vaultId) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "viewer");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const { data, error } = await supabase
    .from("tags")
    .select(TAG_SELECT)
    .eq("vault_id", vaultId)
    .order("name", { ascending: true })
    .order("id", { ascending: true });

  if (error) throw error;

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
export async function handleCreateTag(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {}; // name: required, non-blank text, by the route's schema (#101)

  const row = {
    user_id: principal.userId,
    vault_id: vaultId,
    name: body.name.trim(),
    // Without a colour, the column default applies: an explicit null left tags colourless, which
    // the web app's tag colours didn't expect (a blank vault page, refhub.io 2.5.8).
    ...(body.color ? { color: body.color } : {}),
    parent_id: body.parent_id || null,
  };

  const { data: tag, error } = await supabase.from("tags").insert(row).select(TAG_SELECT).single();
  if (error) throw error;

  await touchVaultUpdatedAt(supabase, vaultId);

  return json(201, {
    data: tag,
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} tagId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleUpdateTag(supabase, principal, context, vaultId, tagId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};
  const updateRow = {};

  if (body.name !== undefined) updateRow.name = String(body.name).trim(); // non-blank text: the route's schema (#101)
  // Clearing the colour resets it to the column default rather than leaving it empty.
  if (body.color !== undefined) updateRow.color = body.color || DEFAULT_TAG_COLOR;
  if (body.parent_id !== undefined) updateRow.parent_id = body.parent_id;

  if (Object.keys(updateRow).length === 0) {
    return errorResponse(400, "invalid_body", "No updatable fields provided", context.requestId);
  }

  const { data: tag, error } = await supabase
    .from("tags")
    .update(updateRow)
    .eq("id", tagId)
    .eq("vault_id", vaultId)
    .select(TAG_SELECT)
    .maybeSingle();

  if (error) throw error;
  if (!tag) return errorResponse(404, "tag_not_found", "Tag not found", context.requestId);

  await touchVaultUpdatedAt(supabase, vaultId);

  return json(200, {
    data: tag,
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} tagId
 */
export async function handleDeleteTag(supabase, principal, context, vaultId, tagId) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const { error } = await supabase.from("tags").delete().eq("id", tagId).eq("vault_id", vaultId);
  if (error) throw error;

  await touchVaultUpdatedAt(supabase, vaultId);

  return json(200, {
    data: { id: tagId },
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}

/** tag_papers takes at most 10 tags a side; attach and detach split longer lists. */
const TAGS_PER_CALL = 10;

/**
 * Runs refhub.io's tag_papers (each call one transaction, as the caller) for a vault the principal
 * may edit: one call per entry toCalls gives, stopping at the first error.
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 * @param {(body: any) => Record<string, unknown>[] | string} toCalls the functions' arguments, or an error message
 * @param {(body: any, result: any) => unknown} answer the response's data (result: the last call's)
 */
async function runTagPapers(supabase, principal, context, vaultId, event, toCalls, answer) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }
  if (!(/** @type {any} */ (supabase).actsAsUser)) return writesUnavailable(context.requestId);
  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }
  const body = parsed.value || {};
  const calls = toCalls(body);
  if (typeof calls === "string") return errorResponse(400, "invalid_body", calls, context.requestId);
  let result = null;
  for (const args of calls) {
    const { data, error } = await supabase.rpc("tag_papers", /** @type {any} */ ({ p_vault_id: vaultId, ...args }));
    if (error) return writeFunctionErrorResponse(error, context.requestId, { badInput: "invalid_tag_ids" });
    result = data;
  }
  await touchVaultUpdatedAt(supabase, vaultId);
  return json(200, { data: answer(body, result), meta: { request_id: context.requestId, vault_id: vaultId } });
}

/** @param {string[]} list @returns {string[][]} */
const batches = (list) => Array.from({ length: Math.ceil(list.length / TAGS_PER_CALL) }, (_, i) => list.slice(i * TAGS_PER_CALL, (i + 1) * TAGS_PER_CALL));

/**
 * POST /vaults/:vaultId/tags/attach: one paper (item_id and a non-empty tag_ids: the route's schema).
 * Tags it already has are kept. More than 10 tags go in batches of 10, each all or nothing.
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleAttachTags(supabase, principal, context, vaultId, event) {
  return runTagPapers(supabase, principal, context, vaultId, event,
    (body) => batches(body.tag_ids).map((tags) => ({ p_item_ids: [body.item_id], p_add: tags })),
    (body) => ({ item_id: body.item_id, tag_ids: body.tag_ids }));
}

/**
 * POST /vaults/:vaultId/tags/detach: one paper; tags it doesn't have are ignored. In batches of 10.
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleDetachTags(supabase, principal, context, vaultId, event) {
  return runTagPapers(supabase, principal, context, vaultId, event,
    (body) => batches(body.tag_ids).map((tags) => ({ p_item_ids: [body.item_id], p_remove: tags })),
    (body) => ({ item_id: body.item_id, tag_ids: body.tag_ids }));
}

/**
 * POST /vaults/:vaultId/tags/apply: up to 50 papers; tags to add by id or name (missing names are
 * created), tags to remove; all or nothing. Answers with what tag_papers did.
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleApplyTags(supabase, principal, context, vaultId, event) {
  return runTagPapers(supabase, principal, context, vaultId, event,
    (body) => {
      const add = body.add ?? [], names = body.add_names ?? [], remove = body.remove ?? [];
      if (add.length + names.length + remove.length === 0) return "Give tags to add (add, add_names) or to remove (remove)";
      return [{ p_item_ids: body.item_ids, p_add: add, p_add_names: names, p_remove: remove }];
    },
    (_body, result) => result);
}
