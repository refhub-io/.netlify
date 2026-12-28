// The provider calls one expand request makes (src/expand/expand.js's deps), with the same keys,
// budget and rate limits as the other outside lookups: a user's own key first, else the shared one
// (OpenAlex: the shared daily budget; Semantic Scholar: the shared per-minute limit).
import { fetchOpenAlexCitingWorks, fetchOpenAlexSearch, fetchOpenAlexWorksByDois, fetchOpenAlexWorksByIds, OPENALEX_LIST_COST_USD, OPENALEX_SEARCH_COST_USD } from "../openalex.js";
import { fetchSemanticScholarEmbeddings, fetchSemanticScholarRecommendations } from "../semantic-scholar.js";
import { openAlexAvailable, openAlexPrimary, semanticScholarFetcher, takeOpenAlexBudgetUnlessOwn } from "../routes/semantic-scholar.js";

const coded = (/** @type {string} */ code, /** @type {string} */ message, /** @type {number} */ status) => Object.assign(new Error(message), { code, status });

/** Recommendations per seed chunk (Semantic Scholar returns up to 500). */
const RECOMMENDATIONS_PER_CHUNK = 100;
/** Topic search results for an empty vault's first round. */
const TOPIC_RESULTS = 50;

/** No retry once a request has run this long: functions stop at 10 s. */
const RETRY_DEADLINE_MS = 6000;

/**
 * Semantic Scholar's key allows one request a second, shared by the sources of a round that the web
 * app runs in parallel. A 429 is retried once, after 1–2 s (spread, so parallel sources don't meet
 * again), while the request still has time; a second 429 is the answer.
 * @template T
 * @param {() => Promise<T>} run
 * @param {{ startedAt: number; now?: () => number; sleep?: (ms: number) => Promise<void>; random?: () => number }} options
 * @returns {Promise<T>}
 */
export async function retryOnceWhenRateLimited(run, { startedAt, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), random = Math.random }) {
  try {
    return await run();
  } catch (error) {
    if (/** @type {any} */ (error)?.status !== 429 || now() - startedAt >= RETRY_DEADLINE_MS) throw error;
    await sleep(Math.round(1000 + random() * 1000));
    return run();
  }
}

/**
 * @param {import('../routes/semantic-scholar.js').Providers} providers
 * @param {{ startedAt?: number }} [options] when the request began, for the retry deadline
 * @returns {import('./expand.js').ExpandDeps}
 */
export function buildExpandDeps(providers, { startedAt = Date.now() } = {}) {
  const { config } = providers;
  const openAlexTimeout = () => AbortSignal.timeout(config.openalexTimeoutMs);
  const s2Timeout = () => AbortSignal.timeout(config.semanticScholarTimeoutMs);

  /** An OpenAlex call charged to the shared budget unless the user has a key. @template T @param {number} cost @param {import("../routes/semantic-scholar.js").KeyedFetch<T>} run */
  const openAlex = async (cost, run) => {
    if (!openAlexAvailable(providers)) throw coded("openalex_unavailable", "OpenAlex isn't configured", 503);
    const budget = await takeOpenAlexBudgetUnlessOwn(providers, cost);
    if (!budget.allowed) throw coded("openalex_budget_exhausted", "Today's shared OpenAlex budget is used up; add your own key or try tomorrow", 429);
    return openAlexPrimary(providers, run)();
  };

  return {
    worksByDois: (dois) => openAlex(OPENALEX_LIST_COST_USD, (apiKey) => fetchOpenAlexWorksByDois({ apiKey, dois, signal: openAlexTimeout() })),
    worksByIds: (ids) => openAlex(OPENALEX_LIST_COST_USD, (apiKey) => fetchOpenAlexWorksByIds({ apiKey, ids, signal: openAlexTimeout() })),
    citing: (ids, limit) => openAlex(OPENALEX_LIST_COST_USD * Math.ceil(limit / 200), (apiKey) => fetchOpenAlexCitingWorks({ apiKey, ids, limit, signal: openAlexTimeout() })),
    recommendations: (s2Ids) => retryOnceWhenRateLimited(semanticScholarFetcher(providers, (apiKey) => fetchSemanticScholarRecommendations({ apiKey, seedPaperIds: s2Ids, limit: RECOMMENDATIONS_PER_CHUNK, signal: s2Timeout() })), { startedAt }),
    embeddings: (s2Ids) => retryOnceWhenRateLimited(semanticScholarFetcher(providers, (apiKey) => fetchSemanticScholarEmbeddings({ apiKey, ids: s2Ids, signal: s2Timeout() })), { startedAt }),
    search: (topic) => openAlex(OPENALEX_SEARCH_COST_USD, (apiKey) => fetchOpenAlexSearch({ apiKey, query: topic, limit: TOPIC_RESULTS, signal: openAlexTimeout() })),
  };
}
