/**
 * Shared constants and helpers used across V2 route modules.
 *
 * The single copy of each: src/handler.js only routes, and every route
 * module imports what it needs from here (#45).
 */
import { errorResponse } from "../http.js";

export const VAULT_SELECT =
  "id, user_id, name, description, color, public_slug, category, abstract, created_at, updated_at, visibility, archived_at, bibbi_allowed";

// The column lists are literal strings, so Supabase's types parse them: each select is checked
// against the schema, and its rows come back typed. The field arrays are derived from them.

/** A paper's bibliographic columns. */
export const PUBLICATION_SELECT =
  "title, authors, year, journal, volume, issue, pages, doi, url, abstract, pdf_url, bibtex_key, publication_type, notes, booktitle, chapter, edition, editor, howpublished, institution, number, organization, publisher, school, series, type, eid, isbn, issn, keywords, reading_state, important";

export const PUBLICATION_FIELDS = PUBLICATION_SELECT.split(", ");

/** A vault copy's own columns, then its bibliographic ones. */
/**
 * The papers a caller may read (#463): their own vaults, vaults shared with them and public vaults,
 * with notes, reading_state and important blanked unless they belong to the vault. Reads a viewer
 * can make go through it; vault_publications itself is for the vault's members and for writes.
 */
export const READABLE_PAPERS = "readable_vault_publications";

export const VAULT_PUBLICATION_SELECT = /** @type {const} */ (
  `id, vault_id, original_publication_id, created_by, updated_by, version, created_at, updated_at, detached_at, section_id, section_position, featured, featured_note, ${PUBLICATION_SELECT}`
);

export const VAULT_PUBLICATION_FIELDS = VAULT_PUBLICATION_SELECT.split(", ");

/**
 * Pick only the allowed publication fields from an arbitrary input object.
 * Always sets default arrays for authors / editor / keywords and defaults
 * publication_type to 'article' if absent.
 * @param {Record<string, unknown>} input
 * @returns {import('../types.js').PaperFields}
 */
export function pickPublicationFields(input) {
  /** @type {Record<string, unknown>} */
  const row = {};
  for (const field of PUBLICATION_FIELDS) {
    if (input[field] !== undefined) {
      row[field] = input[field];
    }
  }
  if (!row.authors) row.authors = [];
  if (!row.editor) row.editor = [];
  if (!row.keywords) row.keywords = [];
  if (!row.publication_type) row.publication_type = "article";
  return /** @type {import('../types.js').PaperFields} */ (row);
}

/**
 * Same field allow-list as pickPublicationFields, but for partial updates:
 * only fields actually present in the input are included, with no defaults
 * applied. pickPublicationFields' defaults (empty arrays, 'article' type)
 * are correct for creating a new row but wipe existing values when reused
 * for a partial update, since any field the caller omits should stay
 * untouched.
 * @param {Record<string, unknown>} input
 * @returns {import('../types.js').PaperFields}
 */
export function pickPublicationFieldsForUpdate(input) {
  /** @type {Record<string, unknown>} */
  const row = {};
  for (const field of PUBLICATION_FIELDS) {
    if (input[field] !== undefined) {
      row[field] = input[field];
    }
  }
  return /** @type {import('../types.js').PaperFields} */ (row);
}

/**
 * Validate that all provided tag IDs belong to the given vault.
 * Throws an error with code 'invalid_tag_ids' if any are missing.
 * Returns the original tagIds array unchanged on success.
 * @param {import('../types.js').Supabase} supabase
 * @param {string} vaultId
 * @param {string[] | null | undefined} tagIds
 * @returns {Promise<string[]>}
 */
export async function validateVaultTagIds(supabase, vaultId, tagIds) {
  if (!tagIds || tagIds.length === 0) return [];

  const { data, error } = await supabase
    .from("tags")
    .select("id")
    .eq("vault_id", vaultId)
    .in("id", tagIds);

  if (error) throw error;

  const found = new Set((data || []).map((t) => t.id));
  const missing = tagIds.filter((id) => !found.has(id));
  if (missing.length > 0) {
    const err = /** @type {import('../types.js').CodedError} */ (new Error(`Unknown vault tag ids: ${missing.join(", ")}`));
    err.code = "invalid_tag_ids";
    throw err;
  }

  return tagIds;
}

