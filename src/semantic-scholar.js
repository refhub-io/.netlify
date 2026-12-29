import { decodeHtmlEntities } from "./htmlEntities.js";
/**
 * The parts of a Semantic Scholar paper this reads.
 * @typedef {{
 *   paperId?: string;
 *   externalIds?: Record<string, string>;
 *   url?: string;
 *   title?: string;
 *   abstract?: string;
 *   year?: number;
 *   venue?: string;
 *   publicationVenue?: { name?: string };
 *   publicationTypes?: string[];
 *   authors?: ({ authorId?: string; name?: string } | null)[];
 *   citationCount?: number;
 *   openAccessPdf?: { url?: string };
 * }} SemanticScholarPaper
 */
/** @typedef {{ code: string; message: string; status: number; details?: unknown }} SemanticScholarErrorSpec */
/** A request body as parsed from JSON: nothing in it is checked yet. @typedef {Record<string, any> | null | undefined} JsonBody */
/**
 * A request body checked: an error code and message, or the values to use.
 * @template {string} Code
 * @template Value
 * @typedef {{ error: Code; message: string; value?: undefined } | { error?: undefined; message?: undefined; value: Value }} Normalized
 */
/** Semantic Scholar's request settings, from the API's config. @typedef {{ semanticScholarRateLimitMaxRequests: number; semanticScholarRateLimitWindowMs: number; semanticScholarMinIntervalMs?: number; semanticScholarMaxSlotWaitMs?: number }} SemanticScholarConfig */

const DEFAULT_PAPER_LIST_LIMIT = 10;
const MAX_PAPER_LIST_LIMIT = 25;
const DEFAULT_SEARCH_LIMIT = 10;
const MAX_SEARCH_LIMIT = 25;
const MIN_SEARCH_QUERY_LENGTH = 2;
const SEMANTIC_SCHOLAR_LOOKUP_FIELDS = ["paperId"];
const SEMANTIC_SCHOLAR_PAPER_FIELDS = [
  "paperId",
  "externalIds",
  "url",
  "title",
  "abstract",
  "year",
  "venue",
  "authors",
  "citationCount",
  "openAccessPdf",
];

// A single shared SEMANTIC_SCHOLAR_API_KEY sits behind every request this
// backend makes, regardless of which user triggered it, so the bucket has to
// be one global key rather than per-user -- see
// take_semantic_scholar_rate_limit (supabase/migrations) for why this lives
// in Postgres instead of an in-process counter.
const SEMANTIC_SCHOLAR_RATE_LIMIT_BUCKET_KEY = "global";

/**
 * The next free slot for the shared key (refhub.io's take_semantic_scholar_slot): every function
 * instance books from one row, so calls are spaced about one interval apart. Null when the database
 * hasn't the function yet (or answers oddly): the caller falls back to the per-minute limiter.
 * @param {import('./types.js').Supabase} supabase
 * @param {SemanticScholarConfig} config
 * @returns {Promise<{ allowed: boolean; waitMs: number } | null>}
 */
export async function takeSemanticScholarSlot(supabase, config) {
  const { data, error } = await supabase.rpc("take_semantic_scholar_slot", {
    p_bucket_key: SEMANTIC_SCHOLAR_RATE_LIMIT_BUCKET_KEY,
    p_interval_ms: config.semanticScholarMinIntervalMs ?? 1100,
    p_max_wait_ms: config.semanticScholarMaxSlotWaitMs ?? 2000,
  });
  if (error) {
    // PGRST202: PostgREST doesn't know the function (the migration isn't applied yet).
    if (error.code === "PGRST202" || error.code === "42883") return null;
    throw error;
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row.allowed !== "boolean") return null;
  return { allowed: row.allowed, waitMs: Math.max(0, Number(row.wait_ms) || 0) };
}

/**
 * @param {import('./types.js').Supabase} supabase
 * @param {SemanticScholarConfig} config
 */
