import { decodeHtmlEntities } from "./htmlEntities.js";
/**
 * The parts of an OpenAlex work this reads: one work, or (from /works) a page of them.
 * @typedef {{
 *   id?: string;
 *   doi?: string;
 *   title?: string;
 *   type?: string;
 *   publication_year?: number;
 *   primary_location?: { source?: { display_name?: string } };
 *   cited_by_count?: number;
 *   open_access?: { oa_url?: string };
 *   best_oa_location?: { pdf_url?: string };
 *   authorships?: OpenAlexAuthorship[];
 *   abstract_inverted_index?: Record<string, number[]>;
 *   referenced_works?: string[];
 *   related_works?: string[];
 *   language?: string;
 *   is_paratext?: boolean;
 *   topics?: { id?: string; score?: number }[];
 *   results?: OpenAlexWork[];
 * }} OpenAlexWork
 */
/** @typedef {{ author?: { id?: string; display_name?: string } }} OpenAlexAuthorship */
/** @typedef {{ code: string; message: string; status: number; details?: unknown }} OpenAlexErrorSpec */

const OPENALEX_BASE_URL = "https://api.openalex.org";

const OPENALEX_HYDRATE_FIELDS = [
  "id",
  "doi",
  "title",
  "publication_year",
  "primary_location",
  "cited_by_count",
  "open_access",
  "best_oa_location",
  "authorships",
  "abstract_inverted_index",
];

/** @param {Record<string, number[]>} invertedIndex */
export function reconstructAbstractFromInvertedIndex(invertedIndex) {
  /** @type {[string, number][]} */
  const words = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    for (const pos of positions) words.push([word, pos]);
  }
  words.sort((a, b) => a[1] - b[1]);
  return words.map((w) => w[0]).join(" ");
}

/**
 * @param {string} code
 * @param {string} message
 * @param {number} status
 * @param {unknown} [details]
 */
function createOpenAlexError(code, message, status, details = undefined) {
  const error = /** @type {import('./types.js').CodedError} */ (new Error(message));
  error.code = code;
  error.status = status;
  error.details = details;
  return error;
}

/**
 * @param {URL} url
 * @param {RequestInit} [init]
 */
async function requestOpenAlex(url, init = {}) {
  try {
    return await fetch(url, init);
  } catch (caught) {
    const error = /** @type {import('./types.js').CodedError} */ (caught);
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw createOpenAlexError("openalex_timeout", "OpenAlex request timed out", 504);
    }

    throw createOpenAlexError("openalex_unreachable", "OpenAlex request could not be completed", 502);
  }
}

/**
 * @param {Response} response
 * @returns {Promise<OpenAlexWork>}
 */
async function parseOpenAlexJson(response) {
  try {
    return /** @type {OpenAlexWork} */ (await response.json());
  } catch {
    // A JSON.parse failure here (e.g. malformed/truncated body) has no
    // openalex_* code, so isOpenAlexFallbackEligible would treat it as
    // ineligible and skip the Semantic Scholar fallback entirely. Wrap it so
    // fallback keeps working even when OpenAlex returns a broken body.
    throw createOpenAlexError("openalex_error", "OpenAlex response could not be parsed", 502);
  }
}

/**
 * @param {Response} response
 * @param {{ notFoundError?: OpenAlexErrorSpec; requestError?: OpenAlexErrorSpec }} [errors]
 */
function assertSuccessfulOpenAlexResponse(response, { notFoundError, requestError } = {}) {
  if (response.status === 404 && notFoundError) {
    throw createOpenAlexError(
      notFoundError.code,
      notFoundError.message,
      notFoundError.status,
      notFoundError.details,
    );
  }

  if (!response.ok) {
    const override = requestError || {
      code: "openalex_error",
      message: "OpenAlex request failed",
      status: 502,
    };
    throw createOpenAlexError(override.code, override.message, override.status, {
      upstream_status: response.status,
    });
  }

  return true;
}