/**
 * Enriches vault_publications rows with drive_pdf_url — the Google-Drive-
 * stored copy of the PDF (publication_pdf_assets.stored_pdf_url) — kept
 * separate from pdf_url (the publisher-hosted link entered/imported as
 * bibliographic metadata). A Drive file is a storage asset, not metadata,
 * and publication_pdf_assets is keyed per uploading user, so folding it
 * into the shared pdf_url column would leak one user's private Drive link
 * into a field every vault collaborator sees.
 *
 * Scoped to userId: publication_pdf_assets' own RLS policy restricts SELECT
 * to `user_id = auth.uid()`, and the frontend's equivalent query relies
 * entirely on that RLS to limit results to the caller's own uploads (it has
 * no explicit user_id filter in the JS). This backend runs under the
 * service-role key, which bypasses RLS — without an explicit userId filter
 * here, any vault collaborator with read access would see every uploader's
 * Drive link, not just their own. This must stay an explicit filter, not a
 * default, since there is no RLS backstop on this code path.
 * @template {{ id: string; original_publication_id?: string | null }} T
 * @param {import('../types.js').Supabase} supabase
 * @param {T[] | null | undefined} items
 * @param {string} userId
 * @returns {Promise<(T & { drive_pdf_url: string | null })[]>}
 */
export async function attachDrivePdfUrls(supabase, items, userId) {
  if (!items || items.length === 0) return [];

  const vaultPublicationIds = items.map((item) => item.id).filter(Boolean);
  const originalPublicationIds = [
    ...new Set(items.map((item) => item.original_publication_id).filter((id) => typeof id === "string")),
  ];

  // In batches: a whole vault's ids don't fit in one URL.
  const [vaultAssets, publicationAssets] = await Promise.all([
    fetchRowsForIds(vaultPublicationIds, (batch) => supabase
      .from("publication_pdf_assets")
      .select("id, vault_publication_id, stored_pdf_url")
      .in("vault_publication_id", batch)
      .eq("user_id", userId)
      .eq("storage_provider", "google_drive")
      .eq("status", "stored")
      .order("id", { ascending: true })),
    fetchRowsForIds(originalPublicationIds, (batch) => supabase
      .from("publication_pdf_assets")
      .select("id, publication_id, stored_pdf_url")
      .in("publication_id", batch)
      .is("vault_publication_id", null)
      .eq("user_id", userId)
      .eq("storage_provider", "google_drive")
      .eq("status", "stored")
      .order("id", { ascending: true })),
  ]);
  const vaultAssetsResult = { data: vaultAssets };
  const publicationAssetsResult = { data: publicationAssets };

  /** @type {Map<string, string | null>} */
  const byPublicationId = new Map();
  for (const row of publicationAssetsResult.data || []) {
    if (row.publication_id) byPublicationId.set(row.publication_id, row.stored_pdf_url ?? null);
  }

  /** @type {Map<string, string | null>} */
  const byVaultPublicationId = new Map();
  for (const row of vaultAssetsResult.data || []) {
    if (row.vault_publication_id) byVaultPublicationId.set(row.vault_publication_id, row.stored_pdf_url ?? null);
  }

  return items.map((item) => ({
    ...item,
    drive_pdf_url:
      byVaultPublicationId.get(item.id) ??
      (item.original_publication_id ? byPublicationId.get(item.original_publication_id) : null) ??
      null,
  }));
}

/**
 * Papers as every response gives them (refhub-io/.netlify#101): each with its tag ids in this vault
 * (\`tag_ids\`, sorted, [] when none) and the caller's own Drive copy of its PDF (\`drive_pdf_url\`, null
 * when none). Read in batches, so a whole vault's papers fit.
 * @template {{ id: string; original_publication_id?: string | null }} T
 * @param {import('../types.js').Supabase} supabase
 * @param {T[]} items
 * @param {string} userId
 * @returns {Promise<(T & { tag_ids: string[]; drive_pdf_url: string | null })[]>}
 */