export async function takeSemanticScholarRateLimit(supabase, config) {
  const { data, error } = await supabase.rpc("take_semantic_scholar_rate_limit", {
    p_bucket_key: SEMANTIC_SCHOLAR_RATE_LIMIT_BUCKET_KEY,
    p_max_requests: config.semanticScholarRateLimitMaxRequests,
    p_window_ms: config.semanticScholarRateLimitWindowMs,
  });

  if (error) {
    throw error;
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row.allowed !== "boolean") {
    // A missing/malformed row means the RPC contract was violated (e.g. no
    // rows returned). Without this check, `Boolean(row?.allowed)` would
    // silently coerce that into `{allowed: false, retryAfterSeconds: null}`
    // -- a fake rate-limit-exceeded response with a garbage Retry-After --
    // instead of surfacing the real problem.
    throw new Error("take_semantic_scholar_rate_limit returned an unexpected response shape");
  }

  return {
    allowed: row.allowed,
    retryAfterSeconds: row.allowed ? null : normalizeRetryAfterSeconds(row.retry_after_seconds, config),
  };
}

// Callers stringify retryAfterSeconds straight into a Retry-After header, so
// a missing/non-numeric retry_after_seconds from the RPC (allowed is still a
// valid boolean, just this field is off) must never surface as the literal
// string "null" -- fall back to the full rate-limit window as a safe,
// conservative retry hint instead.
/**
 * @param {unknown} value
 * @param {SemanticScholarConfig} config
 */
function normalizeRetryAfterSeconds(value, config) {
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.ceil(numeric);
  }

  return Math.max(1, Math.ceil(config.semanticScholarRateLimitWindowMs / 1000));
}

/**
 * @param {string} code
 * @param {string} message
 * @param {number} status
 * @param {unknown} [details]
 */
function createSemanticScholarError(code, message, status, details = undefined) {
  const error = /** @type {import('./types.js').CodedError} */ (new Error(message));
  error.code = code;
  error.status = status;
  error.details = details;
  return error;
}

/** @param {string | null} value */
function parseRetryAfterSeconds(value) {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.max(0, Math.ceil(numeric));
  }

  const dateMs = Date.parse(value);
  if (Number.isNaN(dateMs)) {
    return null;
  }

  const diffMs = dateMs - Date.now();
  return diffMs > 0 ? Math.max(1, Math.ceil(diffMs / 1000)) : 0;
}

/** @param {Response} response */
function getUpstreamErrorDetails(response) {
  const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
  return retryAfterSeconds == null
    ? undefined
    : {
      retry_after_seconds: retryAfterSeconds,
    };
}

/**
 * @param {URL} url
 * @param {RequestInit} [init]
 */
async function requestSemanticScholar(url, init = {}) {
  try {
    return await fetch(url, init);
  } catch (caught) {
    const error = /** @type {import('./types.js').CodedError} */ (caught);
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw createSemanticScholarError(
        "semantic_scholar_timeout",
        "Semantic Scholar request timed out",
        504,
      );
    }

    throw createSemanticScholarError(
      "semantic_scholar_unreachable",
      "Semantic Scholar request could not be completed",
      502,
    );
  }
}

/**
 * @param {Response} response
 * @param {SemanticScholarErrorSpec | null} notFoundError
 */
function assertSuccessfulSemanticScholarResponse(response, notFoundError) {
  if (response.status === 404) {
    if (notFoundError === null) {
      return false;
    }

    throw createSemanticScholarError(
      notFoundError.code,
      notFoundError.message,
      notFoundError.status,
      notFoundError.details,
    );
  }

  if (response.status === 429) {
    throw createSemanticScholarError(
      "semantic_scholar_rate_limited",
      "Semantic Scholar rate limit exceeded",
      429,
      getUpstreamErrorDetails(response),
    );
  }

  if (!response.ok) {
    throw createSemanticScholarError(
      "semantic_scholar_error",
      "Semantic Scholar request failed",
      502,
      {
        upstream_status: response.status,
      },
    );
  }

  return true;
}

/** @param {{ authorId?: string; name?: string } | null} author */
function normalizeAuthor(author) {
  if (!author || typeof author !== "object") {
    return null;
  }

  return {
    author_id: author.authorId || null,
    name: decodeHtmlEntities(author.name) || null,
  };
}

/**
 * @param {SemanticScholarPaper} paper
 * @returns {import('./types.js').ProviderPaper}
 */
