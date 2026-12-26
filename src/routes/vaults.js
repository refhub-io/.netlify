/**
 * V2 vault lifecycle route handlers.
 *
 * Covered endpoints:
 *   POST   /api/v1/vaults                              handleCreateVault
 *   PATCH  /api/v1/vaults/:vaultId                     handleUpdateVault
 *   DELETE /api/v1/vaults/:vaultId                     handleDeleteVault
 *   POST   /api/v1/vaults/:vaultId/archive             handleArchiveVault
 *   PATCH  /api/v1/vaults/:vaultId/visibility          handleUpdateVaultVisibility
 *   GET    /api/v1/vaults/:vaultId/shares              handleListVaultShares
 *   POST   /api/v1/vaults/:vaultId/shares              handleCreateVaultShare
 *   PATCH  /api/v1/vaults/:vaultId/shares/:shareId     handleUpdateVaultShare
 *   DELETE /api/v1/vaults/:vaultId/shares/:shareId     handleDeleteVaultShare
 */

import { resolveVaultAccess, vaultAccessErrorMessage } from "../auth.js";
import { json, errorResponse, parseJsonBody } from "../http.js";
import { READABLE_PAPERS, VAULT_PUBLICATION_SELECT, VAULT_SELECT, completePapers, countItemsPerVault, fetchAllRows, fetchRelationsTouching, fetchRowsForIds } from "./utils.js";

const VALID_VISIBILITIES = ["private", "protected", "public"];
const VALID_SHARE_ROLES = ["viewer", "editor"];

export const SHARE_SELECT = "id, vault_id, shared_with_email, shared_with_user_id, shared_with_name, role, shared_by, created_at";

// ---------------------------------------------------------------------------
// Vault CRUD
// ---------------------------------------------------------------------------

/**
 * The visibility and public_slug a request sets, by the same rules wherever they're changed (the
 * visibility route and a vault update): public needs a slug; private clears it; protected changes it
 * only when one is given. A slug on its own sets it (empty clears it).
 * @param {Record<string, unknown>} body
 * @returns {{ ok: true; row: { visibility?: import('../types.js').Vault['visibility']; public_slug?: string | null } } | { ok: false; message: string }}
 */
