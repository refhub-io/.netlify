import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { getConfig } from "./config.js";
import { VAULT_SELECT } from "./routes/utils.js";

export const API_SCOPES = {
  READ: "vaults:read",
  WRITE: "vaults:write",
  EXPORT: "vaults:export",
  ADMIN: "vaults:admin",
};

const MANAGEMENT_SCOPES = new Set(Object.values(API_SCOPES));

/**
 * @param {string} rawKey
 * @param {string} pepper
 */
function hashApiKey(rawKey, pepper) {
  return crypto.createHash("sha256").update(`${pepper}:${rawKey}`).digest("hex");
}

/** @param {Record<string, string | undefined>} headers */
function getBearerToken(headers) {
  const authorization = headers.authorization;
  if (authorization?.startsWith("Bearer ")) {
    return authorization.slice("Bearer ".length).trim();
  }

  return null;
}

/** @param {Record<string, string | undefined>} headers */
function getPresentedApiKey(headers) {
  const bearerToken = getBearerToken(headers);
  if (bearerToken) {
    return bearerToken;
  }

  return headers["x-api-key"] || null;
}

/** @param {string} rawKey */
function parseApiKey(rawKey) {
  const parts = rawKey.split("_");
  if (parts.length !== 3 || parts[0] !== "rhk") {
    return null;
  }

  return {
    prefix: `${parts[0]}_${parts[1]}`,
    rawKey,
  };
}

/** @returns {import('./types.js').Supabase} */
export function getSupabaseAdmin() {
  const config = getConfig();

  return createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

/**
 * @param {import('./types.js').NetlifyEvent} event
 * @returns {Promise<{ supabase: import('./types.js').Supabase; principal: import('./types.js').ApiKeyPrincipal; error?: undefined }
 *   | { error: 'missing_api_key' | 'invalid_api_key_format' | 'invalid_api_key' | 'revoked_api_key' | 'expired_api_key'; keyId?: string }>}
 */
export async function authenticateApiKey(event) {
  const config = getConfig();
  const supabase = getSupabaseAdmin();
  const headers = Object.fromEntries(
    Object.entries(event.headers || {}).map(([key, value]) => [key.toLowerCase(), value]),
  );
  const rawKey = getPresentedApiKey(headers);
  if (!rawKey) {
    return { error: "missing_api_key" };
  }

  const parsed = parseApiKey(rawKey);
  if (!parsed) {
    return { error: "invalid_api_key_format" };
  }

  const { data, error } = await supabase
    .from("api_keys")
    .select("id, owner_user_id, label, key_hash, scopes, expires_at, revoked_at, api_key_vaults(vault_id)")
    .eq("key_prefix", parsed.prefix)
    .maybeSingle();

  if (error || !data) {
    return { error: "invalid_api_key" };
  }

  // The secret first: until it matches, a key's prefix (which isn't secret) mustn't tell anyone
  // whether that key exists or was revoked or has expired (#12).
  const presentedHash = hashApiKey(parsed.rawKey, config.apiKeyPepper);
  const expected = Buffer.from(data.key_hash, "utf8");
  const actual = Buffer.from(presentedHash, "utf8");

  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return { error: "invalid_api_key" };
  }

  if (data.revoked_at) {
    return { error: "revoked_api_key", keyId: data.id };
  }

  if (data.expires_at && new Date(data.expires_at).getTime() <= Date.now()) {
    return { error: "expired_api_key", keyId: data.id };
  }

  const vaultIds = (data.api_key_vaults || []).map((entry) => entry.vault_id);

  const lastUsedResult = await supabase
    .from("api_keys")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", data.id);

  if (lastUsedResult.error) {
    console.error("Failed to update api_keys.last_used_at", {
      keyId: data.id,
      code: lastUsedResult.error.code,
      message: lastUsedResult.error.message,
    });
  }

  return {
    supabase,
    principal: {
      authType: /** @type {const} */ ("api_key"),
      keyId: data.id,
      userId: data.owner_user_id,
      label: data.label,
      scopes: new Set(data.scopes || []),
      restrictedVaultIds: vaultIds.length > 0 ? new Set(vaultIds) : null,
    },
  };
}

/**
 * @param {import('./types.js').NetlifyEvent} event
 * @returns {Promise<{ supabase: import('./types.js').Supabase; principal: import('./types.js').ManagementPrincipal; error?: undefined }
 *   | { error: 'missing_bearer_token' | 'invalid_bearer_token' }>}
 */