function normalizePaper(paper) {
  return {
    paper_id: paper.paperId || null,
    external_ids: paper.externalIds || {},
    title: decodeHtmlEntities(paper.title) || null,
    abstract: decodeHtmlEntities(paper.abstract) || null,
    year: paper.year || null,
    venue: decodeHtmlEntities(paper.venue) || null,
    url: paper.url || null,
    citation_count: paper.citationCount ?? null,
    open_access_pdf_url: paper.openAccessPdf?.url || null,
    authors: Array.isArray(paper.authors) ? paper.authors.map(normalizeAuthor).filter((a) => a !== null) : [],
  };
}

/**
 * @param {import('./types.js').ProviderPaper[]} papers
 * @param {number} limit
 */
function limitNormalizedPapers(papers, limit) {
  return papers.slice(0, limit);
}

/** @param {unknown} value */
export function isRefHubApiKeyValue(value) {
  return typeof value === "string" && /^rhk_[^_]+_[^_]+$/.test(value.trim());
}

/**
 * @param {JsonBody} body
 * @returns {Normalized<"invalid_paper_id" | "invalid_limit", { seedPaperId: string; limit: number }>}
 */
export function normalizePaperListRequest(body, maxLimit = MAX_PAPER_LIST_LIMIT) {
  const seedPaperId = typeof body?.paper_id === "string" ? body.paper_id.trim() : "";
  if (!seedPaperId) {
    return {
      error: "invalid_paper_id",
      message: "Body must include a non-empty paper_id string",
    };
  }

  const rawLimit = body?.limit;
  if (rawLimit === undefined || rawLimit === null || rawLimit === "") {
    return {
      value: {
        seedPaperId,
        limit: DEFAULT_PAPER_LIST_LIMIT,
      },
    };
  }

  if (!Number.isInteger(rawLimit)) {
    return {
      error: "invalid_limit",
      message: `limit must be an integer between 1 and ${maxLimit}`,
    };
  }

  if (rawLimit < 1 || rawLimit > maxLimit) {
    return {
      error: "invalid_limit",
      message: `limit must be an integer between 1 and ${maxLimit}`,
    };
  }

  return {
    value: {
      seedPaperId,
      limit: rawLimit,
    },
  };
}

const MAX_RECOMMENDATION_SEED_IDS = 20;

// Semantic Scholar's recommendations endpoint already accepts multiple seed
// papers in one request (positivePaperIds is an array) and returns a single
// combined list -- so a vault's whole "find related papers" pass can be one
// upstream call instead of one per paper.
/**
 * @param {JsonBody} body
 * @returns {Normalized<"invalid_paper_id" | "invalid_limit", { seedPaperIds: string[]; limit: number }>}
 */
export function normalizeRecommendationsRequest(body) {
  const rawIds = Array.isArray(body?.paper_ids)
    ? body.paper_ids
    : typeof body?.paper_id === "string"
      ? [body.paper_id]
      : null;

  if (!rawIds) {
    return {
      error: "invalid_paper_id",
      message: "Body must include a non-empty paper_id string or paper_ids array",
    };
  }

  const seedPaperIds = [
    ...new Set(rawIds.map((/** @type {unknown} */ id) => (typeof id === "string" ? id.trim() : "")).filter(Boolean)),
  ];

  if (seedPaperIds.length === 0) {
    return {
      error: "invalid_paper_id",
      message: "Body must include a non-empty paper_id string or paper_ids array",
    };
  }

  if (seedPaperIds.length > MAX_RECOMMENDATION_SEED_IDS) {
    return {
      error: "invalid_paper_id",
      message: `paper_ids must contain at most ${MAX_RECOMMENDATION_SEED_IDS} entries`,
    };
  }

  const rawLimit = body?.limit;
  if (rawLimit === undefined || rawLimit === null || rawLimit === "") {
    return { value: { seedPaperIds, limit: DEFAULT_PAPER_LIST_LIMIT } };
  }

  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_PAPER_LIST_LIMIT) {
    return {
      error: "invalid_limit",
      message: `limit must be an integer between 1 and ${MAX_PAPER_LIST_LIMIT}`,
    };
  }

  return { value: { seedPaperIds, limit: rawLimit } };
}

/**
 * @param {JsonBody} body
 * @returns {Normalized<"invalid_lookup_request", { queryType: "doi" | "title"; queryValue: string }>}
 */