function visibilityChanges(body) {
  const has = (/** @type {string} */ key) => Object.prototype.hasOwnProperty.call(body, key);
  /** @type {{ visibility?: import('../types.js').Vault['visibility']; public_slug?: string | null }} */
  const row = {};
  if (has("visibility")) {
    if (!VALID_VISIBILITIES.includes(/** @type {string} */ (body.visibility))) return { ok: false, message: "visibility must be private, protected, or public" };
    row.visibility = /** @type {import('../types.js').Vault['visibility']} */ (body.visibility);
    if (body.visibility === "public") {
      if (!body.public_slug) return { ok: false, message: "public_slug is required for public visibility" };
      row.public_slug = /** @type {string} */ (body.public_slug);
    } else if (body.visibility === "private") {
      row.public_slug = null;
    } else if (has("public_slug")) {
      row.public_slug = /** @type {string} */ (body.public_slug) || null;
    }
  } else if (has("public_slug")) {
    row.public_slug = /** @type {string} */ (body.public_slug) || null;
  }
  return { ok: true, row };
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleCreateVault(supabase, principal, context, event) {
  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};
  if (!body.name || typeof body.name !== "string" || !body.name.trim()) {
    return errorResponse(400, "invalid_body", "Body must include a non-empty name", context.requestId);
  }

  const visibility = VALID_VISIBILITIES.includes(body.visibility) ? body.visibility : "private";

  if (visibility === "public" && !body.public_slug) {
    return errorResponse(400, "invalid_body", "public_slug is required for public visibility", context.requestId);
  }

  /** @type {import('../types.js').Insert<'vaults'>} */
  const row = {
    user_id: principal.userId,
    name: body.name.trim(),
    description: body.description != null ? String(body.description) : null,
    color: body.color || "#6366f1",
    visibility,
    // Every property a vault can have is taken on create, as on update (refhub-io/.netlify#101).
    ...(body.category !== undefined ? { category: body.category } : {}),
    ...(body.abstract !== undefined ? { abstract: body.abstract } : {}),
    ...(body.bibbi_allowed !== undefined ? { bibbi_allowed: body.bibbi_allowed === true } : {}),
  };

  if (visibility === "public") {
    row.public_slug = body.public_slug;
  }

  const { data: vault, error } = await supabase
    .from("vaults")
    .insert(row)
    .select(VAULT_SELECT)
    .single();

  if (error) throw error;

  return json(201, { data: vault, meta: { request_id: context.requestId } });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleUpdateVault(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "owner");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};
  /** @type {import('../types.js').Update<'vaults'>} */
  const updateRow = {};

  if (body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim()) {
      return errorResponse(400, "invalid_body", "name must be a non-empty string", context.requestId);
    }
    updateRow.name = body.name.trim();
  }
  if (body.description !== undefined) updateRow.description = body.description;
  if (body.color !== undefined) updateRow.color = body.color;
  if (body.category !== undefined) updateRow.category = body.category;
  if (body.abstract !== undefined) updateRow.abstract = body.abstract;
  if (body.bibbi_allowed !== undefined) {
    if (typeof body.bibbi_allowed !== "boolean") return errorResponse(400, "invalid_body", "bibbi_allowed must be true or false", context.requestId);
    updateRow.bibbi_allowed = body.bibbi_allowed;
  }
  // visibility and public_slug too, by the visibility route's rules (refhub-io/.netlify#101).
  const visibility = visibilityChanges(body);
  if (!visibility.ok) return errorResponse(400, "invalid_body", visibility.message, context.requestId);
  Object.assign(updateRow, visibility.row);

  if (Object.keys(updateRow).length === 0) {
    return errorResponse(400, "invalid_body", "No updatable fields provided", context.requestId);
  }

  const { data: vault, error } = await supabase
    .from("vaults")
    .update(updateRow)
    .eq("id", vaultId)
    .select(VAULT_SELECT)
    .single();

  if (error) throw error;

  return json(200, { data: vault, meta: { request_id: context.requestId } });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 */
export async function handleDeleteVault(supabase, principal, context, vaultId) {
  // allowArchived: an archived vault is otherwise permanently read-only, but
  // the owner can still delete it outright -- this is the one deliberate
  // exception to that rule.
  const access = await resolveVaultAccess(supabase, principal, vaultId, "owner", { allowArchived: true });
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const { error } = await supabase.from("vaults").delete().eq("id", vaultId);
  if (error) throw error;

  return json(200, { data: { id: vaultId }, meta: { request_id: context.requestId } });
}

// ---------------------------------------------------------------------------
// Archive
// ---------------------------------------------------------------------------

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 */
export async function handleArchiveVault(supabase, principal, context, vaultId) {
  // No allowArchived here: an already-archived vault correctly 409s as
  // vault_archived rather than hitting the DB trigger's raw exception.
  // There is no unarchive route -- archiving is permanent.
  const access = await resolveVaultAccess(supabase, principal, vaultId, "owner");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const { data: vault, error } = await supabase
    .from("vaults")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", vaultId)
    .select(VAULT_SELECT)
    .single();

  if (error) throw error;

  return json(200, { data: vault, meta: { request_id: context.requestId } });
}

// ---------------------------------------------------------------------------
// Visibility
// ---------------------------------------------------------------------------

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleUpdateVaultVisibility(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "owner");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};
  if (!VALID_VISIBILITIES.includes(body.visibility)) {
    return errorResponse(400, "invalid_body", "visibility must be private, protected, or public", context.requestId);
  }
  const changes = visibilityChanges(body);
  if (!changes.ok) return errorResponse(400, "invalid_body", changes.message, context.requestId);
  const updateRow = changes.row;

  const { data: vault, error } = await supabase
    .from("vaults")
    .update(updateRow)
    .eq("id", vaultId)
    .select(VAULT_SELECT)
    .single();

  if (error) throw error;

  return json(200, { data: vault, meta: { request_id: context.requestId } });
}

