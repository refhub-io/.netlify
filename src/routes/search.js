/**
 * V2 search, stats, and changes route handlers.
 *
 * Covered endpoints:
 *   GET /api/v1/vaults/:vaultId/items    handleSearchItems   (paginated, filterable)
 *   GET /api/v1/vaults/:vaultId/search   handleSearchItems   (alias)
 *   GET /api/v1/vaults/:vaultId/stats    handleGetVaultStats
 *   GET /api/v1/vaults/:vaultId/changes  handleGetVaultChanges
 */

import { resolveVaultAccess, vaultAccessErrorMessage } from "../auth.js";
import { json, errorResponse } from "../http.js";
import { READABLE_PAPERS, VAULT_PUBLICATION_SELECT, completePapers, fetchAllRows, fetchPage, fetchRelationsTouching, fetchRowsForIds, parsePagination, stripDoiPrefix } from "./utils.js";

const VALID_SORT_FIELDS = ["created_at", "updated_at", "year", "title"];

// ─── Search / item listing ────────────────────────────────────────────────────

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleSearchItems(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "viewer");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const params = (event && event.queryStringParameters) || {};
  const { page, perPage, from, to } = parsePagination(params, { defaultPerPage: 25, maxPerPage: 100 });
  const requestedSort = params.sort ?? "";
  const sortField = VALID_SORT_FIELDS.includes(requestedSort) ? requestedSort : "created_at";
  const ascending = params.order === "asc";

  // Tag filter: resolve item IDs that carry this tag
  /** @type {string[] | null} */
  let tagFilterIds = null;
  const tag = params.tag || params.tag_id;
  if (tag) {
    const { data: taggedItems, error: tagError } = await supabase
      .from("publication_tags")
      .select("vault_publication_id")
      .eq("tag_id", tag)
      // A vault's papers are its copies: a link to a library paper (publication_id) names none.
      .not("vault_publication_id", "is", null);

    if (tagError) throw tagError;

    tagFilterIds = (taggedItems || []).map((t) => t.vault_publication_id).filter((id) => typeof id === "string");

    // Short-circuit: tag exists but no items carry it
    if (tagFilterIds.length === 0) {
      return json(200, {
        data: [],
        meta: { request_id: context.requestId, vault_id: vaultId, total: 0, page, per_page: perPage },
      });
    }
  }

  // Words (refhub-io/refhub.io#447): search_vault_paper_ids finds the papers with every word of q, or
  // the most of them, best first, in what the caller may read. The other filters apply on top, and
  // the results keep that order unless a sort is asked for.
  if (params.q && params.q.trim()) {
    const { data: hits, error: searchError } = await supabase.rpc("search_vault_paper_ids", { p_vault_id: vaultId, p_query: params.q });
    if (searchError) throw searchError;
    let ids = (hits ?? []).map((hit) => String(hit.id));
    if (tagFilterIds) {
      const tagged = new Set(tagFilterIds);
      ids = ids.filter((id) => tagged.has(id));
    }
    if (ids.length === 0) {
      return json(200, { data: [], meta: { request_id: context.requestId, vault_id: vaultId, total: 0, page, per_page: perPage } });
    }
    const rank = new Map(ids.map((id, i) => [id, i]));
    const fetched = await fetchRowsForIds(ids, (batch) => withFilters(supabase.from(READABLE_PAPERS).select(VAULT_PUBLICATION_SELECT).eq("vault_id", vaultId).in("id", batch), params).order("id", { ascending: true }));
    const rows = fetched.filter((row) => rank.has(String(row.id)));
    const explicitSort = VALID_SORT_FIELDS.includes(requestedSort);
    rows.sort((a, b) => {
      if (!explicitSort) return (rank.get(String(a.id)) ?? 0) - (rank.get(String(b.id)) ?? 0);
      const x = /** @type {any} */ (a)[sortField];
      const y = /** @type {any} */ (b)[sortField];
      const order = x === y ? 0 : x === null || x === undefined ? 1 : y === null || y === undefined ? -1 : x < y ? -1 : 1;
      return (ascending ? order : -order) || String(a.id).localeCompare(String(b.id));
    });
    return json(200, {
      data: await completePapers(supabase, rows.slice(from, to + 1), principal.userId),
      meta: { request_id: context.requestId, vault_id: vaultId, total: rows.length, page, per_page: perPage },
    });
  }

  let query = withFilters(supabase
    .from(READABLE_PAPERS)
    .select(VAULT_PUBLICATION_SELECT, { count: "exact" })
    .eq("vault_id", vaultId), params);

  if (tagFilterIds) query = query.in("id", tagFilterIds);

  const { data, error, count } = await fetchPage(query.order(sortField, { ascending }).order("id", { ascending: true }), from, to);

  if (error) throw error;

  return json(200, {
    data: await completePapers(supabase, data || [], principal.userId),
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
 * The author, year, DOI and type filters of a search, on a query of the readable papers.
 * @template Q
 * @param {Q} query
 * @param {Record<string, string | undefined>} params
 * @returns {Q}
 */
function withFilters(query, params) {
  let q = /** @type {any} */ (query);
  if (params.author) {
    // authors is a text[] column; use array-containment (exact element match)
    q = q.contains("authors", [params.author]);
  }

  if (params.year) {
    const yr = parseInt(params.year, 10);
    if (!isNaN(yr)) q = q.eq("year", yr);
  }

  if (params.doi) {
    // DOIs are case-insensitive, and a caller may pass a doi.org URL or a `doi:` prefix. ilike with
    // LIKE's wildcards escaped is a case-insensitive exact match; PostgREST reads `*` as a wildcard
    // it can't escape, so a DOI with one (very rare) stays an exact, case-sensitive match.
    const doi = stripDoiPrefix(params.doi);
    q = doi.includes("*") ? q.eq("doi", doi) : q.ilike("doi", doi.replace(/[\\%_]/g, "\\$&"));
  }

  if (params.type) {
    q = q.eq("publication_type", params.type);
  }
  return q;
}

// ─── Stats ────────────────────────────────────────────────────────────────────

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 */
export async function handleGetVaultStats(supabase, principal, context, vaultId) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "viewer");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const [itemsResult, tagsResult, pubIdRows] = await Promise.all([
    supabase
      .from(READABLE_PAPERS)
      .select("id", { count: "exact", head: true })
      .eq("vault_id", vaultId),
    supabase
      .from("tags")
      .select("id", { count: "exact", head: true })
      .eq("vault_id", vaultId),
    // Every id, not the first 1000 (fetchAllRows).
    fetchAllRows(() => supabase.from(READABLE_PAPERS).select("id").eq("vault_id", vaultId).order("id", { ascending: true })),
  ]);

  if (itemsResult.error) throw itemsResult.error;
  if (tagsResult.error) throw tagsResult.error;

  const pubIds = pubIdRows.map((p) => p.id);
  // Relations with the vault's items on either side, each counted once, in batches of ids.
  const relationCount = pubIds.length > 0 ? (await fetchRelationsTouching(supabase, pubIds, "id")).length : 0;

  return json(200, {
    data: {
      vault_id: vaultId,
      item_count: itemsResult.count ?? 0,
      tag_count: tagsResult.count ?? 0,
      relation_count: relationCount,
    },
    meta: { request_id: context.requestId },
  });
}