export function normalizePaperLookupRequest(body) {
  const doi = typeof body?.doi === "string" ? body.doi.trim() : "";
  const title = typeof body?.title === "string" ? body.title.trim() : "";

  if (doi && title) {
    return {
      error: "invalid_lookup_request",
      message: "Provide exactly one of doi or title",
    };
  }

  if (doi) {
    return {
      value: {
        queryType: "doi",
        queryValue: doi,
      },
    };
  }

  if (title) {
    return {
      value: {
        queryType: "title",
        queryValue: title,
      },
    };
  }

  return {
    error: "invalid_lookup_request",
    message: "Body must include a non-empty doi or title string",
  };
}

/**
 * @param {JsonBody} body
 * @returns {Normalized<"invalid_doi", { doi: string }>}
 */
export function normalizeSemanticScholarDoiRequest(body) {
  const doi = typeof body?.doi === "string" ? body.doi.trim() : "";

  if (!doi) {
    return {
      error: "invalid_doi",
      message: "Body must include a non-empty doi string",
    };
  }

  return {
    value: { doi },
  };
}

/**
 * @param {JsonBody} body
 * @returns {Normalized<"invalid_query" | "invalid_limit", { query: string; limit: number }>}
 */
export function normalizeSemanticScholarSearchRequest(body) {
  const query = typeof body?.query === "string" ? body.query.trim() : "";

  if (query.length < MIN_SEARCH_QUERY_LENGTH) {
    return {
      error: "invalid_query",
      message: `Body must include a query string with at least ${MIN_SEARCH_QUERY_LENGTH} characters`,
    };
  }

  const rawLimit = body?.limit;
  if (rawLimit === undefined || rawLimit === null || rawLimit === "") {
    return {
      value: {
        query,
        limit: DEFAULT_SEARCH_LIMIT,
      },
    };
  }

  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_SEARCH_LIMIT) {
    return {
      error: "invalid_limit",
      message: `limit must be an integer between 1 and ${MAX_SEARCH_LIMIT}`,
    };
  }

  return {
    value: {
      query,
      limit: rawLimit,
    },
  };
}

/**
 * @param {{ apiKey?: string | null; seedPaperId: string; limit: number; signal?: AbortSignal; url: URL; responseItemsPath: string[]; paperKey: string }} options
 * @returns {Promise<import('./types.js').ProviderPaper[]>}
 */
async function fetchSemanticScholarPaperList({
  apiKey,
  seedPaperId,
  limit,
  signal,
  url,
  responseItemsPath,
  paperKey,
}) {
  url.searchParams.set("fields", SEMANTIC_SCHOLAR_PAPER_FIELDS.join(","));
  url.searchParams.set("limit", String(limit));

  /** @type {Record<string, string>} */
  const headers = {
    accept: "application/json",
  };

  if (apiKey) {
    headers["x-api-key"] = apiKey;
  }

  const response = await requestSemanticScholar(url, {
    method: "GET",
    headers,
    signal,
  });
  assertSuccessfulSemanticScholarResponse(response, {
    code: "paper_not_found",
    message: "Semantic Scholar seed paper was not found",
    status: 404,
    details: { paper_id: seedPaperId },
  });

  const payload = await response.json();
  /** @type {any} */
  const responseItems = responseItemsPath.reduce((/** @type {any} */ value, key) => value?.[key], payload);
  const items = Array.isArray(responseItems) ? responseItems : [];

  return limitNormalizedPapers(
    items
    .map((/** @type {any} */ item) => item?.[paperKey])
    .filter((/** @type {unknown} */ paper) => paper && typeof paper === "object")
    .map(normalizePaper),
    limit,
  );
}

/**
 * @param {{ apiKey?: string | null; seedPaperIds: string[]; limit: number; signal?: AbortSignal }} options
 * @returns {Promise<import('./types.js').ProviderPaper[]>}
 */
export async function fetchSemanticScholarRecommendations({ apiKey, seedPaperIds, limit, signal }) {
  const url = new URL("https://api.semanticscholar.org/recommendations/v1/papers");
  url.searchParams.set("fields", SEMANTIC_SCHOLAR_PAPER_FIELDS.join(","));

  /** @type {Record<string, string>} */
  const headers = {
    "content-type": "application/json",
    accept: "application/json",
  };

  if (apiKey) {
    headers["x-api-key"] = apiKey;
  }

  const response = await requestSemanticScholar(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      positivePaperIds: seedPaperIds,
      negativePaperIds: [],
    }),
    signal,
  });
  assertSuccessfulSemanticScholarResponse(response, {
    code: "paper_not_found",
    message: "Semantic Scholar seed paper was not found",
    status: 404,
    details: { paper_ids: seedPaperIds },
  });

  const payload = /** @type {{ recommendedPapers?: SemanticScholarPaper[] } | null} */ (await response.json());
  const recommendedPapers = Array.isArray(payload?.recommendedPapers) ? payload.recommendedPapers : [];

  return limitNormalizedPapers(recommendedPapers.map(normalizePaper), limit);
}