// ---------------------------------------------------------------------------
// Shares
// ---------------------------------------------------------------------------

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 */
export async function handleListVaultShares(supabase, principal, context, vaultId) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "viewer");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  // The same rule as the database's share policies: the vault's owner sees every share, and
  // anyone else only the shares they created or that are for them. This route reads with the
  // service role, so it has to apply the rule itself; a share carries its recipient's email.
  let query = supabase.from("vault_shares").select(SHARE_SELECT).eq("vault_id", vaultId);
  if (access.permission !== "owner") {
    query = query.or(`shared_with_user_id.eq.${principal.userId},shared_by.eq.${principal.userId}`);
  }
  const { data, error } = await query.order("created_at", { ascending: true }).order("id", { ascending: true });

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
export async function handleCreateVaultShare(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "owner");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};
  const trimmedEmail = typeof body.email === "string" ? body.email.trim() : "";
  if (!trimmedEmail) {
    return errorResponse(400, "invalid_body", "Body must include an email", context.requestId);
  }

  const role = body.role || "viewer";
  if (!VALID_SHARE_ROLES.includes(role)) {
    return errorResponse(400, "invalid_body", "role must be viewer or editor", context.requestId);
  }

  /** @type {import('../types.js').Insert<'vault_shares'>} */
  const shareRow = {
    vault_id: vaultId,
    shared_with_email: trimmedEmail.toLowerCase(),
    shared_by: principal.userId,
    role,
  };
  if (body.name) shareRow.shared_with_name = body.name;

  const { data: share, error: shareError } = await supabase
    .from("vault_shares")
    .insert(shareRow)
    .select(SHARE_SELECT)
    .single();

  if (shareError) throw shareError;

  // Promote a private vault to protected when the first share is created
  if (access.vault.visibility === "private") {
    await supabase.from("vaults").update({ visibility: "protected" }).eq("id", vaultId);
  }

  return json(201, {
    data: share,
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} shareId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleUpdateVaultShare(supabase, principal, context, vaultId, shareId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "owner");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};
  /** @type {import('../types.js').Update<'vault_shares'>} */
  const updateRow = {};
  if (body.role !== undefined) {
    if (!VALID_SHARE_ROLES.includes(body.role)) return errorResponse(400, "invalid_body", "role must be viewer or editor", context.requestId);
    updateRow.role = /** @type {"viewer" | "editor"} */ (body.role);
  }
  // The name shown for them can change too (refhub-io/.netlify#101).
  if (body.name !== undefined) updateRow.shared_with_name = body.name == null ? null : String(body.name);
  if (Object.keys(updateRow).length === 0) {
    return errorResponse(400, "invalid_body", "Give role or name", context.requestId);
  }

  const { data: share, error } = await supabase
    .from("vault_shares")
    .update(updateRow)
    .eq("id", shareId)
    .eq("vault_id", vaultId)
    .select(SHARE_SELECT)
    .maybeSingle();

  if (error) throw error;
  if (!share) return errorResponse(404, "share_not_found", "Share not found", context.requestId);

  return json(200, {
    data: share,
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} shareId
 */
export async function handleDeleteVaultShare(supabase, principal, context, vaultId, shareId) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "owner");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const { error } = await supabase
    .from("vault_shares")
    .delete()
    .eq("id", shareId)
    .eq("vault_id", vaultId);

  if (error) throw error;

  return json(200, {
    data: { id: shareId },
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {string} vaultId
 * @param {string} userId
 */
export async function loadVaultContents(supabase, vaultId, userId) {
  // Paged and batched (fetchAllRows, fetchRowsForIds): a large vault passes PostgREST's row limit
  // and URL length, which cut the answer short or refuse it (900 papers, 11,000 tag links).
  const rawPublications = await fetchAllRows(() => supabase
    .from(READABLE_PAPERS)
    .select(VAULT_PUBLICATION_SELECT)
    .eq("vault_id", vaultId)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true }));

  const publications = await completePapers(supabase, rawPublications, userId);

  const publicationIds = publications.map((publication) => publication.id);
  const tags = await fetchAllRows(() => supabase
    .from("tags")
    .select("*")
    .eq("vault_id", vaultId)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true }));

  /** @type {import('../types.js').Row<'publication_tags'>[]} */
  let publicationTags = [];
  /** @type {Awaited<ReturnType<typeof fetchRelationsTouching>>} */
  let relations = [];

  if (publicationIds.length > 0) {
    publicationTags = (await fetchRowsForIds(publicationIds, (batch) => supabase
      .from("publication_tags")
      .select("*")
      .in("vault_publication_id", batch)
      .order("id", { ascending: true })))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));

    relations = await fetchRelationsTouching(supabase, publicationIds, "*");
  }

  return {
    publications,
    tags,
    publication_tags: publicationTags,
    publication_relations: relations,
  };
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 */
export async function handleListVaults(supabase, principal, context) {
  const ownedResult = await supabase
    .from("vaults")
    .select(VAULT_SELECT)
    .eq("user_id", principal.userId)
    .order("updated_at", { ascending: false })
    .order("id", { ascending: true });

  if (ownedResult.error) {
    throw ownedResult.error;
  }

  const sharedResult = await supabase
    .from("vault_shares")
    .select("vault_id, role")
    .eq("shared_with_user_id", principal.userId);

  if (sharedResult.error) {
    throw sharedResult.error;
  }

  const sharedVaultIds = [...new Set((sharedResult.data || []).map((entry) => entry.vault_id))];
  /** @type {import('../types.js').Vault[]} */
  let sharedVaults = [];

  if (sharedVaultIds.length > 0) {
    const vaultResult = await supabase
      .from("vaults")
      .select(VAULT_SELECT)
      .in("id", sharedVaultIds)
      .order("updated_at", { ascending: false })
      .order("id", { ascending: true });

    if (vaultResult.error) {
      throw vaultResult.error;
    }

    sharedVaults = vaultResult.data || [];
  }

  const permissionByVaultId = new Map();
  for (const vault of ownedResult.data || []) {
    permissionByVaultId.set(vault.id, "owner");
  }
  for (const share of sharedResult.data || []) {
    permissionByVaultId.set(share.vault_id, share.role);
  }

  const allVaults = [...(ownedResult.data || []), ...sharedVaults].filter((vault, index, collection) => {
    return collection.findIndex((candidate) => candidate.id === vault.id) === index;
  });

  const restrictedVaultIds = principal.restrictedVaultIds;
  const allowedVaults = restrictedVaultIds
    ? allVaults.filter((vault) => restrictedVaultIds.has(vault.id))
    : allVaults;

  const countByVaultId = await countItemsPerVault(supabase, allowedVaults.map((vault) => vault.id));

  return json(200, {
    data: allowedVaults.map((vault) => ({
      ...vault,
      permission: permissionByVaultId.get(vault.id) || "viewer",
      item_count: countByVaultId.get(vault.id) || 0,
    })),
    meta: {
      request_id: context.requestId,
    },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 */
export async function handleReadVault(supabase, principal, context, vaultId) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "viewer");
  if (!access.ok) {
    const message = vaultAccessErrorMessage(access.code);
    return errorResponse(access.status, access.code, message, context.requestId);
  }

  const contents = await loadVaultContents(supabase, vaultId, principal.userId);

  return json(200, {
    data: {
      vault: access.vault,
      permission: access.permission,
      ...contents,
    },
    meta: {
      request_id: context.requestId,
    },
  });
}