export async function completePapers(supabase, items, userId) {
  if (!items || items.length === 0) return [];
  const ids = items.map((item) => item.id).filter(Boolean);
  const [withPdfs, links] = await Promise.all([
    attachDrivePdfUrls(supabase, items, userId),
    fetchRowsForIds(ids, (batch) => supabase
      .from("publication_tags")
      .select("vault_publication_id, tag_id")
      .in("vault_publication_id", batch)
      .order("tag_id", { ascending: true })),
  ]);
  /** @type {Map<string, string[]>} */
  const tagsByPaper = new Map();
  for (const link of /** @type {{ vault_publication_id: string; tag_id: string }[]} */ (links ?? [])) {
    tagsByPaper.set(link.vault_publication_id, [...(tagsByPaper.get(link.vault_publication_id) ?? []), link.tag_id]);
  }
  return withPdfs.map((item) => ({ ...item, tag_ids: (tagsByPaper.get(item.id) ?? []).sort(), drive_pdf_url: item.drive_pdf_url ?? null }));
}

/**
 * Touch vaults.updated_at so the existing DB trigger (update_vaults_updated_at)
 * fires and stamps now() — making all item/tag/relation writes reflect on
 * the vault's modification timestamp.
 *
 * We write updated_at explicitly; the BEFORE UPDATE trigger overwrites it
 * with now(), which is fine — the important thing is that the trigger fires.
 *
 * Errors are logged but do NOT propagate — a failure here must never abort
 * the parent operation.
 * @param {import('../types.js').Supabase} supabase
 * @param {string} vaultId
 * @returns {Promise<void>}
 */
export async function touchVaultUpdatedAt(supabase, vaultId) {
  const { error } = await supabase
    .from("vaults")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", vaultId);

  if (error) {
    console.error("touchVaultUpdatedAt failed", { vaultId, code: error.code, message: error.message });
  }
}

/**
 * Creates a paper in a vault for `actorUserId`, in one transaction: its canonical record and the
 * vault's copy, or neither (refhub.io's create_vault_publication_as(), which also checks that the
 * user can edit the vault). Returns the copy with VAULT_PUBLICATION_SELECT's fields.
 * @param {import('../types.js').Supabase} supabase
 * @param {string} vaultId
 * @param {import('../types.js').PaperFields} data the paper's fields (curation fields too: the function copies them)
 * @param {string} actorUserId
 * @param {string[]} [tagIds] tags of the vault to give the paper, in the same transaction
 * @returns {Promise<import('../types.js').Item>}
 */
export async function createVaultPublicationAs(supabase, vaultId, data, actorUserId, tagIds = []) {
  // A user-scoped client (#49) calls the web app's create_vault_publication(), which takes the user
  // from the session; the service role names the user with create_vault_publication_as(). Same
  // function underneath, same permission check.
  const { data: created, error } = supabase.actsAsUser
    ? await supabase.rpc("create_vault_publication", { p_vault_id: vaultId, p_data: data, p_tag_ids: tagIds })
    : await supabase.rpc("create_vault_publication_as", {
      p_vault_id: vaultId,
      p_data: data,
      p_tag_ids: tagIds,
      p_actor_user_id: actorUserId,
    });
  if (error) throw error;
  // The function returns JSON: { publication: the copy's row, publication_tags }.
  const row = /** @type {{ publication?: Record<string, unknown> } | null} */ (created)?.publication;
  if (!row) throw new Error("create_vault_publication returned no paper");
  return /** @type {import('../types.js').Item} */ (Object.fromEntries(VAULT_PUBLICATION_FIELDS.map((field) => [field, row[field] ?? null])));
}