const MAX_EMBEDDING_IDS = 500;

/**
 * SPECTER2 embeddings for up to 500 papers in one batch call (cascading citation expansion's
 * "similar" score). Ids are as Semantic Scholar takes them (`DOI:…` or its own). Returns id → vector;
 * papers it doesn't know, or without an embedding, are left out.
 * @param {{ apiKey?: string | null; ids: string[]; signal?: AbortSignal }} options
 * @returns {Promise<Map<string, number[]>>}
 */
export async function fetchSemanticScholarEmbeddings({ apiKey, ids, signal }) {
  if (ids.length > MAX_EMBEDDING_IDS) {
    throw createSemanticScholarError("semantic_scholar_batch_too_large", `Semantic Scholar takes at most ${MAX_EMBEDDING_IDS} ids per batch`, 400);
  }
  /** @type {Map<string, number[]>} */
  const vectors = new Map();
  if (!ids.length) return vectors;
  const url = new URL("https://api.semanticscholar.org/graph/v1/paper/batch");
  url.searchParams.set("fields", "embedding.specter_v2");
  /** @type {Record<string, string>} */
  const headers = { "content-type": "application/json", accept: "application/json" };
  if (apiKey) headers["x-api-key"] = apiKey;
  const response = await requestSemanticScholar(url, { method: "POST", headers, body: JSON.stringify({ ids }), signal });
  assertSuccessfulSemanticScholarResponse(response, null);
  const payload = /** @type {({ embedding?: { vector?: number[] } | null } | null)[] | null} */ (await response.json());
  (Array.isArray(payload) ? payload : []).forEach((paper, i) => {
    const vector = paper?.embedding?.vector;
    if (Array.isArray(vector) && vector.length) vectors.set(ids[i], vector);
  });
  return vectors;
}

/**
 * @param {{ apiKey?: string | null; seedPaperId: string; limit: number; signal?: AbortSignal }} options
 * @returns {Promise<import('./types.js').ProviderPaper[]>}
 */
export async function fetchSemanticScholarReferences({ apiKey, seedPaperId, limit, signal }) {
  const encodedPaperId = encodeURIComponent(seedPaperId);
  const url = new URL(`https://api.semanticscholar.org/graph/v1/paper/${encodedPaperId}/references`);

  return fetchSemanticScholarPaperList({
    apiKey,
    seedPaperId,
    limit,
    signal,
    url,
    responseItemsPath: ["data"],
    paperKey: "citedPaper",
  });
}

/**
 * @param {{ apiKey?: string | null; seedPaperId: string; limit: number; signal?: AbortSignal }} options
 * @returns {Promise<import('./types.js').ProviderPaper[]>}
 */
export async function fetchSemanticScholarCitations({ apiKey, seedPaperId, limit, signal }) {
  const encodedPaperId = encodeURIComponent(seedPaperId);
  const url = new URL(`https://api.semanticscholar.org/graph/v1/paper/${encodedPaperId}/citations`);

  return fetchSemanticScholarPaperList({
    apiKey,
    seedPaperId,
    limit,
    signal,
    url,
    responseItemsPath: ["data"],
    paperKey: "citingPaper",
  });
}

/**
 * @param {{ apiKey?: string | null; queryType: string; queryValue: string; signal?: AbortSignal }} options
 * @returns {Promise<string | null>}
 */
