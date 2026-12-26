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
import { completePapers, createVaultPublicationAs, entryErrorMessage, loadVaultPaperKeys, stripDoiPrefix, touchVaultUpdatedAt, validateVaultTagIds } from "./utils.js";
import { reconstructAbstractFromInvertedIndex } from "../openalex.js";
import { decodeHtmlEntities } from "../htmlEntities.js";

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
  return stripDoiPrefix(doi);
}

/**
 * @param {string} doi
 * @returns {Promise<DoiMetadata | null>}
 */
export async function fetchFromCrossRef(doi) {
  try {
    const resp = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, {
      headers: { Accept: "application/json" },
    });
    if (!resp.ok) return null;
    const { message: w } = /** @type {{ message: CrossRefWork }} */ (await resp.json());

    const authors = (w.author || []).map((a) =>
      decodeHtmlEntities(a.given && a.family ? `${a.given} ${a.family}` : a.name) || "Unknown Author",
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
      title: decodeHtmlEntities(Array.isArray(w.title) ? w.title[0] : w.title) || "Untitled",
      authors,
      year,
      journal: decodeHtmlEntities(w["container-title"]?.[0]) || null,
      volume: w.volume || null,
      issue: w.issue || null,
      pages: w.page || null,
      url: w.URL || `https://doi.org/${doi}`,
      abstract: cleanAbstract(w.abstract),
      type,
    };
  } catch {
    return null;
  }
}

/**
 * An abstract as plain text: CrossRef's JATS markup and the record's indentation dropped, runs of
 * whitespace squeezed to one space. Null when nothing is left.
 * @param {string | null | undefined} text
 * @returns {string | null}
 */
