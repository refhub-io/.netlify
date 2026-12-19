/**
 * V2 audit log route handlers.
 *
 * Covered endpoints:
 *   GET /api/v1/vaults/:vaultId/audit   handleListVaultAudit   (API key, vault owner)
 *   GET /api/v1/audit                   handleListGlobalAudit  (management user only)
 *
 * No scope guard on audit reads — any authenticated API key that holds vault
 * owner access can read its vault-level audit log.  Global audit is management
 * only, which is enforced by the dispatcher routing (management branch).
 *
 * The frontend viewer for these logs is tracked in refhub-io/refhub.io#271.
 */

import { resolveVaultAccess, vaultAccessErrorMessage } from "../auth.js";
import { json, errorResponse } from "../http.js";
import { fetchPage, parsePagination } from "./utils.js";

const AUDIT_SELECT = "id, api_key_id, request_id, method, path, response_status, ip_address, user_agent, duration_ms, created_at";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GLOBAL_AUDIT_SELECT = "id, api_key_id, request_id, method, path, response_status, vault_id, ip_address, user_agent, duration_ms, created_at";

const AUDIT_PAGING = { defaultPerPage: 25, maxPerPage: 100 };

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleListVaultAudit(supabase, principal, context, vaultId, event) {
  // No scope guard — vault owner access is sufficient
  // allowArchived: this is a read (gated at owner level for privacy, not
  // because it writes anything) -- archived vaults must stay fully readable.
  const access = await resolveVaultAccess(supabase, principal, vaultId, "owner", { allowArchived: true });
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const params = (event && event.queryStringParameters) || {};
  const { page, perPage, from, to } = parsePagination(params, AUDIT_PAGING);

  let query = supabase
    .from("api_request_audit_logs")
    .select(AUDIT_SELECT, { count: "exact" })
    .eq("vault_id", vaultId);

  if (params.since) query = query.gte("created_at", params.since);
  if (params.until) query = query.lte("created_at", params.until);

  const { data, error, count } = await fetchPage(query.order("created_at", { ascending: false }), from, to);

  if (error) throw error;

  return json(200, {
    data: data || [],
    meta: {
      request_id: context.requestId,
      vault_id: vaultId,
      total: count ?? 0,
      page,
      per_page: perPage,
    },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleListGlobalAudit(supabase, principal, context, event) {
  // Management user only — enforced by the dispatcher routing this endpoint
  // exclusively to the management branch.  No additional check needed here.
  const params = (event && event.queryStringParameters) || {};
  // One key's requests (refhub.io#271): the API key panel shows them per key. The owner filter
  // below still applies, so another user's key id finds nothing.
  if (params.key_id !== undefined && !UUID_PATTERN.test(params.key_id)) {
    return errorResponse(400, "invalid_query", "key_id must be an API key id (a UUID)", context.requestId);
  }
  const { page, perPage, from, to } = parsePagination(params, AUDIT_PAGING);

  let query = supabase
    .from("api_request_audit_logs")
    .select(GLOBAL_AUDIT_SELECT, { count: "exact" })
    .eq("owner_user_id", principal.userId);

  if (params.key_id) query = query.eq("api_key_id", params.key_id);
  if (params.vault_id) query = query.eq("vault_id", params.vault_id);
  if (params.since) query = query.gte("created_at", params.since);
  if (params.until) query = query.lte("created_at", params.until);
  if (params.status) {
    const status = parseInt(params.status, 10);
    if (!isNaN(status)) query = query.eq("response_status", status);
  }

  const { data, error, count } = await fetchPage(query.order("created_at", { ascending: false }), from, to);
  if (error) throw error;

  return json(200, {
    data: data || [],
    meta: {
      request_id: context.requestId,
      total: count ?? 0,
      page,
      per_page: perPage,
    },
  });
}
