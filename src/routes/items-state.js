// PATCH /api/v1/vaults/:vaultId/items/state (refhub-io/refhub.io#447): a vault's papers' star
// (`important`) and reading status (`reading_state`) in one statement, for chosen papers or all of
// them. Both live on the vault's copy of a paper, so in a shared vault the change is for everyone in
// it. Editors and owners only. bibbi's "mark all the papers in this vault as read" runs through here.
import { resolveVaultAccess, vaultAccessErrorMessage } from "../auth.js";
import { errorResponse, json, parseJsonBody } from "../http.js";
import { touchVaultUpdatedAt } from "./utils.js";

export const READING_STATES = ["unread", "skimmed", "read"];
export const MAX_STATE_ITEMS = 500;

/**
 * The body, checked: exactly one of item_ids (1–500 ids) or all: true, and at least one of
 * reading_state or important.
 * @param {Record<string, unknown>} body
 * @returns {{ ok: true; itemIds: string[] | null; changes: { reading_state?: string; important?: boolean } } | { ok: false; message: string }}
 */
export function parseItemStates(body) {
  const hasIds = body.item_ids !== undefined;
  const all = body.all === true;
  if (hasIds === all) return { ok: false, message: "Give either item_ids or all: true" };
  /** @type {string[] | null} */
  let itemIds = null;
  if (hasIds) {
    const ids = body.item_ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_STATE_ITEMS || !ids.every((id) => typeof id === "string" && id)) {
      return { ok: false, message: `item_ids must be 1 to ${MAX_STATE_ITEMS} paper ids` };
    }
    itemIds = [...new Set(/** @type {string[]} */ (ids))];
  }
  /** @type {{ reading_state?: string; important?: boolean }} */
  const changes = {};
  if (body.reading_state !== undefined) {
    if (typeof body.reading_state !== "string" || !READING_STATES.includes(body.reading_state)) {
      return { ok: false, message: `reading_state must be one of ${READING_STATES.join(", ")}` };
    }
    changes.reading_state = body.reading_state;
  }
  if (body.important !== undefined) {
    if (typeof body.important !== "boolean") return { ok: false, message: "important must be true or false" };
    changes.important = body.important;
  }
  if (!Object.keys(changes).length) return { ok: false, message: "Give reading_state, important, or both" };
  return { ok: true, itemIds, changes };
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleUpdateItemStates(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);

  const parsed = parseJsonBody(event);
  if (!parsed.ok) return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  const body = parseItemStates(parsed.value || {});
  if (!body.ok) return errorResponse(400, "invalid_body", body.message, context.requestId);

  if (body.itemIds) {
    const { data: found, error } = await supabase.from("vault_publications").select("id").eq("vault_id", vaultId).in("id", body.itemIds);
    if (error) throw error;
    const missing = body.itemIds.length - (found ?? []).length;
    if (missing > 0) return errorResponse(404, "item_not_found", `${missing} of these papers aren't in this vault`, context.requestId);
  }

  let update = supabase.from("vault_publications").update(body.changes).eq("vault_id", vaultId);
  if (body.itemIds) update = update.in("id", body.itemIds);
  const { data: updated, error: updateError } = await update.select("id");
  if (updateError) throw updateError;

  await touchVaultUpdatedAt(supabase, vaultId);
  return json(200, { data: { updated: (updated ?? []).length }, meta: { request_id: context.requestId, vault_id: vaultId } });
}
