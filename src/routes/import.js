// @ts-check
/**
 * V2 import route handlers.
 *
 * Covered endpoints:
 *   POST /api/v1/vaults/:vaultId/import/doi      handleImportDoi
 *   POST /api/v1/vaults/:vaultId/import/bibtex   handleImportBibtex
 *   POST /api/v1/vaults/:vaultId/import/url      handleImportUrl
 *
 * DOI resolution: CrossRef first, OpenAlex fallback (no Semantic Scholar
 * proxy — that would be circular from the backend).
 */

import { resolveVaultAccess, vaultAccessErrorMessage } from "../auth.js";
import { json, errorResponse, parseJsonBody } from "../http.js";
import { getConfig } from "../config.js";
import { parseBibtex } from "../bibtex.js";
import { createVaultPublicationAs, entryErrorMessage, touchVaultUpdatedAt } from "./utils.js";
import { reconstructAbstractFromInvertedIndex } from "../openalex.js";

// ---------------------------------------------------------------------------
// DOI metadata fetchers
// ---------------------------------------------------------------------------

/** @typedef {{ 'date-parts'?: number[][] }} DateParts */
/**
 * The parts of a CrossRef work this reads.
 * @typedef {{
 *   author?: { given?: string; family?: string; name?: string }[];
 *   title?: string | string[];
 *   type?: string;
 *   'published-print'?: DateParts;
 *   'published-online'?: DateParts;
 *   created?: DateParts;
 *   'container-title'?: string[];
 *   volume?: string;
 *   issue?: string;
 *   page?: string;
 *   URL?: string;
 *   abstract?: string;
 * }} CrossRefWork
 */
/**
 * The parts of an OpenAlex work this reads.
 * @typedef {{
 *   authorships?: { author?: { display_name?: string } }[];
 *   biblio?: { first_page?: string; last_page?: string; volume?: string; issue?: string };
 *   title?: string;
 *   publication_year?: number;
 *   primary_location?: { source?: { display_name?: string } };
 *   abstract_inverted_index?: Record<string, number[]>;
 * }} OpenAlexWork
 */
/**
 * A DOI's metadata; the handler adds the cleaned DOI.
 * @typedef {{ title: string; authors: string[]; year: number | null | undefined; journal: string | null; volume: string | null;
 *   issue: string | null; pages: string | null; url: string; abstract: string | null; type: string; doi?: string }} DoiMetadata
 */

/**
 * @param {string} doi
 */
export function cleanDoi(doi) {
  return doi
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//, "")
    .replace(/^doi:/, "");
}

/**
 * @param {string} doi
 * @returns {Promise<DoiMetadata | null>}
 */
async function fetchFromCrossRef(doi) {
  try {
    const resp = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, {
      headers: { Accept: "application/json" },
    });
    if (!resp.ok) return null;
    const { message: w } = /** @type {{ message: CrossRefWork }} */ (await resp.json());

    const authors = (w.author || []).map((a) =>
      a.given && a.family ? `${a.given} ${a.family}` : a.name || "Unknown Author",
    );

    let year;
    if (w["published-print"]?.["date-parts"]?.[0]?.[0]) year = w["published-print"]["date-parts"][0][0];
    else if (w["published-online"]?.["date-parts"]?.[0]?.[0]) year = w["published-online"]["date-parts"][0][0];
    else if (w["created"]?.["date-parts"]?.[0]?.[0]) year = w["created"]["date-parts"][0][0];

    let type = "article";
    if (w.type === "book" || w.type === "book-chapter") type = "book";
    else if (w.type === "proceedings-article") type = "inproceedings";
    else if (w.type === "dissertation") type = "thesis";
    else if (w.type === "report") type = "report";

    return {
      title: Array.isArray(w.title) ? w.title[0] : w.title || "Untitled",
      authors,
      year,
      journal: w["container-title"]?.[0] || null,
      volume: w.volume || null,
      issue: w.issue || null,
      pages: w.page || null,
      url: w.URL || `https://doi.org/${doi}`,
      abstract: w.abstract?.replace(/<[^>]*>/g, "") || null,
      type,
    };
  } catch {
    return null;
  }
}

/**
 * @param {string} doi
 * @returns {Promise<DoiMetadata | null>}
 */
async function fetchFromOpenAlex(doi) {
  try {
    const resp = await fetch(`https://api.openalex.org/works/doi:${encodeURIComponent(doi)}`, {
      headers: { Accept: "application/json" },
    });
    if (!resp.ok) return null;
    const w = /** @type {OpenAlexWork} */ (await resp.json());

    const authors = (w.authorships || []).map((a) => a.author?.display_name || "Unknown Author");
    const biblio = w.biblio || {};
    const pages =
      biblio.first_page && biblio.last_page
        ? `${biblio.first_page}-${biblio.last_page}`
        : biblio.first_page || null;

    return {
      title: w.title || "Untitled",
      authors,
      year: w.publication_year || null,
      journal: w.primary_location?.source?.display_name || null,
      volume: biblio.volume || null,
      issue: biblio.issue || null,
      pages,
      url: `https://doi.org/${doi}`,
      abstract: w.abstract_inverted_index ? reconstructAbstractFromInvertedIndex(w.abstract_inverted_index) : null,
      type: "article",
    };
  } catch {
    return null;
  }
}

