import { getSupabaseAdmin } from "../auth.js";
import { getConfig } from "../config.js";
import { errorResponse, json, parseJsonBody } from "../http.js";
import {
  OPENALEX_CITATIONS_COST_USD,
  OPENALEX_RECOMMENDATIONS_COST_USD,
  OPENALEX_SEARCH_COST_USD,
  fetchOpenAlexCitations,
  fetchOpenAlexDoiMetadata,
  fetchOpenAlexPaperIdByTitle,
  fetchOpenAlexRecommendationsForSet,
  fetchOpenAlexReferences,
  fetchOpenAlexSearch,
  takeOpenAlexBudget,
} from "../openalex.js";
import { withProviderFallback } from "../providerFallback.js";
import { cleanDoi, fetchFromCrossRef, fetchFromDataCite } from "./import.js";
import { loadProviderKeys, withOwnKeyOr } from "../providerKeys.js";
import {
  fetchSemanticScholarCitations,
  fetchSemanticScholarDoiMetadata,
  fetchSemanticScholarPaperLookup,
  fetchSemanticScholarRecommendations,
  fetchSemanticScholarReferences,
  fetchSemanticScholarSearch,
  normalizePaperListRequest,
  normalizePaperLookupRequest,
  normalizeRecommendationsRequest,
  normalizeSemanticScholarDoiRequest,
  normalizeSemanticScholarSearchRequest,
  takeSemanticScholarRateLimit,
  takeSemanticScholarSlot,
} from "../semantic-scholar.js";

/**
 * What a paper route caches: its result and the provider that served it. The routes share one
 * cache and their results differ (papers, a paper id, DOI metadata), and a rate-limited request
 * carries a 429 response as its value, so `value` is left open.
 * @typedef {{ value: any; provider: string | null | undefined }} ProviderOutcome
 */
/** @typedef {{ value?: ProviderOutcome; promise?: Promise<ProviderOutcome>; expiresAt: number; staleUntil: number }} CacheEntry */
/**
 * One request's providers: who's asking, the API's config and the user's own keys.
 * @typedef {{
 *   supabase: import('../types.js').Supabase;
 *   userId: string;
 *   config: ReturnType<typeof getConfig>;
 *   keys: Record<import('../providerKeys.js').Provider, import('../providerKeys.js').OwnKey | null>;
 * }} Providers
 */
/** A provider call given an API key (the user's own, the shared one, or none). @template T @typedef {(apiKey: string | null | undefined) => Promise<T>} KeyedFetch */

const SEMANTIC_SCHOLAR_CACHE_TTL_MS = 60 * 1000;

const SEMANTIC_SCHOLAR_CACHE_STALE_TTL_MS = 10 * 60 * 1000;

/** @type {Map<string, CacheEntry>} */
const semanticScholarResponseCache = new Map();

const OPENALEX_FALLBACK_ELIGIBLE_CODES = new Set([
  "openalex_not_found",
  "openalex_error",
  "openalex_timeout",
  "openalex_unreachable",
]);

const OPENALEX_FETCHERS_BY_ROUTE = {
  references: fetchOpenAlexReferences,
  citations: fetchOpenAlexCitations,
};

const OPENALEX_COST_BY_ROUTE = {
  references: 0,
  citations: OPENALEX_CITATIONS_COST_USD,
};

function pruneSemanticScholarState(now = Date.now()) {
  for (const [key, entry] of semanticScholarResponseCache.entries()) {
    if (!entry.promise && (entry.staleUntil || entry.expiresAt) <= now) {
      semanticScholarResponseCache.delete(key);
    }
  }

}

// This gate protects the shared SEMANTIC_SCHOLAR_API_KEY specifically, so it
// must only fire on code paths that actually call Semantic Scholar -- not on
// every request to a route that OpenAlex could serve entirely on its own.
// Callers throw this from inside their fetchFromSemanticScholar closure
// (called lazily, only when SS is really about to be hit) rather than
// checking it upfront, so an exhausted SS bucket never blocks an
// OpenAlex-servable request. The code is deliberately distinct from the
// upstream "semantic_scholar_rate_limited" (SS's own 429) so the two are
// never confused by callers like the search route's stale-value fallback.
// ─── Users' own provider keys (#31) ─────────────────────────────────────────
// `providers` is { supabase, userId, config, keys }, built per request (on a cache miss only). A
// user's own key replaces the shared one and skips its shared rate limit or budget; when it fails
// because of the key, the request carries on as if the user had none.