export async function authenticateManagementUser(event) {
  const headers = Object.fromEntries(
    Object.entries(event.headers || {}).map(([key, value]) => [key.toLowerCase(), value]),
  );
  const accessToken = getBearerToken(headers);
  if (!accessToken) {
    return { error: "missing_bearer_token" };
  }

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.auth.getUser(accessToken);
  if (error || !data?.user) {
    return { error: "invalid_bearer_token" };
  }

  return {
    supabase,
    principal: {
      authType: /** @type {const} */ ("management_user"),
      userId: data.user.id,
      email: data.user.email || null,
      // The user's own token, to query as them (getUserSupabase): never logged or sent back.
      accessToken,
    },
  };
}

export function createApiKeySecret() {
  const publicId = crypto.randomBytes(6).toString("hex");
  const secret = crypto.randomBytes(24).toString("hex");
  const rawKey = `rhk_${publicId}_${secret}`;

  return {
    rawKey,
    keyPrefix: `rhk_${publicId}`,
  };
}

/** @param {string} rawKey */
export function hashManagedApiKey(rawKey) {
  return hashApiKey(rawKey, getConfig().apiKeyPepper);
}

/** @param {string} scope */
export function isValidApiKeyScope(scope) {
  return MANAGEMENT_SCOPES.has(scope);
}

/**
 * @param {import('./types.js').Principal} principal
 * @param {string} scope
 */
export function requireScope(principal, scope) {
  if (principal.authType === "management_user") return true;
  return principal.scopes.has(scope);
}


/** @param {string | null} permission */
function permissionRank(permission) {
  if (permission === "owner") return 3;
  if (permission === "editor") return 2;
  return 1;
}

/**
 * @param {import('./types.js').Supabase} supabase
 * @param {import('./types.js').Principal} principal
 * @param {string} vaultId
 * @param {import('./types.js').VaultPermission} [requiredPermission]
 * @param {{ allowArchived?: boolean }} [options]
 * @returns {Promise<import('./types.js').VaultAccess>}
 */
export async function resolveVaultAccess(
  supabase,
  principal,
  vaultId,
  requiredPermission = "viewer",
  { allowArchived = false } = {},
) {
  if (principal.restrictedVaultIds && !principal.restrictedVaultIds.has(vaultId)) {
    return { ok: false, status: 403, code: "vault_not_allowed" };
  }

  const { data: vault, error } = await supabase
    .from("vaults")
    .select(VAULT_SELECT)
    .eq("id", vaultId)
    .maybeSingle();

  // A failed query is not an answer: report it as a retryable lookup failure, so a
  // database hiccup never reads to the client as "vault doesn't exist" or "access denied".
  if (error) {
    console.error("Vault lookup failed", { vaultId, message: error.message });
    return { ok: false, status: 503, code: "vault_lookup_failed" };
  }
  if (!vault) {
    return { ok: false, status: 404, code: "vault_not_found" };
  }

  /** @type {import('./types.js').VaultPermission | null} */
  let permission = null;

  if (vault.user_id === principal.userId) {
    permission = "owner";
  } else {
    const { data: share, error: shareError } = await supabase
      .from("vault_shares")
      .select("role")
      .eq("vault_id", vaultId)
      .eq("shared_with_user_id", principal.userId)
      .maybeSingle();

    if (shareError) {
      console.error("Vault share lookup failed", { vaultId, message: shareError.message });
      return { ok: false, status: 503, code: "vault_lookup_failed" };
    }

    if (share?.role) {
      permission = share.role;
    } else if (vault.visibility === "public") {
      permission = "viewer";
    }
  }

  if (!permission || permissionRank(permission) < permissionRank(requiredPermission)) {
    return { ok: false, status: 403, code: "insufficient_vault_access" };
  }

  // Archived vaults are permanently read-only: any editor/owner-level check
  // is rejected regardless of the caller's actual resolved permission, so a
  // viewer-required check (reads) is always unaffected. Callers that must
  // still act on an archived vault at owner level (currently only vault
  // deletion) pass { allowArchived: true } explicitly rather than this
  // function silently carving out exceptions per route.
  if (vault.archived_at && !allowArchived && permissionRank(requiredPermission) >= permissionRank("editor")) {
    return { ok: false, status: 409, code: "vault_archived" };
  }

  return { ok: true, vault, permission };
}

/**
 * Maps a resolveVaultAccess() failure code to a specific, accurate message.
 * "Vault access denied" is wrong for vault_archived -- the caller has full
 * access, the vault is just frozen -- and for vault_not_found, which isn't
 * an access problem at all.
 */
/** @param {string} code */
export function vaultAccessErrorMessage(code) {
  if (code === "vault_not_found") return "Vault not found";
  if (code === "vault_archived") return "This vault is archived and is permanently read-only";
  if (code === "vault_lookup_failed") return "Could not check vault access right now; try again";
  return "Vault access denied";
}