/**
 * @param {string} doi
 * @returns {Promise<DoiMetadata | null>}
 */
export async function resolveDoiMetadata(doi) {
  const crossRef = await fetchFromCrossRef(doi);
  if (crossRef) return crossRef;
  return fetchFromOpenAlex(doi);
}

// ---------------------------------------------------------------------------
// Shared insert helper
// ---------------------------------------------------------------------------

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {string} vaultId
 * @param {Record<string, any>} pubData A DOI's metadata, or a parsed BibTeX or request entry.
 */
async function insertVaultPublication(supabase, principal, vaultId, pubData) {
  const data = {
    title: pubData.title,
    authors: pubData.authors || [],
    year: pubData.year || null,
    journal: pubData.journal || null,
    volume: pubData.volume || null,
    issue: pubData.issue || null,
    pages: pubData.pages || null,
    doi: pubData.doi || null,
    url: pubData.url || null,
    abstract: pubData.abstract || null,
    bibtex_key: pubData.bibtex_key || null,
    publication_type: pubData.publication_type || pubData.type || "article",
    keywords: pubData.keywords || [],
    editor: pubData.editor || [],
    booktitle: pubData.booktitle || null,
    chapter: pubData.chapter || null,
    edition: pubData.edition || null,
    howpublished: pubData.howpublished || null,
    institution: pubData.institution || null,
    number: pubData.number || null,
    organization: pubData.organization || null,
    publisher: pubData.publisher || null,
    school: pubData.school || null,
    series: pubData.series || null,
    type: pubData.type || null,
    eid: pubData.eid || null,
    isbn: pubData.isbn || null,
    issn: pubData.issn || null,
  };

  // One transaction: the canonical record and the vault's copy, or neither.
  return createVaultPublicationAs(supabase, vaultId, data, principal.userId);
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleImportDoi(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};
  if (!body.doi || typeof body.doi !== "string") {
    return errorResponse(400, "invalid_body", "Body must include a doi string", context.requestId);
  }

  const doi = cleanDoi(body.doi);
  const metadata = await resolveDoiMetadata(doi);

  if (!metadata) {
    return errorResponse(404, "doi_not_found", `DOI ${doi} could not be resolved`, context.requestId);
  }

  metadata.doi = doi;
  const vaultPub = await insertVaultPublication(supabase, principal, vaultId, metadata);

  await touchVaultUpdatedAt(supabase, vaultId);

  return json(201, {
    data: vaultPub,
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleImportBibtex(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};
  if (!body.content || typeof body.content !== "string") {
    return errorResponse(400, "invalid_body", "Body must include a content string with BibTeX", context.requestId);
  }

  const { maxBulkItems } = getConfig();
  const entries = parseBibtex(body.content);

  if (entries.length === 0) {
    return errorResponse(400, "invalid_bibtex", "No valid BibTeX entries found", context.requestId);
  }
  if (entries.length > maxBulkItems) {
    return errorResponse(
      400,
      "too_many_items",
      `BibTeX file contains ${entries.length} entries; maximum is ${maxBulkItems}`,
      context.requestId,
    );
  }

  const created = [];
  const errors = [];
  // BibTeX fields refhub has no place for (address, month, note, ...), per entry.
  const skipped = [];

  for (const { skipped_fields: skippedFields, ...item } of entries) {
    if (skippedFields.length > 0) skipped.push({ bibtex_key: item.bibtex_key, title: item.title, fields: skippedFields });
    if (!item.title) {
      errors.push({ title: null, error: "Missing title" });
      continue;
    }
    try {
      const vaultPub = await insertVaultPublication(supabase, principal, vaultId, item);
      created.push(vaultPub);
    } catch (caught) {
      const err = /** @type {import('../types.js').CodedError} */ (caught);
      // The cause is logged, not returned: database error text names tables and constraints (#12).
      console.error("BibTeX import entry failed to save", { requestId: context.requestId, code: err?.code, message: err?.message });
      errors.push({ title: item.title, error: entryErrorMessage(err) });
    }
  }

  if (created.length > 0) {
    await touchVaultUpdatedAt(supabase, vaultId);
  }

  return json(201, {
    data: { created, errors, skipped_fields: skipped },
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleImportUrl(supabase, principal, context, vaultId, event) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const parsed = parseJsonBody(event);
  if (!parsed.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const body = parsed.value || {};
  if (!body.url || typeof body.url !== "string") {
    return errorResponse(400, "invalid_body", "Body must include a url string", context.requestId);
  }

  let urlObj;
  try {
    urlObj = new URL(body.url);
  } catch {
    return errorResponse(400, "invalid_body", "url must be a valid URL", context.requestId);
  }

  const pubData = {
    title: body.title || urlObj.hostname,
    authors: [],
    url: body.url,
    publication_type: "misc",
    keywords: [],
    editor: [],
  };

  const vaultPub = await insertVaultPublication(supabase, principal, vaultId, pubData);
  await touchVaultUpdatedAt(supabase, vaultId);

  return json(201, {
    data: vaultPub,
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}
