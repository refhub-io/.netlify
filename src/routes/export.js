import { resolveVaultAccess, vaultAccessErrorMessage } from "../auth.js";
import { serializeVaultExport } from "../export.js";
import { errorResponse, text } from "../http.js";
import { loadVaultContents } from "./vaults.js";

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleExportVault(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "viewer");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const format = event.queryStringParameters?.format || "json"; // json or bibtex: the route's schema (#101)

  const contents = await loadVaultContents(supabase, vaultId, principal.userId);
  const payload = {
    vault: access.vault,
    exported_at: new Date().toISOString(),
    ...contents,
  };

  const serialized = serializeVaultExport(format, payload);
  return text(200, serialized.body, {
    "content-type": serialized.contentType,
    "content-disposition": `attachment; filename="vault-${vaultId}.${serialized.extension}"`,
    "x-refhub-request-id": context.requestId,
  });
}
