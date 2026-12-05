/**
 * Shared constants and helpers used across V2 route modules.
 *
 * The single copy of each: functions/api-v1.js only routes, and every route
 * module imports what it needs from here (#45).
 */

export const VAULT_SELECT =
  "id, user_id, name, description, color, public_slug, category, abstract, created_at, updated_at, visibility, archived_at";

export const PUBLICATION_FIELDS = [
  "title",
  "authors",
  "year",
  "journal",
  "volume",
  "issue",
  "pages",
  "doi",
  "url",
  "abstract",
  "pdf_url",
  "bibtex_key",
  "publication_type",
  "notes",
  "booktitle",
  "chapter",
  "edition",
  "editor",
  "howpublished",
  "institution",
  "number",
  "organization",
  "publisher",
  "school",
  "series",
  "type",
  "eid",
  "isbn",
  "issn",
  "keywords",
  "reading_state",
  "important",
];

export const VAULT_PUBLICATION_FIELDS = [
  "id",
  "vault_id",
  "original_publication_id",
  "created_by",
  "version",
  "created_at",
  "updated_at",
  "section_id",
  "section_position",
  "featured",
  "featured_note",
  ...PUBLICATION_FIELDS,
];

export const VAULT_PUBLICATION_SELECT = VAULT_PUBLICATION_FIELDS.join(", ");

/**
 * Pick only the allowed publication fields from an arbitrary input object.
 * Always sets default arrays for authors / editor / keywords and defaults
 * publication_type to 'article' if absent.
 */
export function pickPublicationFields(input) {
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
  return row;
}

/**
 * Same field allow-list as pickPublicationFields, but for partial updates:
 * only fields actually present in the input are included, with no defaults
 * applied. pickPublicationFields' defaults (empty arrays, 'article' type)
 * are correct for creating a new row but wipe existing values when reused
 * for a partial update, since any field the caller omits should stay
 * untouched.
 */
export function pickPublicationFieldsForUpdate(input) {
  const row = {};
  for (const field of PUBLICATION_FIELDS) {
    if (input[field] !== undefined) {
      row[field] = input[field];
    }
  }
  return row;
}

/**
 * Validate that all provided tag IDs belong to the given vault.
 * Throws an error with code 'invalid_tag_ids' if any are missing.
 * Returns the original tagIds array unchanged on success.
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
    const err = new Error(`Unknown vault tag ids: ${missing.join(", ")}`);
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
 */
export async function attachDrivePdfUrls(supabase, items, userId) {
  if (!items || items.length === 0) return items ?? [];

  const vaultPublicationIds = items.map((item) => item.id).filter(Boolean);
  const originalPublicationIds = [
    ...new Set(items.map((item) => item.original_publication_id).filter(Boolean)),
  ];

  const [vaultAssetsResult, publicationAssetsResult] = await Promise.all([
    vaultPublicationIds.length > 0
      ? supabase
          .from("publication_pdf_assets")
          .select("vault_publication_id, stored_pdf_url")
          .in("vault_publication_id", vaultPublicationIds)
          .eq("user_id", userId)
          .eq("storage_provider", "google_drive")
          .eq("status", "stored")
      : Promise.resolve({ data: [], error: null }),
    originalPublicationIds.length > 0
      ? supabase
          .from("publication_pdf_assets")
          .select("publication_id, stored_pdf_url")
          .in("publication_id", originalPublicationIds)
          .is("vault_publication_id", null)
          .eq("user_id", userId)
          .eq("storage_provider", "google_drive")
          .eq("status", "stored")
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (vaultAssetsResult.error) throw vaultAssetsResult.error;
  if (publicationAssetsResult.error) throw publicationAssetsResult.error;

  const byPublicationId = new Map();
  for (const row of publicationAssetsResult.data || []) {
    if (row.publication_id) byPublicationId.set(row.publication_id, row.stored_pdf_url ?? null);
  }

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
 * Touch vaults.updated_at so the existing DB trigger (update_vaults_updated_at)
 * fires and stamps now() — making all item/tag/relation writes reflect on
 * the vault's modification timestamp.
 *
 * We write updated_at explicitly; the BEFORE UPDATE trigger overwrites it
 * with now(), which is fine — the important thing is that the trigger fires.
 *
 * Errors are logged but do NOT propagate — a failure here must never abort
 * the parent operation.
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
 */
export async function createVaultPublicationAs(supabase, vaultId, data, actorUserId) {
  // A user-scoped client (#49) calls the web app's create_vault_publication(), which takes the user
  // from the session; the service role names the user with create_vault_publication_as(). Same
  // function underneath, same permission check.
  const { data: created, error } = supabase.actsAsUser
    ? await supabase.rpc("create_vault_publication", { p_vault_id: vaultId, p_data: data, p_tag_ids: [] })
    : await supabase.rpc("create_vault_publication_as", {
      p_vault_id: vaultId,
      p_data: data,
      p_tag_ids: [],
      p_actor_user_id: actorUserId,
    });
  if (error) throw error;
  const row = created?.publication;
  if (!row) throw new Error("create_vault_publication returned no paper");
  return Object.fromEntries(VAULT_PUBLICATION_FIELDS.map((field) => [field, row[field] ?? null]));
}

/**
 * Applies a patch to a vault paper through the sync rule (canonical record and other copies),
 * as the web app does. A user-scoped client calls update_vault_publication(), which checks the
 * session's user can edit the paper; the service role calls update_vault_publication_with_rollup()
 * for the named user. Returns `{ error }`.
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
 */
export function parsePagination(params, { defaultPerPage, maxPerPage }) {
  const query = params || {};
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const requested = parseInt(query.per_page || query.limit, 10);
  const perPage = Math.min(maxPerPage, Math.max(1, requested || defaultPerPage));
  const from = (page - 1) * perPage;
  return { page, perPage, from, to: from + perPage - 1 };
}

/**
 * Runs a counted, ordered list query for rows from..to. When the page starts past the last row,
 * PostgREST answers 416 (range not satisfiable) and supabase-js reports it as an error; that's an
 * empty page, so run the query again for one row to get the real total, and return no rows.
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
export function entryErrorMessage(err, fallback = "Could not save this entry") {
  if (err?.code === "42501") return "You can't add papers to this vault";
  if (err?.code === "23505") return "Already in this vault";
  return fallback;
}