export function cleanAbstract(text) {
  const plain = decodeHtmlEntities((text ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());
  return plain || null;
}

/**
 * @typedef {{ titles?: { title?: string }[]; creators?: { name?: string; givenName?: string; familyName?: string }[];
 *   publisher?: string | { name?: string }; publicationYear?: number | string; url?: string;
 *   descriptions?: { description?: string; descriptionType?: string }[]; types?: { resourceTypeGeneral?: string } }} DataCiteAttributes
 */

/**
 * DataCite's record for a DOI: arXiv, Zenodo and other repositories register theirs with DataCite,
 * which CrossRef doesn't know. No key needed.
 * @param {string} doi
 * @returns {Promise<DoiMetadata | null>}
 */
export async function fetchFromDataCite(doi) {
  try {
    const resp = await fetch(`https://api.datacite.org/dois/${encodeURIComponent(doi)}`, {
      headers: { Accept: "application/vnd.api+json" },
    });
    if (!resp.ok) return null;
    const body = /** @type {{ data?: { attributes?: DataCiteAttributes } }} */ (await resp.json());
    const a = body.data?.attributes;
    if (!a) return null;
    const authors = (a.creators ?? []).map((c) =>
      decodeHtmlEntities(c.givenName && c.familyName ? `${c.givenName} ${c.familyName}` : c.name) || "Unknown Author",
    );
    const year = Number(a.publicationYear);
    const kind = a.types?.resourceTypeGeneral;
    const publisher = typeof a.publisher === "string" ? a.publisher : a.publisher?.name;
    return {
      title: decodeHtmlEntities(a.titles?.[0]?.title) || "Untitled",
      authors,
      year: Number.isFinite(year) && year > 0 ? year : null,
      journal: decodeHtmlEntities(publisher) || null,
      volume: null,
      issue: null,
      pages: null,
      url: a.url || `https://doi.org/${doi}`,
      abstract: cleanAbstract((a.descriptions ?? []).find((d) => d.descriptionType === "Abstract")?.description),
      type: kind === "Book" ? "book" : kind === "Dissertation" ? "thesis" : kind === "Report" ? "report" : "article",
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

    const authors = (w.authorships || []).map((a) => decodeHtmlEntities(a.author?.display_name) || "Unknown Author");
    const biblio = w.biblio || {};
    const pages =
      biblio.first_page && biblio.last_page
        ? `${biblio.first_page}-${biblio.last_page}`
        : biblio.first_page || null;

    return {
      title: decodeHtmlEntities(w.title) || "Untitled",
      authors,
      year: w.publication_year || null,
      journal: decodeHtmlEntities(w.primary_location?.source?.display_name) || null,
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
  const dataCite = await fetchFromDataCite(doi);
  if (dataCite) return dataCite;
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

/**
 * The request's `tag_ids`, checked: absent is none; anything but an array of strings is null.
 * @param {Record<string, any>} body
 * @returns {string[] | null}
 */
function readTagIds(body) {
  if (body.tag_ids === undefined || body.tag_ids === null) return [];
  if (!Array.isArray(body.tag_ids) || !body.tag_ids.every((id) => typeof id === "string")) return null;
  return [...new Set(body.tag_ids)];
}

/**
 * Tags the imported vault copies. The tags were checked against the vault before anything was
 * imported (validateVaultTagIds), so this only links them.
 * @param {import('../types.js').Supabase} supabase
 * @param {string[]} itemIds
 * @param {string[]} tagIds
 */
async function tagImportedItems(supabase, itemIds, tagIds) {
  if (itemIds.length === 0 || tagIds.length === 0) return;
  const rows = itemIds.flatMap((itemId) => tagIds.map((tagId) => ({ vault_publication_id: itemId, publication_id: null, tag_id: tagId })));
  const { error } = await supabase.from("publication_tags").insert(rows);
  if (error && error.code !== "23505") throw error;
}

const INVALID_TAG_IDS_MESSAGE = "tag_ids must be an array of tag id strings";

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

  const requestedTagIds = readTagIds(body);
  if (!requestedTagIds) {
    return errorResponse(400, "invalid_body", INVALID_TAG_IDS_MESSAGE, context.requestId);
  }
  const tagIds = await validateVaultTagIds(supabase, vaultId, requestedTagIds);

  const doi = cleanDoi(body.doi);
  // The same DOI is the same paper (the web app blocks it too): say which item it is.
  const existing = (await loadVaultPaperKeys(supabase, vaultId)).find({ doi });
  if (existing) {
    return errorResponse(409, "duplicate_doi", `DOI ${doi} is already in this vault`, context.requestId, {
      item_id: existing.id,
      title: existing.title,
    });
  }
  const metadata = await resolveDoiMetadata(doi);

  if (!metadata) {
    return errorResponse(404, "doi_not_found", `DOI ${doi} could not be resolved`, context.requestId);
  }

  metadata.doi = doi;
  const vaultPub = await insertVaultPublication(supabase, principal, vaultId, metadata);
  await tagImportedItems(supabase, [vaultPub.id], tagIds);

  await touchVaultUpdatedAt(supabase, vaultId);

  const [complete] = await completePapers(supabase, [vaultPub], principal.userId);
  return json(201, {
    data: complete,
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
  // `content` is the field; `bibtex` is accepted too, since refhub-cli and refhub-skill sent that.
  const bibtex = typeof body.content === "string" && body.content ? body.content : body.bibtex;
  if (!bibtex || typeof bibtex !== "string") {
    return errorResponse(400, "invalid_body", "Body must include the BibTeX as a content string", context.requestId);
  }
  const requestedTagIds = readTagIds(body);
  if (!requestedTagIds) {
    return errorResponse(400, "invalid_body", INVALID_TAG_IDS_MESSAGE, context.requestId);
  }
  const tagIds = await validateVaultTagIds(supabase, vaultId, requestedTagIds);

  const { maxBulkItems } = getConfig();
  const entries = parseBibtex(bibtex);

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
  // Entries already in the vault (same DOI, or same BibTeX key for one without a DOI), including
  // an earlier entry of this same file: skipped, so importing a file twice is safe.
  const duplicates = [];
  const known = await loadVaultPaperKeys(supabase, vaultId);
  // BibTeX fields refhub has no place for (address, month, note, ...), per entry.
  const skipped = [];

  for (const { skipped_fields: skippedFields, ...item } of entries) {
    if (skippedFields.length > 0) skipped.push({ bibtex_key: item.bibtex_key, title: item.title, fields: skippedFields });
    if (!item.title) {
      errors.push({ title: null, error: "Missing title" });
      continue;
    }
    const existing = known.find(item);
    if (existing) {
      duplicates.push({ bibtex_key: item.bibtex_key ?? null, title: item.title, doi: item.doi ?? null, item_id: existing.id });
      continue;
    }
    try {
      const vaultPub = await insertVaultPublication(supabase, principal, vaultId, item);
      created.push(vaultPub);
      known.add({ id: vaultPub.id, title: vaultPub.title, doi: vaultPub.doi ?? item.doi ?? null, bibtex_key: vaultPub.bibtex_key ?? item.bibtex_key ?? null });
    } catch (caught) {
      const err = /** @type {import('../types.js').CodedError} */ (caught);
      // The cause is logged, not returned: database error text names tables and constraints (#12).
      console.error("BibTeX import entry failed to save", { requestId: context.requestId, code: err?.code, message: err?.message });
      errors.push({ title: item.title, error: entryErrorMessage(err) });
    }
  }

  if (created.length > 0) {
    await tagImportedItems(supabase, created.map((item) => item.id), tagIds);
    await touchVaultUpdatedAt(supabase, vaultId);
  }

  return json(201, {
    data: { created: await completePapers(supabase, created, principal.userId), duplicates, errors, skipped_fields: skipped },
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

  const requestedTagIds = readTagIds(body);
  if (!requestedTagIds) {
    return errorResponse(400, "invalid_body", INVALID_TAG_IDS_MESSAGE, context.requestId);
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

  const tagIds = await validateVaultTagIds(supabase, vaultId, requestedTagIds);
  const vaultPub = await insertVaultPublication(supabase, principal, vaultId, pubData);
  await tagImportedItems(supabase, [vaultPub.id], tagIds);
  await touchVaultUpdatedAt(supabase, vaultId);

  const [complete] = await completePapers(supabase, [vaultPub], principal.userId);
  return json(201, {
    data: complete,
    meta: { request_id: context.requestId, vault_id: vaultId },
  });
}
