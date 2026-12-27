// GET /api/v1/search: everything the caller may read (their library, their vaults and vaults shared
// with them), searched and paged by refhub.io's list_library_papers, the function behind the web
// app's All papers (refhub-io/.netlify#102). One entry per paper, with the vaults holding a copy.
//
// A key limited to some vaults passes them as the function's p_vault_ids: the list then holds only
// the copies in those vaults (no library records, nothing naming another vault), and meta.scope
// says so. The function reads as the caller (auth.uid()), so this route needs the user-scoped
// client; with the service role it would find nothing, and it refuses rather than answer empty.
import { json, errorResponse } from "../http.js";
import { paperFields } from "../schemas/papers.js";
import { fetchRowsForIds, stripDoiPrefix } from "./utils.js";

const DEFAULT_PER_PAGE = 25;
const MAX_PER_PAGE = 100;
/** The API's sort names, and list_library_papers' names for them. */
const SORTS = /** @type {const} */ ({ created_at: "created", year: "year", title: "title" });
const SCOPE_NOTE = "this key can only read these vaults: papers in other vaults, or in no vault, are not searched";
const PAPER_FIELDS = [...Object.keys(paperFields), "created_at", "updated_at"];

/** @typedef {{ field: string; operator: string; value: string }} FilterRule */

/**
 * The list's filter rules (refhub.io's paper_filter_matches) for the search's filters. An author's
 * words each must appear among the paper's authors, in any order, as the vault search matches them.
 * @param {Record<string, string | undefined>} params
 * @returns {FilterRule[]}
 */
export function libraryFilters(params) {
  /** @type {FilterRule[]} */
  const rules = [];
  for (const word of String(params.author ?? "").split(/\s+/).filter(Boolean)) rules.push({ field: "authors", operator: "contains", value: word });
  if (params.year) rules.push({ field: "year", operator: "equals", value: String(params.year) });
  if (params.doi && params.doi.trim()) rules.push({ field: "doi", operator: "equals", value: stripDoiPrefix(params.doi) });
  if (params.tag) rules.push({ field: "tags", operator: "contains", value: params.tag });
  if (params.type) rules.push({ field: "publication_type", operator: "equals", value: params.type });
  return rules;
}

/** @param {{ k: string; id: string } | null | undefined} cursor */
const encodeCursor = (cursor) => (cursor ? Buffer.from(JSON.stringify(cursor)).toString("base64url") : null);

/** @param {string} value @returns {{ k: string; id: string } | null} */
function decodeCursor(value) {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    return parsed && typeof parsed.k === "string" && typeof parsed.id === "string" ? { k: parsed.k, id: parsed.id } : null;
  } catch {
    return null;
  }
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleSearchLibrary(supabase, principal, context, event) {
  if (!(/** @type {any} */ (supabase).actsAsUser)) {
    return errorResponse(503, "search_unavailable", "searching all papers needs the server to act as you, and it can't right now", context.requestId);
  }
  const params = (event && event.queryStringParameters) || {};
  let after = null;
  if (params.cursor) {
    after = decodeCursor(params.cursor);
    if (!after) return errorResponse(400, "invalid_query", "cursor isn't one this search gave", context.requestId);
  }
  const perPage = Math.min(MAX_PER_PAGE, Math.max(1, parseInt(params.per_page ?? "", 10) || DEFAULT_PER_PAGE));
  const sort = SORTS[/** @type {keyof typeof SORTS} */ (params.sort)] ?? "created";
  const scope = principal.restrictedVaultIds ? [...principal.restrictedVaultIds].sort() : null;

  const { data, error } = await supabase.rpc("list_library_papers", {
    p_query: params.q && params.q.trim() ? params.q : undefined,
    p_filters: libraryFilters(params),
    p_sort: sort,
    p_direction: params.order === "asc" ? "asc" : "desc",
    p_after: after,
    p_limit: perPage,
    p_vault_ids: scope ?? undefined, // left out: no scope (NULL)
  });
  if (error) throw error;
  const result = /** @type {any} */ (data) ?? {};
  /** @type {Record<string, any>[]} */
  const papers = result.papers ?? [];
  /** @type {Record<string, string[]>} */
  const vaultsByEntry = result.vaults ?? {};
  /** @type {Record<string, string[]>} */
  const copiesByEntry = result.copies ?? {};

  // Which vault each copy is in, and the vaults' names: read as the caller.
  const copyIds = [...new Set(Object.values(copiesByEntry).flat())];
  const vaultIds = [...new Set(Object.values(vaultsByEntry).flat())];
  const [copyRows, vaultRows] = await Promise.all([
    copyIds.length ? fetchRowsForIds(copyIds, (batch) => supabase.from("vault_publications").select("id, vault_id").in("id", batch)) : [],
    vaultIds.length ? fetchRowsForIds(vaultIds, (batch) => supabase.from("vaults").select("id, name").in("id", batch)) : [],
  ]);
  const vaultOfCopy = new Map(copyRows.map((row) => [String(row.id), String(row.vault_id)]));
  const vaultName = new Map(vaultRows.map((row) => [String(row.id), String(row.name)]));

  const entries = papers.map((paper) => {
    const entryId = String(paper.id);
    /** @type {Record<string, unknown>} */
    const fields = {};
    for (const name of PAPER_FIELDS) if (paper[name] !== undefined) fields[name] = paper[name];
    return {
      id: entryId,
      is_library_record: Boolean(paper.is_library_record),
      ...fields,
      vaults: (vaultsByEntry[entryId] ?? []).map((id) => ({ id, name: vaultName.get(id) ?? null })),
      copies: (copiesByEntry[entryId] ?? []).map((id) => ({ id, vault_id: vaultOfCopy.get(id) ?? null })),
      tag_ids: result.tags?.[entryId] ?? [],
      relation_count: Number(result.relation_counts?.[entryId] ?? 0),
    };
  });

  return json(200, {
    data: entries,
    meta: {
      request_id: context.requestId,
      total: Number(result.total ?? 0),
      per_page: perPage,
      next_cursor: encodeCursor(result.next_cursor),
      scope: scope ? { vault_ids: scope, note: SCOPE_NOTE } : { vaults: "all" },
    },
  });
}
