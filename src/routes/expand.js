// POST /vaults/:vaultId/expand (cascading citation expansion): one source of one round. Owners
// only (a fork you own counts). Seeds are papers the caller can read (row-level security), at most
// MAX_EXPAND_SEEDS; left out, the vault's own papers if there are that few. A provider's refusal
// is this source's error, so the other sources of the round stand.
import { getSupabaseAdmin, resolveVaultAccess } from "../auth.js";
import { getConfig } from "../config.js";
import { errorResponse, json, parseJsonBody } from "../http.js";
import { loadProviderKeys } from "../providerKeys.js";
import { expandSource, scoreSimilarity } from "../expand/expand.js";
import { MAX_EXPAND_SEEDS } from "../expand/limits.js";
import { buildExpandDeps } from "../expand/providers.js";
import { normalizeExpandRequest } from "../expand/request.js";

const PAPER_COLUMNS = "id, doi, title, year";
const PAGE = 1000;

/** Every paper in the vault (for the in-vault flags), a page of 1000 at a time. */
async function readVaultPapers(/** @type {any} */ supabase, /** @type {string} */ vaultId) {
  /** @type {any[]} */
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from("vault_publications").select(PAPER_COLUMNS).eq("vault_id", vaultId).order("id").range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

/** A provider's or our own coded error as this source's answer. */
function providerError(/** @type {any} */ error, /** @type {string} */ requestId) {
  const code = String(error?.code ?? "");
  if (/rate_limited$|budget_exhausted$/.test(code)) return errorResponse(429, code, error.message, requestId);
  if (code === "openalex_unavailable") return errorResponse(503, code, error.message, requestId);
  if (/^(openalex|semantic_scholar)_/.test(code)) return errorResponse(Number(error.status) >= 400 && Number(error.status) < 600 ? Number(error.status) : 502, code, error.message, requestId);
  return null;
}

/**
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').Supabase} supabase
 * @param {string} vaultId
 */
export async function handleExpand(context, event, principal, supabase, vaultId) {
  const parsed = parseJsonBody(event);
  if (!parsed.ok) return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  const request = normalizeExpandRequest(parsed.value || {});
  if ("error" in request) return errorResponse(400, request.error, request.message, context.requestId);
  const { source, seeds, topic, papers } = request.value;

  const access = await resolveVaultAccess(supabase, principal, vaultId, "viewer");
  if (!access.ok) return errorResponse(access.status, access.code, "You can't reach this vault", context.requestId);
  if (access.permission !== "owner") return errorResponse(403, "not_vault_owner", "Only the vault's owner can expand it", context.requestId);

  const vaultPapers = await readVaultPapers(supabase, vaultId);
  /** @type {any[] | null} */
  let seedPapers = null;
  if (seeds) {
    const { data, error } = await supabase.from("vault_publications").select(PAPER_COLUMNS).in("id", seeds);
    if (error) throw error;
    seedPapers = data ?? [];
  } else if (!topic) {
    if (vaultPapers.length > MAX_EXPAND_SEEDS) {
      return errorResponse(400, "seeds_required", `Pick up to ${MAX_EXPAND_SEEDS} papers to expand from (provider limits)`, context.requestId);
    }
    seedPapers = vaultPapers;
  }

  const config = getConfig();
  // The rate limit, the shared budget and users' own provider keys are readable by the service role
  // alone (as on /semantic-scholar/*); the vault was read above as the user.
  const admin = getSupabaseAdmin();
  const providers = { supabase: admin, userId: principal?.userId, config, keys: await loadProviderKeys(admin, principal?.userId) };
  try {
    if (source === "similarity") {
      const { scores, meta } = await scoreSimilarity({ deps: buildExpandDeps(providers), seeds: seedPapers ?? [], papers: papers ?? [] });
      return json(200, { data: scores.map((similarity) => ({ similarity })), meta: { request_id: context.requestId, vault_id: vaultId, ...meta } });
    }
    const { candidates, meta } = await expandSource({ deps: buildExpandDeps(providers), source, seeds: seedPapers, topic, vaultPapers });
    return json(200, { data: candidates, meta: { request_id: context.requestId, vault_id: vaultId, ...meta } });
  } catch (caught) {
    const answer = providerError(caught, context.requestId);
    if (answer) return answer;
    throw caught;
  }
}