/**
 * @param {URL} url
 * @param {string | null | undefined} apiKey
 */
function withApiKey(url, apiKey) {
  if (apiKey) {
    url.searchParams.set("api_key", apiKey);
  }
  return url;
}

/**
 * @template {string | undefined} T
 * @param {T} id
 * @returns {T}
 */
function stripOpenAlexIdPrefix(id) {
  return /** @type {T} */ (typeof id === "string" ? id.replace(/^https:\/\/openalex\.org\//, "") : id);
}

/**
 * @param {string | undefined} doi
 */
function stripDoiUrlPrefix(doi) {
  return typeof doi === "string" ? doi.replace(/^https?:\/\/doi\.org\//i, "") : doi;
}

/** @param {string | undefined} type */
function classifyOpenAlexType(type) {
  if (type === "book" || type === "book-chapter" || type === "book-section") return "book";
  if (type === "conference-paper" || type === "conference-abstract") return "inproceedings";
  if (type === "dissertation") return "thesis";
  if (type === "report") return "report";
  return "article";
}

/** @param {OpenAlexAuthorship} authorship */
function normalizeAuthorship(authorship) {
  const author = authorship?.author;
  if (!author?.display_name) return null;
  return { author_id: stripOpenAlexIdPrefix(author.id) || null, name: decodeHtmlEntities(author.display_name) };
}

/**
 * @param {OpenAlexWork} work
 * @returns {import('./types.js').ProviderPaper}
 */
export function normalizePaperFromWork(work) {
  return {
    paper_id: stripOpenAlexIdPrefix(work.id) || null,
    external_ids: { DOI: stripDoiUrlPrefix(work.doi) || undefined },
    title: decodeHtmlEntities(work.title) || null,
    abstract: work.abstract_inverted_index
      ? reconstructAbstractFromInvertedIndex(work.abstract_inverted_index)
      : null,
    year: work.publication_year || null,
    venue: decodeHtmlEntities(work.primary_location?.source?.display_name) || null,
    url: work.doi || work.id || null,
    citation_count: work.cited_by_count ?? null,
    open_access_pdf_url: work.open_access?.oa_url || work.best_oa_location?.pdf_url || null,
    authors: Array.isArray(work.authorships)
      ? work.authorships.map(normalizeAuthorship).filter((a) => a !== null)
      : [],
  };
}

/**
 * @param {{ apiKey?: string | null; doi: string; signal?: AbortSignal }} options
 * @returns {Promise<import('./types.js').ProviderDoiMetadata>}
 */
export async function fetchOpenAlexDoiMetadata({ apiKey, doi, signal }) {
  const url = withApiKey(new URL(`${OPENALEX_BASE_URL}/works/doi:${encodeURIComponent(doi)}`), apiKey);

  const response = await requestOpenAlex(url, {
    method: "GET",
    headers: { accept: "application/json" },
    signal,
  });
  assertSuccessfulOpenAlexResponse(response, {
    notFoundError: { code: "openalex_not_found", message: "OpenAlex work was not found", status: 404 },
  });

  const work = await parseOpenAlexJson(response);
  const authors = Array.isArray(work.authorships)
    ? work.authorships.map((a) => decodeHtmlEntities(a.author?.display_name) || "Unknown Author")
    : [];

  return {
    title: decodeHtmlEntities(work.title) || "Untitled",
    authors,
    year: work.publication_year || undefined,
    journal: decodeHtmlEntities(work.primary_location?.source?.display_name) || undefined,
    doi,
    url: `https://doi.org/${doi}`,
    abstract: work.abstract_inverted_index
      ? reconstructAbstractFromInvertedIndex(work.abstract_inverted_index)
      : undefined,
    type: classifyOpenAlexType(work.type),
  };
}

/**
 * @param {{ apiKey?: string | null; doi: string; limit: number; signal?: AbortSignal }} options
 * @returns {Promise<import('./types.js').ProviderPaper[]>}
 */
export async function fetchOpenAlexReferences({ apiKey, doi, limit, signal }) {
  const workUrl = withApiKey(new URL(`${OPENALEX_BASE_URL}/works/doi:${encodeURIComponent(doi)}`), apiKey);
  const workResponse = await requestOpenAlex(workUrl, {
    method: "GET",
    headers: { accept: "application/json" },
    signal,
  });
  assertSuccessfulOpenAlexResponse(workResponse, {
    notFoundError: { code: "openalex_not_found", message: "OpenAlex work was not found", status: 404 },
  });

  const work = await parseOpenAlexJson(workResponse);
  const referencedIds = Array.isArray(work.referenced_works)
    ? work.referenced_works.slice(0, limit).map(stripOpenAlexIdPrefix)
    : [];

  if (referencedIds.length === 0) {
    return [];
  }

  // OR-filter values aren't chunked here because referencedIds.length is
  // bounded by `limit`, which callers cap at MAX_PAPER_LIST_LIMIT (25, see
  // src/semantic-scholar.js) -- well under OpenAlex's 100-value OR-filter
  // cap. If MAX_PAPER_LIST_LIMIT is ever raised past 100, this needs chunking.
  const listUrl = withApiKey(new URL(`${OPENALEX_BASE_URL}/works`), apiKey);
  listUrl.searchParams.set("filter", `openalex_id:${referencedIds.join("|")}`);
  listUrl.searchParams.set("select", OPENALEX_HYDRATE_FIELDS.join(","));
  listUrl.searchParams.set("per-page", String(referencedIds.length));

  const listResponse = await requestOpenAlex(listUrl, {
    method: "GET",
    headers: { accept: "application/json" },
    signal,
  });
  assertSuccessfulOpenAlexResponse(listResponse, {
    requestError: { code: "openalex_error", message: "OpenAlex reference lookup failed", status: 502 },
  });

  const payload = await parseOpenAlexJson(listResponse);
  const results = Array.isArray(payload.results) ? payload.results : [];
  return results.map(normalizePaperFromWork).slice(0, limit);
}

/**
 * @param {{ apiKey?: string | null; doi: string; limit: number; signal?: AbortSignal }} options
 * @returns {Promise<import('./types.js').ProviderPaper[]>}
 */
export async function fetchOpenAlexCitations({ apiKey, doi, limit, signal }) {
  const workUrl = withApiKey(new URL(`${OPENALEX_BASE_URL}/works/doi:${encodeURIComponent(doi)}`), apiKey);
  const workResponse = await requestOpenAlex(workUrl, {
    method: "GET",
    headers: { accept: "application/json" },
    signal,
  });
  assertSuccessfulOpenAlexResponse(workResponse, {
    notFoundError: { code: "openalex_not_found", message: "OpenAlex work was not found", status: 404 },
  });

  const work = await parseOpenAlexJson(workResponse);
  const workId = stripOpenAlexIdPrefix(work.id);

  const listUrl = withApiKey(new URL(`${OPENALEX_BASE_URL}/works`), apiKey);
  listUrl.searchParams.set("filter", `cites:${workId}`);
  listUrl.searchParams.set("select", OPENALEX_HYDRATE_FIELDS.join(","));
  listUrl.searchParams.set("per-page", String(limit));

  const listResponse = await requestOpenAlex(listUrl, {
    method: "GET",
    headers: { accept: "application/json" },
    signal,
  });
  assertSuccessfulOpenAlexResponse(listResponse, {
    requestError: { code: "openalex_error", message: "OpenAlex citation lookup failed", status: 502 },
  });

  const payload = await parseOpenAlexJson(listResponse);
  const results = Array.isArray(payload.results) ? payload.results : [];
  return results.map(normalizePaperFromWork);
}

export const OPENALEX_CITATIONS_COST_USD = 0.0001;

// ─── Batched works (cascading citation expansion, POST /vaults/:vaultId/expand) ─────────────────
// Many papers per call: an OR filter of up to OPENALEX_OR_BATCH values. Each work keeps its
// references (by-DOI and by-id lookups), so a round's backward and forward steps need no per-paper
// calls. A 429 is openalex_rate_limited, so the route can say that source is rate limited.

/** @typedef {{ work_id: string; doi: string | null; referenced: string[]; related: string[]; type: string | null; language: string | null; paratext: boolean; topics: { id: string; score: number }[]; paper: import('./types.js').ProviderPaper }} OpenAlexBatchWork */

const OPENALEX_OR_BATCH_MAX = 50;
const OPENALEX_MAX_PER_PAGE = 200;
/** What one list call costs against the shared daily budget. */
export const OPENALEX_LIST_COST_USD = 0.0001;

/** @param {OpenAlexWork} work @returns {OpenAlexBatchWork} */
function toBatchWork(work) {
  return {
    work_id: stripOpenAlexIdPrefix(work.id) ?? "",
    doi: stripDoiUrlPrefix(work.doi) || null,
    referenced: Array.isArray(work.referenced_works) ? work.referenced_works.map(stripOpenAlexIdPrefix).filter(Boolean) : [],
    related: Array.isArray(work.related_works) ? work.related_works.map(stripOpenAlexIdPrefix).filter(Boolean) : [],
    type: work.type ?? null,
    language: work.language ?? null,
    paratext: work.is_paratext === true,
    topics: Array.isArray(work.topics) ? work.topics.filter((t) => t?.id).map((t) => ({ id: stripOpenAlexIdPrefix(t.id) ?? String(t.id), score: Number(t.score) || 0 })) : [],
    paper: normalizePaperFromWork(work),
  };
}

/** @param {string[]} values @param {string} what */
function assertBatch(values, what) {
  if (values.length > OPENALEX_OR_BATCH_MAX) {
    throw createOpenAlexError("openalex_batch_too_large", `OpenAlex takes at most ${OPENALEX_OR_BATCH_MAX} ${what} per call`, 400);
  }
}

/**
 * One page of /works for a filter.
 * @param {{ apiKey?: string | null; filter: string; perPage: number; page?: number; sort?: string; withReferences: boolean; signal?: AbortSignal }} options
 * @returns {Promise<OpenAlexWork[]>}
 */
async function listWorks({ apiKey, filter, perPage, page = 1, sort, withReferences, signal }) {
  const url = withApiKey(new URL(`${OPENALEX_BASE_URL}/works`), apiKey);
  url.searchParams.set("filter", filter);
  url.searchParams.set("select", [...OPENALEX_HYDRATE_FIELDS, ...(withReferences ? ["referenced_works", "related_works", "type", "language", "is_paratext", "topics"] : [])].join(","));
  url.searchParams.set("per-page", String(perPage));
  if (page > 1) url.searchParams.set("page", String(page));
  if (sort) url.searchParams.set("sort", sort);
  const response = await requestOpenAlex(url, { method: "GET", headers: { accept: "application/json" }, signal });
  if (response.status === 429) throw createOpenAlexError("openalex_rate_limited", "OpenAlex rate limit reached", 429);
  assertSuccessfulOpenAlexResponse(response, {
    requestError: { code: "openalex_error", message: "OpenAlex batch lookup failed", status: 502 },
  });
  const payload = await parseOpenAlexJson(response);
  return Array.isArray(payload.results) ? payload.results : [];
}

/**
 * Works by DOI, up to 50 in one call, each with its references.
 * @param {{ apiKey?: string | null; dois: string[]; signal?: AbortSignal }} options
 * @returns {Promise<OpenAlexBatchWork[]>}
 */
export async function fetchOpenAlexWorksByDois({ apiKey, dois, signal }) {
  assertBatch(dois, "DOIs");
  if (!dois.length) return [];
  const works = await listWorks({ apiKey, filter: `doi:${dois.join("|")}`, perPage: OPENALEX_OR_BATCH_MAX, withReferences: true, signal });
  return works.map(toBatchWork);
}

/**
 * Works by OpenAlex id (W…), up to 50 in one call, each with its references.
 * @param {{ apiKey?: string | null; ids: string[]; signal?: AbortSignal }} options
 * @returns {Promise<OpenAlexBatchWork[]>}
 */
export async function fetchOpenAlexWorksByIds({ apiKey, ids, signal }) {
  assertBatch(ids, "ids");
  if (!ids.length) return [];
  const works = await listWorks({ apiKey, filter: `openalex_id:${ids.join("|")}`, perPage: OPENALEX_OR_BATCH_MAX, withReferences: true, signal });
  return works.map(toBatchWork);
}

/**
 * Works citing any of up to 50 works, most cited first (or as `sort` says), up to `limit` (200 a page).
 * @param {{ apiKey?: string | null; ids: string[]; limit: number; sort?: string; signal?: AbortSignal }} options
 * @returns {Promise<OpenAlexBatchWork[]>}
 */
export async function fetchOpenAlexCitingWorks({ apiKey, ids, limit, sort = "cited_by_count:desc", signal }) {
  assertBatch(ids, "ids");
  if (!ids.length || limit <= 0) return [];
  /** @type {OpenAlexBatchWork[]} */
  const citing = [];
  const size = Math.min(OPENALEX_MAX_PER_PAGE, limit);
  for (let page = 1; citing.length < limit; page++) {
    const works = await listWorks({ apiKey, filter: `cites:${ids.join("|")}`, perPage: size, page, sort, withReferences: true, signal });
    citing.push(...works.map(toBatchWork));
    if (works.length < size) break;
  }
  return citing.slice(0, limit);
}

/**
 * @param {{ apiKey?: string | null; query: string; limit: number; signal?: AbortSignal }} options
 * @returns {Promise<import('./types.js').ProviderPaper[]>}
 */
export async function fetchOpenAlexSearch({ apiKey, query, limit, signal }) {
  const url = withApiKey(new URL(`${OPENALEX_BASE_URL}/works`), apiKey);
  url.searchParams.set("search", query);
  url.searchParams.set("select", OPENALEX_HYDRATE_FIELDS.join(","));
  url.searchParams.set("per-page", String(limit));

  const response = await requestOpenAlex(url, {
    method: "GET",
    headers: { accept: "application/json" },
    signal,
  });
  assertSuccessfulOpenAlexResponse(response, {
    requestError: { code: "openalex_error", message: "OpenAlex search failed", status: 502 },
  });

  const payload = await parseOpenAlexJson(response);
  const results = Array.isArray(payload.results) ? payload.results : [];
  return results.map(normalizePaperFromWork);
}

export const OPENALEX_SEARCH_COST_USD = 0.001;

// Resolves the DOI-addressable id a title search points at, for use as an
// OpenAlex-first replacement of Semantic Scholar's title-lookup route. Only
// the DOI is useful here (not the full normalized paper) because downstream
// routes (references/citations/recommendations) key off the DOI: pseudo-id
// convention shared by both providers -- see the doiMatch regex in
// src/routes/semantic-scholar.js.
/**
 * @param {{ apiKey?: string | null; title: string; signal?: AbortSignal }} options
 * @returns {Promise<string>}
 */
export async function fetchOpenAlexPaperIdByTitle({ apiKey, title, signal }) {
  const results = await fetchOpenAlexSearch({ apiKey, query: title, limit: 1, signal });
  const doi = results[0]?.external_ids?.DOI;

  if (!doi) {
    throw createOpenAlexError(
      "openalex_not_found",
      "OpenAlex found no DOI-addressable match for the given title",
      404,
    );
  }

  return `DOI:${doi}`;
}

const MAX_RELATED_WORKS_OR_FILTER = 100;

export const OPENALEX_RECOMMENDATIONS_COST_USD = 0.0005;

// OpenAlex has no Semantic-Scholar-style "recommendations" endpoint, so this
// approximates it with each seed's own `related_works` (a list of OpenAlex
// work ids OpenAlex itself considers related), unioned and deduplicated
// across every seed, then hydrated in one batched list request -- the same
// shape fetchOpenAlexReferences/fetchOpenAlexCitations already use.
/**
 * @param {{ apiKey?: string | null; dois: string[]; limit: number; signal?: AbortSignal }} options
 * @returns {Promise<import('./types.js').ProviderPaper[]>}
 */
export async function fetchOpenAlexRecommendationsForSet({ apiKey, dois, limit, signal }) {
  const outcomes = await Promise.all(
    dois.map(async (doi) => {
      try {
        const workUrl = withApiKey(new URL(`${OPENALEX_BASE_URL}/works/doi:${encodeURIComponent(doi)}`), apiKey);
        const workResponse = await requestOpenAlex(workUrl, {
          method: "GET",
          headers: { accept: "application/json" },
          signal,
        });
        assertSuccessfulOpenAlexResponse(workResponse, {
          notFoundError: { code: "openalex_not_found", message: "OpenAlex work was not found", status: 404 },
        });

        const work = await parseOpenAlexJson(workResponse);
        const relatedIds = Array.isArray(work.related_works) ? work.related_works.map(stripOpenAlexIdPrefix) : [];
        return { ok: true, relatedIds };
      } catch {
        return { ok: false, relatedIds: [] };
      }
    }),
  );

  // Only bail out (letting the caller fall back to Semantic Scholar for the
  // whole batch) when every seed lookup failed outright. If some seeds
  // resolved -- even to zero related works each -- that's OpenAlex's real
  // answer, not a failure, so it returns normally (possibly empty).
  if (outcomes.every((outcome) => !outcome.ok)) {
    throw createOpenAlexError("openalex_error", "OpenAlex could not resolve any of the given seeds", 502);
  }

  const relatedIds = [...new Set(outcomes.flatMap((outcome) => outcome.relatedIds))].slice(
    0,
    MAX_RELATED_WORKS_OR_FILTER,
  );

  if (relatedIds.length === 0) {
    return [];
  }

  const listUrl = withApiKey(new URL(`${OPENALEX_BASE_URL}/works`), apiKey);
  listUrl.searchParams.set("filter", `openalex_id:${relatedIds.join("|")}`);
  listUrl.searchParams.set("select", OPENALEX_HYDRATE_FIELDS.join(","));
  listUrl.searchParams.set("per-page", String(relatedIds.length));

  const listResponse = await requestOpenAlex(listUrl, {
    method: "GET",
    headers: { accept: "application/json" },
    signal,
  });
  assertSuccessfulOpenAlexResponse(listResponse, {
    requestError: { code: "openalex_error", message: "OpenAlex related-works lookup failed", status: 502 },
  });

  const payload = await parseOpenAlexJson(listResponse);
  const results = Array.isArray(payload.results) ? payload.results : [];
  return results.map(normalizePaperFromWork).slice(0, limit);
}

const OPENALEX_BUDGET_BUCKET_KEY = "global";

/**
 * @param {import('./types.js').Supabase} supabase
 * @param {{ openalexDailyBudgetUsd: number }} config
 * @param {number} costUsd
 */
export async function takeOpenAlexBudget(supabase, config, costUsd) {
  const { data, error } = await supabase.rpc("take_openalex_budget", {
    p_bucket_key: OPENALEX_BUDGET_BUCKET_KEY,
    p_cost_usd: costUsd,
    p_daily_budget_usd: config.openalexDailyBudgetUsd,
  });

  if (error) {
    throw error;
  }

  const row = Array.isArray(data) ? data[0] : data;
  return {
    allowed: Boolean(row?.allowed),
    spentUsd: row?.spent_usd ?? null,
  };
}