// ─── Changes ─────────────────────────────────────────────────────────────────

/** The changes feed's pages: everything up to PostgREST's 1,000 rows by default. */
export const CHANGES_PAGING = { defaultPerPage: 1000, maxPerPage: 1000 };

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleGetVaultChanges(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "viewer");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const params = (event && event.queryStringParameters) || {};
  if (!params.since) {
    return errorResponse(400, "invalid_query", "Query param since is required (ISO-8601)", context.requestId);
  }

  const sinceDate = new Date(params.since);
  if (isNaN(sinceDate.getTime())) {
    return errorResponse(400, "invalid_query", "since must be a valid ISO-8601 timestamp", context.requestId);
  }

  // Paged (#101): up to 1,000 a page, which is everything for most vaults, as before; past that,
  // meta.total says there's more, where PostgREST used to stop at 1,000 rows without saying so.
  const { page, perPage, from, to } = parsePagination(params, CHANGES_PAGING);
  const { data, error, count } = await fetchPage(supabase
    .from(READABLE_PAPERS)
    .select(VAULT_PUBLICATION_SELECT, { count: "exact" })
    .eq("vault_id", vaultId)
    .gt("updated_at", sinceDate.toISOString())
    .order("updated_at", { ascending: true })
    .order("id", { ascending: true }), from, to);

  if (error) throw error;

  return json(200, {
    data: await completePapers(supabase, data || [], principal.userId),
    meta: {
      request_id: context.requestId,
      vault_id: vaultId,
      total: count ?? 0,
      page,
      per_page: perPage,
      since: sinceDate.toISOString(),
    },
  });
}