/** A Semantic Scholar call: with the user's key, else rate-limited on the shared key. */
/**
 * @template T
 * @param {Providers} providers
 * @param {KeyedFetch<T>} fetchWithKey
 * @returns {() => Promise<T>}
 */
export function semanticScholarFetcher({ supabase, userId, config, keys }, fetchWithKey) {
  const db = serviceClient(supabase);
  return () => withOwnKeyOr({
    supabase: db,
    userId,
    provider: "semantic_scholar",
    own: keys.semantic_scholar,
    run: fetchWithKey,
    shared: async () => {
      // A paced slot for the one shared key; the per-minute limiter until the database has slots.
      const slot = await takeSemanticScholarSlot(db, config);
      if (slot) {
        if (!slot.allowed) throw createLocalPaperRateLimitError(Math.ceil(slot.waitMs / 1000));
        if (slot.waitMs > 0) await new Promise((resolve) => setTimeout(resolve, slot.waitMs));
      } else {
        const rateLimit = await takeSemanticScholarRateLimit(db, config);
        if (!rateLimit.allowed) throw createLocalPaperRateLimitError(rateLimit.retryAfterSeconds);
      }
      return fetchWithKey(config.semanticScholarApiKey);
    },
  });
}

/**
 * The client for provider bookkeeping (the limiters, users' own keys): tables only the service role
 * reads. A user-scoped client (a route marked rls: true) is swapped for the service role; others
 * (the service role itself, or a test's mock) are used as they are.
 * @param {any} supabase
 */
function serviceClient(supabase) {
  return supabase?.actsAsUser ? getSupabaseAdmin() : supabase;
}

/** @param {Providers} providers */
export function openAlexAvailable({ config, keys }) {
  return Boolean(keys.openalex?.key || config.openalexApiKey);
}

/** The shared OpenAlex budget, which a user's own key doesn't draw on. */
/**
 * @param {Providers} providers
 * @param {number} cost
 */
export async function takeOpenAlexBudgetUnlessOwn({ config, keys }, cost) {
  if (keys.openalex?.key) return { allowed: true, spentUsd: null };
  return takeOpenAlexBudgetOrFallback(config, cost);
}

/**
 * The OpenAlex call for withProviderFallback: with the user's key, else the shared one. A user's
 * key that fails because of the key falls through to Semantic Scholar, as a failing shared
 * OpenAlex call does.
 * @template T
 * @param {Providers} providers
 * @param {KeyedFetch<T>} fetchWithKey
 * @returns {() => Promise<T>}
 */
export function openAlexPrimary({ supabase, userId, config, keys }, fetchWithKey) {
  if (!keys.openalex?.key) return () => fetchWithKey(config.openalexApiKey);
  return () => withOwnKeyOr({
    supabase: serviceClient(supabase),
    userId,
    provider: "openalex",
    own: keys.openalex,
    run: fetchWithKey,
    shared: () => Promise.reject(Object.assign(new Error("The user's OpenAlex key failed"), { code: "openalex_error" })),
  });
}

/** @typedef {Error & { code: "local_paper_rate_limited"; retryAfterSeconds: number | null }} LocalRateLimitError */

/** @param {number | null} retryAfterSeconds */
function createLocalPaperRateLimitError(retryAfterSeconds) {
  const error = /** @type {LocalRateLimitError} */ (new Error("Too many paper-metadata requests; please retry shortly"));
  error.code = "local_paper_rate_limited";
  error.retryAfterSeconds = retryAfterSeconds;
  return error;
}

/**
 * @param {Error & { retryAfterSeconds?: number | null }} error
 * @param {string} requestId
 */
function buildLocalPaperRateLimitResponse(error, requestId) {
  return json(
    429,
    {
      error: {
        code: "rate_limit_exceeded",
        message: error.message,
        details: {
          retry_after_seconds: error.retryAfterSeconds,
        },
      },
      meta: {
        request_id: requestId,
      },
    },
    {
      "retry-after": String(error.retryAfterSeconds),
    },
  );
}

