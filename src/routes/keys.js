import { API_SCOPES, createApiKeySecret, hashManagedApiKey, isValidApiKeyScope } from "../auth.js";
import { errorResponse, json, parseJsonBody } from "../http.js";

// API keys and the vaults they are restricted to, without the hash.
export const API_KEY_SELECT =
  "id, owner_user_id, created_by, label, description, key_prefix, scopes, expires_at, revoked_at, last_used_at, created_at, oauth_client_id, api_key_vaults(vault_id)";

/**
 * @param {Pick<import('../types.js').Row<'api_keys'>, 'id' | 'owner_user_id' | 'created_by' | 'label' | 'description' | 'key_prefix' | 'scopes' | 'expires_at' | 'revoked_at' | 'last_used_at' | 'created_at'>
 *   & { oauth_client_id?: string | null; api_key_vaults?: { vault_id: string }[] | null }} record
 */
export function serializeApiKeyRecord(record) {
  return {
    id: record.id,
    owner_user_id: record.owner_user_id,
    created_by: record.created_by,
    label: record.label,
    description: record.description,
    key_prefix: record.key_prefix,
    scopes: record.scopes || [],
    expires_at: record.expires_at,
    revoked_at: record.revoked_at,
    last_used_at: record.last_used_at,
    created_at: record.created_at,
    vault_ids: (record.api_key_vaults || []).map((entry) => entry.vault_id),
    oauth_client_id: record.oauth_client_id ?? null,
  };
}

/**
 * @param {unknown} scopes
 * @returns {{ value: string[]; error?: undefined; message?: undefined } | { error: 'invalid_scopes'; message: string; value?: undefined }}
 */
export function normalizeRequestedScopes(scopes) {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    return { error: "invalid_scopes", message: "Body must include a non-empty scopes array" };
  }

  const normalized = [...new Set(scopes)];
  if (normalized.some((scope) => typeof scope !== "string" || !isValidApiKeyScope(scope))) {
    return { error: "invalid_scopes", message: "Scopes must be one of vaults:read, vaults:write, vaults:export, vaults:admin" };
  }

  // Every key can read: the web app locks vaults:read on, and the database requires it.
  if (!normalized.includes(API_SCOPES.READ)) {
    return { error: "invalid_scopes", message: "Every API key needs the vaults:read scope" };
  }

  return { value: normalized };
}

/**
 * @param {unknown} expiresAt
 * @returns {{ value: string | null; error?: undefined; message?: undefined } | { error: 'invalid_expires_at'; message: string; value?: undefined }}
 */