/**
 * Applies a patch to a vault paper through the sync rule (canonical record and other copies),
 * as the web app does. A user-scoped client calls update_vault_publication(), which checks the
 * session's user can edit the paper; the service role calls update_vault_publication_with_rollup()
 * for the named user. Returns `{ error }`.
 * @param {import('../types.js').Supabase} supabase
 * @param {{ itemId: string; vaultId: string; patch: import('../types.js').PaperFields; actorUserId: string }} options
 * @returns {Promise<{ error: import('@supabase/supabase-js').PostgrestError | null }>}
 */
export async function updateVaultPublicationAs(supabase, { itemId, vaultId, patch, actorUserId }) {
  if (supabase.actsAsUser) {
    const { error } = await supabase.rpc("update_vault_publication", { p_vault_publication_id: itemId, p_patch: patch });
    return { error };
  }
  const { error } = await supabase.rpc("update_vault_publication_with_rollup", {
    p_vault_publication_id: itemId,
    p_vault_id: vaultId,
    p_patch: patch,
    p_actor_user_id: actorUserId,
  });
  return { error };
}

/**
 * The paging contract of every list endpoint: `page` (from 1) and `per_page`, with `limit` as a
 * deprecated alias for `per_page`. A missing, zero or malformed size falls back to the endpoint's
 * default; sizes are capped at its maximum. Returns the 0-based row range for `.range(from, to)`.
 * @param {Record<string, string | undefined> | null | undefined} params
 * @param {{ defaultPerPage: number; maxPerPage: number }} limits
 * @returns {{ page: number; perPage: number; from: number; to: number }}
 */
export function parsePagination(params, { defaultPerPage, maxPerPage }) {
  const query = params || {};
  const page = Math.max(1, parseInt(query.page ?? "", 10) || 1);
  const requested = parseInt(query.per_page || query.limit || "", 10);
  const perPage = Math.min(maxPerPage, Math.max(1, requested || defaultPerPage));
  const from = (page - 1) * perPage;
  return { page, perPage, from, to: from + perPage - 1 };
}

/**
 * Runs a counted, ordered list query for rows from..to. When the page starts past the last row,
 * PostgREST answers 416 (range not satisfiable) and supabase-js reports it as an error; that's an
 * empty page, so run the query again for one row to get the real total, and return no rows.
 */
// Large vaults (#: 900 papers, 11,000 tag links) hit two PostgREST limits: an id list in the URL
// past ~250 uuids is "414 URI too long", and a response stops at max_rows (1000) without saying so.
// These read in batches of ids and in pages of rows, so a vault's size never changes the answer.
export const ID_BATCH = 150;
export const PAGE_ROWS = 1000;

/** Every row `makeQuery()` matches, a page at a time. The query must be ordered, so pages don't overlap. * @template T
 * @param {() => { range(from: number, to: number): PromiseLike<{ data: T[] | null; error: unknown }> }} makeQuery
 * @returns {Promise<T[]>}
 */
export async function fetchAllRows(makeQuery) {
  /** @type {T[]} */
  const rows = [];
  for (let from = 0; ; from += PAGE_ROWS) {
    const { data, error } = await makeQuery().range(from, from + PAGE_ROWS - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_ROWS) return rows;
  }
}

/** fetchAllRows for each batch of `ids`: `makeQuery(batch)` filters by that batch. * @template T
 * @param {string[]} ids
 * @param {(batch: string[]) => { range(from: number, to: number): PromiseLike<{ data: T[] | null; error: unknown }> }} makeQuery
 * @returns {Promise<T[]>}
 */
export async function fetchRowsForIds(ids, makeQuery) {
  /** @type {T[]} */
  const rows = [];
  for (let i = 0; i < ids.length; i += ID_BATCH) {
    const batch = ids.slice(i, i + ID_BATCH);
    rows.push(...await fetchAllRows(() => makeQuery(batch)));
  }
  return rows;
}

const COUNT_CONCURRENCY = 8;

/**
 * Each vault's paper count, as a Map of vault id to count: one `count: "exact", head: true`
 * request per vault, a few at a time, so no rows are transferred. Counting fetched rows instead
 * undercounts: PostgREST returns at most 1000 rows, so once a user's vaults held more than 1000
 * papers between them, the vault list's item_count values summed to 1000.
 * @param {import('../types.js').Supabase} supabase
 * @param {string[]} vaultIds
 * @returns {Promise<Map<string, number>>}
 */