/**
 * @param {string} cacheKey
 * @returns {{ hit: true; value: ProviderOutcome | Promise<ProviderOutcome> } | { hit: false; value: null }}
 */
function getCachedSemanticScholarValue(cacheKey, now = Date.now()) {
  pruneSemanticScholarState(now);

  const existing = semanticScholarResponseCache.get(cacheKey);
  if (existing?.value && existing.expiresAt > now) {
    return { hit: true, value: existing.value };
  }

  if (existing?.promise) {
    return { hit: true, value: existing.promise };
  }

  return { hit: false, value: null };
}

/**
 * @param {string} cacheKey
 * @returns {{ hit: true; value: ProviderOutcome } | { hit: false; value: null }}
 */
function getStaleSemanticScholarValue(cacheKey, now = Date.now()) {
  pruneSemanticScholarState(now);

  const existing = semanticScholarResponseCache.get(cacheKey);
  if (existing?.value && (existing.staleUntil || existing.expiresAt) > now) {
    return { hit: true, value: existing.value };
  }

  return { hit: false, value: null };
}

/**
 * @param {string} cacheKey
 * @param {() => Promise<ProviderOutcome>} fetcher
 * @returns {Promise<ProviderOutcome>}
 */
async function getCachedSemanticScholarResponse(cacheKey, fetcher, now = Date.now()) {
  pruneSemanticScholarState(now);

  const existing = semanticScholarResponseCache.get(cacheKey);
  if (existing?.value && existing.expiresAt > now) {
    return existing.value;
  }

  if (existing?.promise) {
    return existing.promise;
  }

  const promise = (async () => {
    try {
      const value = await fetcher();
      semanticScholarResponseCache.set(cacheKey, {
        value,
        expiresAt: Date.now() + SEMANTIC_SCHOLAR_CACHE_TTL_MS,
        staleUntil: Date.now() + SEMANTIC_SCHOLAR_CACHE_STALE_TTL_MS,
      });
      return value;
    } catch (error) {
      semanticScholarResponseCache.delete(cacheKey);
      throw error;
    }
  })();

  semanticScholarResponseCache.set(cacheKey, {
    promise,
    expiresAt: now + SEMANTIC_SCHOLAR_CACHE_TTL_MS,
    staleUntil: now + SEMANTIC_SCHOLAR_CACHE_STALE_TTL_MS,
  });

  return promise;
}

/** @param {unknown} error */
function isOpenAlexFallbackEligible(error) {
  return OPENALEX_FALLBACK_ELIGIBLE_CODES.has(/** @type {import('../types.js').CodedError | null} */ (error)?.code ?? "");
}

// take_openalex_budget can throw for reasons unrelated to the budget itself
// (RPC missing because the migration hasn't been applied yet, a transient
// Postgres error, etc.). None of those should turn into a 500 -- they should
// no-op back to Semantic-Scholar-only, same as a real "budget exceeded".
/**
 * @param {ReturnType<typeof getConfig>} config
 * @param {number} cost
 */
async function takeOpenAlexBudgetOrFallback(config, cost) {
  try {
    return await takeOpenAlexBudget(getSupabaseAdmin(), config, cost);
  } catch (caught) {
    const error = /** @type {import('../types.js').CodedError} */ (caught);
    console.error("OpenAlex budget check failed; falling back to Semantic Scholar", {
      code: error?.code,
      message: error?.message,
    });
    return { allowed: false, spentUsd: null };
  }
}

/**
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').Supabase} supabase
 * @param {"references" | "citations"} routeName
 * @param {typeof fetchSemanticScholarReferences} fetcher
 * @param {{ maxLimit?: number }} [options] a higher limit for internal callers (bibbi's references)
 */