export async function fetchSemanticScholarPaperLookup({ apiKey, queryType, queryValue, signal }) {
  /** @type {Record<string, string>} */
  const headers = {
    accept: "application/json",
  };

  if (apiKey) {
    headers["x-api-key"] = apiKey;
  }

  const url =
    queryType === "doi"
      ? new URL(`https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(queryValue)}`)
      : new URL("https://api.semanticscholar.org/graph/v1/paper/search");

  url.searchParams.set("fields", SEMANTIC_SCHOLAR_LOOKUP_FIELDS.join(","));
  if (queryType === "title") {
    url.searchParams.set("query", queryValue);
    url.searchParams.set("limit", "1");
  }

  const response = await requestSemanticScholar(url, {
    method: "GET",
    headers,
    signal,
  });

  if (response.status === 404 && queryType === "doi") {
    return null;
  }

  assertSuccessfulSemanticScholarResponse(response, {
    code: "paper_not_found",
    message: "Semantic Scholar paper was not found",
    status: 404,
  });

  const payload = /** @type {{ paperId?: unknown; data?: { paperId?: unknown }[] } | null} */ (await response.json());
  const paperId =
    queryType === "doi"
      ? payload?.paperId
      : Array.isArray(payload?.data)
        ? payload.data[0]?.paperId
        : null;

  return typeof paperId === "string" && paperId.trim() ? paperId : null;
}

/**
 * @param {{ apiKey?: string | null; query: string; limit: number; signal?: AbortSignal }} options
 * @returns {Promise<import('./types.js').ProviderPaper[]>}
 */
export async function fetchSemanticScholarSearch({ apiKey, query, limit, signal }) {
  /** @type {Record<string, string>} */
  const headers = {
    accept: "application/json",
  };

  if (apiKey) {
    headers["x-api-key"] = apiKey;
  }

  const url = new URL("https://api.semanticscholar.org/graph/v1/paper/search/bulk");
  url.searchParams.set("query", query);
  url.searchParams.set("fields", SEMANTIC_SCHOLAR_PAPER_FIELDS.join(","));
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("sort", "citationCount:desc");

  const response = await requestSemanticScholar(url, {
    method: "GET",
    headers,
    signal,
  });
  assertSuccessfulSemanticScholarResponse(response, {
    code: "semantic_scholar_search_failed",
    message: "Semantic Scholar search failed",
    status: 502,
  });

  const payload = /** @type {{ data?: SemanticScholarPaper[] } | null} */ (await response.json());
  const papers = Array.isArray(payload?.data) ? payload.data : [];
  return limitNormalizedPapers(papers.map(normalizePaper), limit);
}

/**
 * @param {{ apiKey?: string | null; doi: string; signal?: AbortSignal }} options
 * @returns {Promise<import('./types.js').ProviderDoiMetadata | null>}
 */
export async function fetchSemanticScholarDoiMetadata({ apiKey, doi, signal }) {
  /** @type {Record<string, string>} */
  const headers = {
    accept: "application/json",
  };

  if (apiKey) {
    headers["x-api-key"] = apiKey;
  }

  const url = new URL(`https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}`);
  url.searchParams.set(
    "fields",
    ["title", "authors", "year", "venue", "publicationVenue", "abstract", "externalIds", "publicationTypes"].join(","),
  );

  const response = await requestSemanticScholar(url, {
    method: "GET",
    headers,
    signal,
  });

  if (response.status === 404) {
    return null;
  }

  assertSuccessfulSemanticScholarResponse(response, {
    code: "paper_not_found",
    message: "Semantic Scholar paper was not found",
    status: 404,
  });

  const work = /** @type {SemanticScholarPaper | null} */ (await response.json());
  const authors = Array.isArray(work?.authors)
    ? work.authors.map((author) => decodeHtmlEntities(author?.name) || "Unknown Author")
    : [];

  let publicationType = "article";
  const types = Array.isArray(work?.publicationTypes) ? work.publicationTypes : [];
  if (types.includes("Book") || types.includes("BookSection")) {
    publicationType = "book";
  } else if (types.includes("Conference")) {
    publicationType = "inproceedings";
  } else if (types.includes("Dissertation")) {
    publicationType = "thesis";
  } else if (types.includes("Report")) {
    publicationType = "report";
  }

  return {
    title: decodeHtmlEntities(work?.title) || "Untitled",
    authors,
    year: work?.year || undefined,
    journal: decodeHtmlEntities(work?.venue || work?.publicationVenue?.name) || undefined,
    doi,
    url: `https://doi.org/${doi}`,
    abstract: decodeHtmlEntities(work?.abstract) || undefined,
    type: publicationType,
  };
}