function normalizeExpiresAt(expiresAt) {
  if (expiresAt === undefined || expiresAt === null || expiresAt === "") {
    return { value: null };
  }

  if (typeof expiresAt !== "string") {
    return { error: "invalid_expires_at", message: "expires_at must be an ISO-8601 timestamp or null" };
  }

  const parsed = new Date(expiresAt);
  if (Number.isNaN(parsed.getTime())) {
    return { error: "invalid_expires_at", message: "expires_at must be an ISO-8601 timestamp or null" };
  }

  if (parsed.getTime() <= Date.now()) {
    return { error: "invalid_expires_at", message: "expires_at must be in the future" };
  }

  return { value: parsed.toISOString() };
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {string} userId
 * @param {string[]} requestedVaultIds
 * @returns {Promise<{ value: string[]; error?: undefined; message?: undefined; details?: undefined }
 *   | { error: 'invalid_vault_ids'; message: string; details: string[]; value?: undefined }>}
 */
export async function resolveManagedVaultIds(supabase, userId, requestedVaultIds) {
  const uniqueVaultIds = [...new Set(requestedVaultIds)];
  if (uniqueVaultIds.length === 0) {
    return { value: [] };
  }

  const ownedResult = await supabase
    .from("vaults")
    .select("id")
    .eq("user_id", userId)
    .in("id", uniqueVaultIds);

  if (ownedResult.error) {
    throw ownedResult.error;
  }

  const sharedResult = await supabase
    .from("vault_shares")
    .select("vault_id")
    .eq("shared_with_user_id", userId)
    .in("vault_id", uniqueVaultIds);

  if (sharedResult.error) {
    throw sharedResult.error;
  }

  const allowedVaultIds = new Set([
    ...(ownedResult.data || []).map((vault) => vault.id),
    ...(sharedResult.data || []).map((share) => share.vault_id),
  ]);

  const inaccessibleVaultIds = uniqueVaultIds.filter((vaultId) => !allowedVaultIds.has(vaultId));
  if (inaccessibleVaultIds.length > 0) {
    return {
      error: "invalid_vault_ids",
      message: "One or more vault_ids are not accessible to this user",
      details: inaccessibleVaultIds,
    };
  }

  return { value: uniqueVaultIds };
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {string} keyId
 * @param {string} ownerUserId
 */
async function fetchManagedApiKey(supabase, keyId, ownerUserId) {
  const result = await supabase
    .from("api_keys")
    .select(API_KEY_SELECT)
    .eq("id", keyId)
    .eq("owner_user_id", ownerUserId)
    .maybeSingle();

  if (result.error) {
    throw result.error;
  }

  return result.data;
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 */
export async function handleListApiKeys(supabase, principal, context) {
  const result = await supabase
    .from("api_keys")
    .select(API_KEY_SELECT)
    .eq("owner_user_id", principal.userId)
    .order("created_at", { ascending: false });

  if (result.error) {
    throw result.error;
  }

  return json(200, {
    data: (result.data || []).map(serializeApiKeyRecord),
    meta: {
      request_id: context.requestId,
    },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleCreateApiKey(supabase, principal, context, event) {
  const parsedBody = parseJsonBody(event);
  if (!parsedBody.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsedBody.value || {};
  // label (non-blank text), description (text or null) and vault_ids (vault ids): the route's schema (#101).
  const label = String(body.label).trim();

  const scopesResult = normalizeRequestedScopes(body.scopes);
  if (scopesResult.error) {
    return errorResponse(400, scopesResult.error, scopesResult.message, context.requestId);
  }

  const expiresAtResult = normalizeExpiresAt(body.expires_at);
  if (expiresAtResult.error) {
    return errorResponse(400, expiresAtResult.error, expiresAtResult.message, context.requestId);
  }

  const requestedVaultIds = /** @type {string[]} */ (body.vault_ids || []);

  const managedVaultIds = await resolveManagedVaultIds(supabase, principal.userId, requestedVaultIds);
  if (managedVaultIds.error) {
    return errorResponse(403, managedVaultIds.error, managedVaultIds.message, context.requestId, {
      vault_ids: managedVaultIds.details,
    });
  }

  const made = await createManagedKey(supabase, {
    userId: principal.userId,
    label,
    description: body.description?.trim() || null,
    scopes: scopesResult.value,
    expiresAt: expiresAtResult.value,
    vaultIds: managedVaultIds.value,
  });
  if (!made.ok) return errorResponse(500, made.code, made.message, context.requestId);
  const createdKey = { id: made.id };
  const rawKey = made.rawKey;

  const storedKey = await fetchManagedApiKey(supabase, createdKey.id, principal.userId);
  if (!storedKey) {
    return errorResponse(500, "api_key_not_found", "API key was created but could not be reloaded", context.requestId);
  }

  return json(201, {
    data: serializeApiKeyRecord(storedKey),
    secret: rawKey,
    meta: {
      request_id: context.requestId,
    },
  });
}

/**
 * Makes a key: the api_keys row (with a fresh secret) and its vault limits, the vault rows taken back
 * out if they can't be written. For a connected app (oauthClientId), the user's previous key for that
 * app is revoked first: one active key per user per app. The scopes and vaults must be checked already.
 * @param {import('../types.js').Supabase} supabase
 * @param {{ userId: string; label: string; description?: string | null; scopes: string[]; expiresAt?: string | null; vaultIds?: string[]; oauthClientId?: string | null }} options
 * @returns {Promise<{ ok: true; id: string; rawKey: string } | { ok: false; code: string; message: string }>}
 */
export async function createManagedKey(supabase, { userId, label, description = null, scopes, expiresAt = null, vaultIds = [], oauthClientId = null }) {
  if (oauthClientId) {
    const revoked = await supabase.from("api_keys").update({ revoked_at: new Date().toISOString() })
      .eq("owner_user_id", userId).eq("oauth_client_id", oauthClientId).is("revoked_at", null);
    if (revoked.error) throw revoked.error;
  }
  /** @type {{ id: string } | null} */
  let created = null;
  let rawKey = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const generated = createApiKeySecret();
    rawKey = generated.rawKey;
    const insertResult = await supabase
      .from("api_keys")
      .insert({
        owner_user_id: userId,
        created_by: userId,
        label,
        description,
        key_prefix: generated.keyPrefix,
        key_hash: hashManagedApiKey(generated.rawKey),
        scopes,
        expires_at: expiresAt,
        ...(oauthClientId ? { oauth_client_id: oauthClientId } : {}),
      })
      .select("id")
      .single();
    if (!insertResult.error) { created = /** @type {{ id: string }} */ (insertResult.data); break; }
    // 23505 on the key's prefix or hash: try a new secret. On the one-per-app index: a concurrent approval won.
    if (insertResult.error.code !== "23505") throw insertResult.error;
    if (oauthClientId && /one_active_per_app/.test(String(insertResult.error.message ?? ""))) {
      return { ok: false, code: "app_key_conflict", message: "This app was just approved again; try once more" };
    }
  }
  if (!created) return { ok: false, code: "api_key_generation_failed", message: "Failed to generate a unique API key" };

  if (vaultIds.length > 0) {
    const vaultInsertResult = await supabase.from("api_key_vaults").insert(vaultIds.map((vaultId) => ({ api_key_id: /** @type {{ id: string }} */ (created).id, vault_id: vaultId })));
    if (vaultInsertResult.error) {
      const rollbackResult = await supabase.from("api_keys").delete().eq("id", created.id);
      if (rollbackResult.error) {
        console.error("API key vault restriction rollback failed", { keyId: created.id, code: vaultInsertResult.error.code });
        return { ok: false, code: "api_key_partial_failure", message: "API key creation failed after partial writes; manual reconciliation may be required" };
      }
      throw vaultInsertResult.error;
    }
  }
  return { ok: true, id: created.id, rawKey };
}

/** What a key can never change: a different scope, expiry or vault limit needs a new key. */
const IMMUTABLE_KEY_FIELDS = ["scopes", "expires_at", "vault_ids"];

/** @param {unknown} value */
const sortedList = (value) => (Array.isArray(value) ? [...value].map(String).sort().join("\n") : null);
/** @param {unknown} value */
const instant = (value) => (value === null || value === undefined || value === "" ? null : new Date(String(value)).getTime());

/**
 * The fixed fields a request asks to change: sending one back as it is (a fetched key, whole) is fine.
 * @param {Record<string, unknown>} body
 * @param {ReturnType<typeof serializeApiKeyRecord>} current
 */
function changedImmutableFields(body, current) {
  return IMMUTABLE_KEY_FIELDS.filter((field) => {
    if (body[field] === undefined) return false;
    if (field === "expires_at") return instant(body.expires_at) !== instant(current.expires_at);
    return sortedList(body[field]) !== sortedList(field === "scopes" ? current.scopes : current.vault_ids);
  });
}

/**
 * Renames a key or changes its description (refhub-io/.netlify#101). Its scopes, expiry and vault
 * limits never change: asking to answers immutable_field, since that needs a new key; sending them
 * back unchanged is fine, as are the key's other fields (id, key_prefix, created_at, …), ignored.
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} keyId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleUpdateApiKey(supabase, principal, context, keyId, event) {
  const parsedBody = parseJsonBody(event);
  if (!parsedBody.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }
  const body = parsedBody.value || {};

  const existingKey = await fetchManagedApiKey(supabase, keyId, principal.userId);
  if (!existingKey) {
    return errorResponse(404, "api_key_not_found", "API key not found", context.requestId);
  }

  const immutable = changedImmutableFields(body, serializeApiKeyRecord(existingKey));
  if (immutable.length > 0) {
    return errorResponse(
      400,
      "immutable_field",
      `${immutable.join(", ")} can't be changed on an existing key: make a new key for that`,
      context.requestId,
      { fields: immutable.map((field) => ({ field: `body.${field}`, problem: "can't be changed; make a new key" })) },
    );
  }

  /** @type {{ label?: string; description?: string | null }} */
  const updateRow = {};
  // label (non-blank text) and description (text or null): the route's schema (#101).
  if (body.label !== undefined) updateRow.label = String(body.label).trim();
  if (body.description !== undefined) updateRow.description = body.description?.trim() || null;
  if (Object.keys(updateRow).length === 0) {
    return errorResponse(400, "invalid_body", "Give label or description", context.requestId);
  }

  const updateResult = await supabase.from("api_keys").update(updateRow).eq("id", keyId).eq("owner_user_id", principal.userId);
  if (updateResult.error) throw updateResult.error;

  const updatedKey = await fetchManagedApiKey(supabase, keyId, principal.userId);
  if (!updatedKey) {
    return errorResponse(404, "api_key_not_found", "API key not found", context.requestId);
  }
  return json(200, { data: serializeApiKeyRecord(updatedKey), meta: { request_id: context.requestId } });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} keyId
 */
export async function handleRevokeApiKey(supabase, principal, context, keyId) {
  const existingKey = await fetchManagedApiKey(supabase, keyId, principal.userId);
  if (!existingKey) {
    return errorResponse(404, "api_key_not_found", "API key not found", context.requestId);
  }

  if (!existingKey.revoked_at) {
    const revokeResult = await supabase
      .from("api_keys")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", keyId)
      .eq("owner_user_id", principal.userId);

    if (revokeResult.error) {
      throw revokeResult.error;
    }
  }

  const revokedKey = await fetchManagedApiKey(supabase, keyId, principal.userId);
  if (!revokedKey) {
    return errorResponse(404, "api_key_not_found", "API key not found", context.requestId);
  }

  return json(200, {
    data: serializeApiKeyRecord(revokedKey),
    meta: {
      request_id: context.requestId,
    },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} keyId
 */
export async function handleDeleteApiKey(supabase, principal, context, keyId) {
  const existingKey = await fetchManagedApiKey(supabase, keyId, principal.userId);
  if (!existingKey) {
    return errorResponse(404, "api_key_not_found", "API key not found", context.requestId);
  }

  const deleteResult = await supabase
    .from("api_keys")
    .delete({ count: "exact" })
    .eq("id", keyId)
    .eq("owner_user_id", principal.userId);

  if (deleteResult.error) {
    throw deleteResult.error;
  }

  if (deleteResult.count === 0) {
    return errorResponse(404, "api_key_not_found", "API key not found", context.requestId);
  }

  return json(200, {
    data: {
      id: keyId,
    },
    meta: {
      request_id: context.requestId,
    },
  });
}