async function handleSemanticScholarPaperRoute(context, event, principal, supabase, routeName, fetcher, { maxLimit } = {}) {
  const parsedBody = parseJsonBody(event);
  if (!parsedBody.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const normalizedRequest = normalizePaperListRequest(parsedBody.value || {}, maxLimit);
  if (normalizedRequest.error) {
    return errorResponse(400, normalizedRequest.error, normalizedRequest.message, context.requestId);
  }

  const { seedPaperId, limit } = normalizedRequest.value;
  const cacheKey = `${routeName}:${seedPaperId}:${limit}`;
  const cached = getCachedSemanticScholarValue(cacheKey);
  // The fetcher resolves to {value, provider} and that whole tuple is what
  // gets cached/shared, so a concurrent request joining an in-flight promise
  // reads the real provider from the same object it's already awaiting --
  // no separate side-channel lookup that could race the write.
  const outcome = cached.hit
    ? await cached.value
    : await (async () => {
      const config = getConfig();
      const timeout = AbortSignal.timeout(config.semanticScholarTimeoutMs);
      const providers = { supabase, userId: principal?.userId, config, keys: await loadProviderKeys(supabase, principal?.userId) };
      const fetchFromSemanticScholar = semanticScholarFetcher(providers, async (apiKey) => {
        return fetcher({ apiKey, seedPaperId, limit, signal: timeout });
      });

      try {
        return await getCachedSemanticScholarResponse(cacheKey, async () => {
          const openAlexFetcher = OPENALEX_FETCHERS_BY_ROUTE[routeName];
          const doiMatch = /^DOI:(.+)$/i.exec(seedPaperId);

          if (!openAlexFetcher || !openAlexAvailable(providers) || !doiMatch) {
            return { value: await fetchFromSemanticScholar(), provider: "semantic_scholar" };
          }

          const cost = OPENALEX_COST_BY_ROUTE[routeName] ?? 0;
          if (cost > 0) {
            const budget = await takeOpenAlexBudgetUnlessOwn(providers, cost);
            if (!budget.allowed) {
              return { value: await fetchFromSemanticScholar(), provider: "semantic_scholar" };
            }
          }

          const bareDoi = doiMatch[1];
          const openAlexTimeout = AbortSignal.timeout(config.openalexTimeoutMs);
          let provider;
          const value = await withProviderFallback({
            primary: openAlexPrimary(providers, (apiKey) => openAlexFetcher({ apiKey, doi: bareDoi, limit, signal: openAlexTimeout })),
            fallback: fetchFromSemanticScholar,
            isFallbackEligible: isOpenAlexFallbackEligible,
            onProviderUsed: (usedProvider) => {
              provider = usedProvider;
            },
          });
          return { value, provider };
        });
      } catch (caught) {
        const error = /** @type {import('../types.js').CodedError} */ (caught);
        if (error?.code === "local_paper_rate_limited") {
          return { value: buildLocalPaperRateLimitResponse(error, context.requestId), provider: null };
        }
        throw error;
      }
    })();

  const { value: papers, provider } = outcome;

  if (papers?.statusCode) {
    return papers;
  }

  return json(200, {
    data: papers,
    meta: {
      request_id: context.requestId,
      paper_id: seedPaperId,
      limit,
      provider,
    },
  });
}

/**
 * @param {string[]} route
 */
export function isApiKeySemanticScholarRoute(route) {
  return route.length === 2 && route[0] === "semantic-scholar" && [
    "recommendations",
    "related",
    "references",
    "citations",
    "cited-by",
    "lookup",
    "doi-metadata",
    "search",
  ].includes(route[1]);
}

/**
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').Supabase} supabase
 * @param {string} routeName
 */
export async function handleSemanticScholarRoute(context, event, principal, supabase, routeName) {
  const canonicalRoute = routeName === "related" ? "recommendations" : routeName === "cited-by" ? "citations" : routeName;
  if (canonicalRoute === "recommendations") return handlePaperRecommendations(context, event, principal, supabase);
  if (canonicalRoute === "references") return handlePaperReferences(context, event, principal, supabase);
  if (canonicalRoute === "citations") return handlePaperCitations(context, event, principal, supabase);
  if (canonicalRoute === "lookup") return handlePaperLookup(context, event, principal, supabase);
  if (canonicalRoute === "doi-metadata") return handleSemanticScholarDoiMetadataRoute(context, event, principal, supabase);
  if (canonicalRoute === "search") return handleSemanticScholarSearchRoute(context, event, principal, supabase);
  return errorResponse(404, "route_not_found", "Route not found", context.requestId);
}

/**
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').Supabase} supabase
 */
async function handlePaperRecommendations(context, event, principal, supabase) {
  const parsedBody = parseJsonBody(event);
  if (!parsedBody.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const normalizedRequest = normalizeRecommendationsRequest(parsedBody.value || {});
  if (normalizedRequest.error) {
    return errorResponse(400, normalizedRequest.error, normalizedRequest.message, context.requestId);
  }

  const { seedPaperIds, limit } = normalizedRequest.value;
  const cacheKey = `recommendations:${[...seedPaperIds].sort().join(",")}:${limit}`;
  const cached = getCachedSemanticScholarValue(cacheKey);
  const outcome = cached.hit
    ? await cached.value
    : await (async () => {
      const config = getConfig();
      const providers = { supabase, userId: principal?.userId, config, keys: await loadProviderKeys(supabase, principal?.userId) };
      const fetchFromSemanticScholar = semanticScholarFetcher(providers, async (apiKey) => {

        const timeout = AbortSignal.timeout(config.semanticScholarTimeoutMs);
        return fetchSemanticScholarRecommendations({
          apiKey,
          seedPaperIds,
          limit,
          signal: timeout,
        });
      });

      // OpenAlex has no seed-id format of its own to mix with Semantic
      // Scholar's -- only DOI:-prefixed seeds are addressable there (see
      // fetchOpenAlexRecommendationsForSet). A batch is only OpenAlex-eligible
      // when every seed is DOI-addressable; a single non-DOI seed (e.g. a
      // title-lookup that itself fell back to a raw Semantic Scholar id)
      // sends the whole batch straight to Semantic Scholar, same as before.
      const dois = seedPaperIds
        .map((seedPaperId) => /^DOI:(.+)$/i.exec(seedPaperId)?.[1])
        .filter((doi) => doi !== undefined);

      try {
        return await getCachedSemanticScholarResponse(cacheKey, async () => {
          if (!openAlexAvailable(providers) || dois.length !== seedPaperIds.length) {
            return { value: await fetchFromSemanticScholar(), provider: "semantic_scholar" };
          }

          const budget = await takeOpenAlexBudgetUnlessOwn(providers, OPENALEX_RECOMMENDATIONS_COST_USD);
          if (!budget.allowed) {
            return { value: await fetchFromSemanticScholar(), provider: "semantic_scholar" };
          }

          const openAlexTimeout = AbortSignal.timeout(config.openalexTimeoutMs);
          let provider;
          const value = await withProviderFallback({
            primary: openAlexPrimary(providers, (apiKey) => fetchOpenAlexRecommendationsForSet({ apiKey, dois, limit, signal: openAlexTimeout })),
            fallback: fetchFromSemanticScholar,
            isFallbackEligible: isOpenAlexFallbackEligible,
            onProviderUsed: (usedProvider) => {
              provider = usedProvider;
            },
          });
          return { value, provider };
        });
      } catch (caught) {
        const error = /** @type {import('../types.js').CodedError} */ (caught);
        if (error?.code === "local_paper_rate_limited") {
          return { value: buildLocalPaperRateLimitResponse(error, context.requestId), provider: null };
        }
        throw error;
      }
    })();

  const { value: papers, provider } = outcome;

  if (papers?.statusCode) {
    return papers;
  }

  return json(200, {
    data: papers,
    meta: {
      request_id: context.requestId,
      paper_ids: seedPaperIds,
      provider,
      limit,
    },
  });
}

/**
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').Supabase} supabase
 */
async function handlePaperReferences(context, event, principal, supabase) {
  return handleSemanticScholarPaperRoute(context, event, principal, supabase, "references", fetchSemanticScholarReferences);
}

/** Most references bibbi asks Semantic Scholar for at once; the public route stays at 25. */
export const BIBBI_REFERENCES_LIMIT = 100;

/**
 * A paper's references for bibbi's paper_references (refhub-io/refhub.io#447): the references route,
 * same keys, rate limit, cache and OpenAlex fallback, with up to BIBBI_REFERENCES_LIMIT at once.
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').Supabase} supabase
 * @param {string} paperId a Semantic Scholar id, or DOI:<doi>
 */
export async function fetchReferencesForBibbi(context, principal, supabase, paperId) {
  const event = /** @type {import('../types.js').NetlifyEvent} */ ({ httpMethod: "POST", path: "/semantic-scholar/references", headers: {}, queryStringParameters: null,
    body: JSON.stringify({ paper_id: paperId, limit: BIBBI_REFERENCES_LIMIT }), isBase64Encoded: false });
  return handleSemanticScholarPaperRoute(context, event, principal, supabase, "references", fetchSemanticScholarReferences, { maxLimit: BIBBI_REFERENCES_LIMIT });
}

/**
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').Supabase} supabase
 */
async function handlePaperCitations(context, event, principal, supabase) {
  return handleSemanticScholarPaperRoute(context, event, principal, supabase, "citations", fetchSemanticScholarCitations);
}

/**
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').Supabase} supabase
 */
async function handlePaperLookup(context, event, principal, supabase) {
  const parsedBody = parseJsonBody(event);
  if (!parsedBody.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const normalizedRequest = normalizePaperLookupRequest(parsedBody.value || {});
  if (normalizedRequest.error) {
    return errorResponse(400, normalizedRequest.error, normalizedRequest.message, context.requestId);
  }

  const { queryType, queryValue } = normalizedRequest.value;
  if (queryType === "doi") {
    const normalizedDoi = queryValue.replace(/^doi:/i, "").trim();
    return json(200, {
      data: {
        paper_id: `DOI:${normalizedDoi}`,
      },
      meta: {
        request_id: context.requestId,
        query_type: queryType,
      },
    });
  }

  const cacheKey = `lookup:${queryType}:${queryValue}`;
  const cached = getCachedSemanticScholarValue(cacheKey);
  const outcome = cached.hit
    ? await cached.value
    : await (async () => {
      const config = getConfig();
      const providers = { supabase, userId: principal?.userId, config, keys: await loadProviderKeys(supabase, principal?.userId) };
      const fetchFromSemanticScholar = semanticScholarFetcher(providers, async (apiKey) => {

        const timeout = AbortSignal.timeout(config.semanticScholarTimeoutMs);
        return fetchSemanticScholarPaperLookup({
          apiKey,
          queryType,
          queryValue,
          signal: timeout,
        });
      });

      try {
        return await getCachedSemanticScholarResponse(cacheKey, async () => {
          if (!openAlexAvailable(providers)) {
            return { value: await fetchFromSemanticScholar(), provider: "semantic_scholar" };
          }

          const budget = await takeOpenAlexBudgetUnlessOwn(providers, OPENALEX_SEARCH_COST_USD);
          if (!budget.allowed) {
            return { value: await fetchFromSemanticScholar(), provider: "semantic_scholar" };
          }

          const openAlexTimeout = AbortSignal.timeout(config.openalexTimeoutMs);
          let provider;
          const value = await withProviderFallback({
            primary: openAlexPrimary(providers, (apiKey) => fetchOpenAlexPaperIdByTitle({ apiKey, title: queryValue, signal: openAlexTimeout })),
            fallback: fetchFromSemanticScholar,
            isFallbackEligible: isOpenAlexFallbackEligible,
            onProviderUsed: (usedProvider) => {
              provider = usedProvider;
            },
          });
          return { value, provider };
        });
      } catch (caught) {
        const error = /** @type {import('../types.js').CodedError} */ (caught);
        if (error?.code === "local_paper_rate_limited") {
          return { value: buildLocalPaperRateLimitResponse(error, context.requestId), provider: null };
        }

        const stale = getStaleSemanticScholarValue(cacheKey);
        if (error?.code === "semantic_scholar_rate_limited" && stale.hit) {
          return stale.value;
        }

        throw error;
      }
    })();

  const { value: paperId, provider } = outcome;

  if (paperId?.statusCode) {
    return paperId;
  }

  return json(200, {
    data: {
      paper_id: paperId,
    },
    meta: {
      request_id: context.requestId,
      query_type: queryType,
      provider,
    },
  });
}

/**
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').Supabase} supabase
 */
async function handleSemanticScholarSearchRoute(context, event, principal, supabase) {
  const parsedBody = parseJsonBody(event);
  if (!parsedBody.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const normalizedRequest = normalizeSemanticScholarSearchRequest(parsedBody.value || {});
  if (normalizedRequest.error) {
    return errorResponse(400, normalizedRequest.error, normalizedRequest.message, context.requestId);
  }

  const { query, limit } = normalizedRequest.value;
  const cacheKey = `search:${query.toLowerCase()}:${limit}`;
  const cached = getCachedSemanticScholarValue(cacheKey);
  // The fetcher resolves to {value, provider}, and that tuple is what's
  // cached/shared (including the stale fallback below), so every reader --
  // fresh, in-flight-joined, or stale -- gets the provider from the exact
  // object it's already awaiting, with no separate side-channel to race.
  const outcome = cached.hit
    ? await cached.value
    : await (async () => {
      const config = getConfig();
      const timeout = AbortSignal.timeout(config.semanticScholarTimeoutMs);
      const providers = { supabase, userId: principal?.userId, config, keys: await loadProviderKeys(supabase, principal?.userId) };
      const fetchFromSemanticScholar = semanticScholarFetcher(providers, async (apiKey) => {
        return fetchSemanticScholarSearch({ apiKey, query, limit, signal: timeout });
      });

      try {
        return await getCachedSemanticScholarResponse(cacheKey, async () => {
          if (!openAlexAvailable(providers)) {
            return { value: await fetchFromSemanticScholar(), provider: "semantic_scholar" };
          }

          const budget = await takeOpenAlexBudgetUnlessOwn(providers, OPENALEX_SEARCH_COST_USD);
          if (!budget.allowed) {
            return { value: await fetchFromSemanticScholar(), provider: "semantic_scholar" };
          }

          const openAlexTimeout = AbortSignal.timeout(config.openalexTimeoutMs);
          let provider;
          const value = await withProviderFallback({
            primary: openAlexPrimary(providers, (apiKey) => fetchOpenAlexSearch({ apiKey, query, limit, signal: openAlexTimeout })),
            fallback: fetchFromSemanticScholar,
            isFallbackEligible: isOpenAlexFallbackEligible,
            onProviderUsed: (usedProvider) => {
              provider = usedProvider;
            },
          });
          return { value, provider };
        });
      } catch (caught) {
        const error = /** @type {import('../types.js').CodedError} */ (caught);
        if (error?.code === "local_paper_rate_limited") {
          return { value: buildLocalPaperRateLimitResponse(error, context.requestId), provider: null };
        }

        const stale = getStaleSemanticScholarValue(cacheKey);
        if (error?.code === "semantic_scholar_rate_limited" && stale.hit) {
          return stale.value;
        }

        throw error;
      }
    })();

  const { value: papers, provider } = outcome;

  if (papers?.statusCode) {
    return papers;
  }

  return json(200, {
    data: papers,
    meta: {
      request_id: context.requestId,
      query,
      limit,
      provider,
    },
  });
}

/**
 * CrossRef's or DataCite's record as the route's DOI metadata: its empty fields left out, as the other providers' are.
 * @param {import('./import.js').DoiMetadata} work
 * @param {string} doi
 * @returns {import('../types.js').ProviderDoiMetadata}
 */
function crossRefToDoiMetadata(work, doi) {
  return {
    title: work.title,
    authors: work.authors,
    year: work.year ?? undefined,
    journal: work.journal ?? undefined,
    volume: work.volume ?? undefined,
    issue: work.issue ?? undefined,
    pages: work.pages ?? undefined,
    doi,
    url: work.url,
    abstract: work.abstract ?? undefined,
    type: work.type,
  };
}

/**
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').Supabase} supabase
 */
async function handleSemanticScholarDoiMetadataRoute(context, event, principal, supabase) {
  // CrossRef first (no key needed, and the richest record: volume, issue, pages), then DataCite (no
  // key either: arXiv and repository DOIs), then OpenAlex and Semantic Scholar as before. It's the web app's DOI lookup too (refhub.io#268), which tried the
  // same providers in the same order from the browser.
  const config = getConfig();

  const parsedBody = parseJsonBody(event);
  if (!parsedBody.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const normalizedRequest = normalizeSemanticScholarDoiRequest(parsedBody.value || {});
  if (normalizedRequest.error) {
    return errorResponse(400, normalizedRequest.error, normalizedRequest.message, context.requestId);
  }

  // Without its doi.org or doi: prefix, as every provider expects it.
  const doi = cleanDoi(normalizedRequest.value.doi);
  const cacheKey = `doi-metadata:${doi}`;
  const cached = getCachedSemanticScholarValue(cacheKey);
  // The fetcher resolves to {value, provider}, cached/shared as a single
  // tuple, so a concurrent request joining an in-flight promise reads the
  // real provider from the same object it's already awaiting.
  const outcome = cached.hit
    ? await cached.value
    : await (async () => {
      const timeout = AbortSignal.timeout(config.semanticScholarTimeoutMs);
      const providers = { supabase, userId: principal?.userId, config, keys: await loadProviderKeys(supabase, principal?.userId) };
      const fetchFromSemanticScholar = semanticScholarFetcher(providers, async (apiKey) => {
        return fetchSemanticScholarDoiMetadata({ apiKey, doi, signal: timeout });
      });

      try {
        // CrossRef and DataCite have an abstract only when the publisher deposited one (6 of 20 DOIs
        // across fields); OpenAlex had 16 of 20. A record without one gets the abstract alone from
        // OpenAlex, then Semantic Scholar; a failed fill leaves the record as it was.
        /** @param {import('../types.js').ProviderDoiMetadata} record @param {"crossref" | "datacite"} provider */
        const withAbstract = async (record, provider) => {
          if (record.abstract) return { value: record, provider, abstractProvider: provider };
          if (openAlexAvailable(providers)) {
            try {
              const oa = await openAlexPrimary(providers, (apiKey) => fetchOpenAlexDoiMetadata({ apiKey, doi, signal: AbortSignal.timeout(config.openalexTimeoutMs) }))();
              if (oa?.abstract) return { value: { ...record, abstract: oa.abstract }, provider, abstractProvider: "openalex" };
            } catch { /* the record stands without an abstract */ }
          }
          if (config.semanticScholarApiKey || providers.keys.semantic_scholar?.key) {
            try {
              const s2 = await fetchFromSemanticScholar();
              if (s2?.abstract) return { value: { ...record, abstract: s2.abstract }, provider, abstractProvider: "semantic_scholar" };
            } catch { /* the record stands without an abstract */ }
          }
          return { value: record, provider, abstractProvider: null };
        };
        return await getCachedSemanticScholarResponse(cacheKey, async () => {
          const crossRef = await fetchFromCrossRef(doi);
          if (crossRef) return withAbstract(crossRefToDoiMetadata(crossRef, doi), "crossref");
          // arXiv, Zenodo and other repositories register their DOIs with DataCite, which CrossRef doesn't know.
          const dataCite = await fetchFromDataCite(doi);
          if (dataCite) return withAbstract(crossRefToDoiMetadata(dataCite, doi), "datacite");
          if (!config.semanticScholarApiKey && !config.openalexApiKey && !providers.keys.openalex?.key && !providers.keys.semantic_scholar?.key) {
            // No other provider is set up on this server: CrossRef's answer is the answer.
            return { value: null, provider: "crossref" };
          }
          if (!openAlexAvailable(providers)) {
            return { value: await fetchFromSemanticScholar(), provider: "semantic_scholar" };
          }

          const openAlexTimeout = AbortSignal.timeout(config.openalexTimeoutMs);
          let provider;
          const value = await withProviderFallback({
            primary: openAlexPrimary(providers, (apiKey) => fetchOpenAlexDoiMetadata({ apiKey, doi, signal: openAlexTimeout })),
            fallback: fetchFromSemanticScholar,
            isFallbackEligible: isOpenAlexFallbackEligible,
            onProviderUsed: (usedProvider) => {
              provider = usedProvider;
            },
          });
          return { value, provider };
        });
      } catch (caught) {
        const error = /** @type {import('../types.js').CodedError} */ (caught);
        if (error?.code === "local_paper_rate_limited") {
          return { value: buildLocalPaperRateLimitResponse(error, context.requestId), provider: null };
        }
        throw error;
      }
    })();

  const { value: metadata, provider } = outcome;
  // Where the abstract came from, when it isn't the provider's own (a CrossRef record filled from OpenAlex).
  const abstractProvider = "abstractProvider" in outcome ? outcome.abstractProvider : (metadata?.abstract ? provider : null);

  if (metadata?.statusCode) {
    return metadata;
  }

  return json(200, {
    data: metadata,
    meta: {
      request_id: context.requestId,
      doi,
      provider,
      abstract_provider: abstractProvider,
    },
  });
}