export async function countItemsPerVault(supabase, vaultIds) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (let start = 0; start < vaultIds.length; start += COUNT_CONCURRENCY) {
    const batch = vaultIds.slice(start, start + COUNT_CONCURRENCY);
    const results = await Promise.all(batch.map((vaultId) =>
      supabase.from(READABLE_PAPERS).select("id", { count: "exact", head: true }).eq("vault_id", vaultId)));
    results.forEach((result, index) => {
      if (result.error) throw result.error;
      counts.set(batch[index], result.count ?? 0);
    });
  }
  return counts;
}

/**
 * The relations with any of `publicationIds` on either side, once each, ordered by created_at then
 * id. `refine(query)` adds filters (e.g. a relation type). Replaces an .or() of two conditions per
 * paper, which a large vault turns into a URL PostgREST refuses.
 *
 * The query builder's type follows the `select` string, which is only known at run time, so
 * `refine` takes and returns it untyped.
 * @param {import('../types.js').Supabase} supabase
 * @param {string[]} publicationIds
 * @param {string} select Columns to read; must include id and created_at.
 * @param {(query: any) => any} [refine]
 * @returns {Promise<Array<{ id: string; created_at?: string | null } & Record<string, unknown>>>}
 */
export async function fetchRelationsTouching(supabase, publicationIds, select, refine = (query) => query) {
  /** @type {Map<string, { id: string; created_at?: string | null } & Record<string, unknown>>} */
  const byId = new Map();
  for (const side of ["publication_id", "related_publication_id"]) {
    const rows = await fetchRowsForIds(publicationIds, (batch) =>
      refine(supabase.from("publication_relations").select(select).in(side, batch)).order("id", { ascending: true }));
    for (const row of rows) byId.set(row.id, row);
  }
  return [...byId.values()].sort((a, b) =>
    String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")) || String(a.id).localeCompare(String(b.id)));
}

/**
 * @template T
 * @param {{ range(from: number, to: number): PromiseLike<{ data: T[] | null; error: unknown; count: number | null; status: number }> }} query
 * @param {number} from
 * @param {number} to
 * @returns {Promise<{ data: T[] | null; error: unknown; count: number | null }>}
 */
export async function fetchPage(query, from, to) {
  const { data, error, count, status } = await query.range(from, to);
  if (status !== 416) return { data, error, count };
  const first = await query.range(0, 0);
  if (first.error) return { data: null, error: first.error, count: null };
  return { data: [], error: null, count: first.count ?? 0 };
}

/**
 * What a per-entry error says to the client, by its code, never its database text (#12): that names
 * tables and constraints. The cause is for the logs.
 */
export function entryErrorMessage(/** @type {unknown} */ err, fallback = "Could not save this entry") {
  const code = /** @type {{ code?: string } | null | undefined} */ (err)?.code;
  if (code === "42501") return "You can't add papers to this vault";
  if (code === "23505") return "Already in this vault";
  return fallback;
}

// ─── DOIs and duplicates ─────────────────────────────────────────────────────
// Kept in step with refhub.io's src/lib/dupeDetection.ts: the same normalized DOI is the same
// paper, the web app's one "definite duplicate" rule.

/**
 * A DOI without its resolver or `doi:` prefix, trimmed; case kept.
 * @param {string | null | undefined} doi
 */
export function stripDoiPrefix(doi) {
  if (!doi) return "";
  return doi
    .trim()
    .replace(/^https?:\/\/(dx\.|www\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .trim();
}

/**
 * The comparable form of a DOI: prefixes stripped and lowercased (DOIs are case-insensitive).
 * @param {string | null | undefined} doi
 */
export function normalizeDoi(doi) {
  return stripDoiPrefix(doi).toLowerCase();
}

/** @typedef {{ id: string; title: string; doi: string | null; bibtex_key: string | null }} VaultPaperKey */

/**
 * The vault's papers by normalized DOI and by BibTeX key, to tell whether an import is already
 * there. Reads only the papers that have either, every page of them.
 * @param {import('../types.js').Supabase} supabase
 * @param {string} vaultId
 */
export async function loadVaultPaperKeys(supabase, vaultId) {
  /** @type {VaultPaperKey[]} */
  const rows = await fetchAllRows(() => supabase
    .from(READABLE_PAPERS)
    .select("id, title, doi, bibtex_key")
    .eq("vault_id", vaultId)
    .or("doi.not.is.null,bibtex_key.not.is.null")
    .order("id"));
  /** @type {Map<string, VaultPaperKey>} */
  const byDoi = new Map();
  /** @type {Map<string, VaultPaperKey>} */
  const byBibtexKey = new Map();
  const add = (/** @type {VaultPaperKey} */ row) => {
    const doi = normalizeDoi(row.doi);
    if (doi && !byDoi.has(doi)) byDoi.set(doi, row);
    if (row.bibtex_key && !byBibtexKey.has(row.bibtex_key)) byBibtexKey.set(row.bibtex_key, row);
  };
  rows.forEach(add);
  return {
    /**
     * The paper already in the vault for this DOI, or else (for a paper with no DOI) this BibTeX key.
     * @param {{ doi?: string | null; bibtex_key?: string | null }} paper
     */
    find(paper) {
      const doi = normalizeDoi(paper.doi);
      if (doi) return byDoi.get(doi) ?? null;
      return paper.bibtex_key ? byBibtexKey.get(paper.bibtex_key) ?? null : null;
    },
    add,
  };
}

/** The codes refhub.io's write functions put at the start of their messages. */
const WRITE_FUNCTION_CODES = new Set([
  "insufficient_access", "item_not_found", "section_not_found", "invalid_items", "invalid_tags",
  "invalid_sections", "invalid_paper",
]);
/** The fallback message per database error code, when the message isn't one of the functions' own. */
const WRITE_FALLBACK = /** @type {Record<string, string>} */ ({
  "42501": "You can't make this change in this vault",
  P0002: "Not found in this vault",
  "22023": "The request has a value this change can't use",
  "22P02": "An id isn't a valid UUID",
});

/**
 * The answer for an error from one of refhub.io's write functions (tag_papers, set_paper_tags,
 * arrange_sections). Their messages start with a snake_case code ("item_not_found: ..."), which
 * picks the API code; the rest, as a sentence, is the message. Any other database text (an RLS
 * message, a table name) is never passed on (#12): those get a fixed message. Codes the functions
 * don't raise are thrown, as unexpected errors.
 * @param {{ code?: string; message?: string }} error
 * @param {string} requestId
 * @param {{ badInput?: string }} [options] the code for a bad tag (default invalid_body)
 */
export function writeFunctionErrorResponse(error, requestId, options = {}) {
  const code = String(error.code ?? "");
  if (!(code in WRITE_FALLBACK)) throw error;
  const match = /^([a-z_]+): (.+)$/s.exec(String(error.message ?? ""));
  const own = match && WRITE_FUNCTION_CODES.has(match[1]) ? match : null;
  const prefix = own?.[1] ?? "";
  const text = own ? own[2].charAt(0).toUpperCase() + own[2].slice(1) : WRITE_FALLBACK[code];
  if (code === "42501") return errorResponse(403, "insufficient_vault_access", text, requestId);
  if (code === "P0002") return errorResponse(404, prefix === "section_not_found" ? "section_not_found" : "item_not_found", text, requestId);
  return errorResponse(400, prefix === "invalid_tags" && options.badInput ? options.badInput : "invalid_body", text, requestId);
}

/**
 * The 503 for a write that needs the server to act as the caller (refhub.io's write functions read
 * auth.uid()), when it can't: without the signing key routes fall back to the service role.
 * @param {string} requestId
 */
export function writesUnavailable(requestId) {
  return errorResponse(503, "writes_unavailable", "This change needs the server to act as you, and it can't right now", requestId);
}
