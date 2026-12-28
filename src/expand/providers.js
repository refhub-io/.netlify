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

/**
 * @param {import('../routes/semantic-scholar.js').Providers} providers
 * @returns {import('./expand.js').ExpandDeps}
 */
export function buildExpandDeps(providers) {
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
    recommendations: (s2Ids) => semanticScholarFetcher(providers, (apiKey) => fetchSemanticScholarRecommendations({ apiKey, seedPaperIds: s2Ids, limit: RECOMMENDATIONS_PER_CHUNK, signal: s2Timeout() }))(),
    embeddings: (s2Ids) => semanticScholarFetcher(providers, (apiKey) => fetchSemanticScholarEmbeddings({ apiKey, ids: s2Ids, signal: s2Timeout() }))(),
    search: (topic) => openAlex(OPENALEX_SEARCH_COST_USD, (apiKey) => fetchOpenAlexSearch({ apiKey, query: topic, limit: TOPIC_RESULTS, signal: openAlexTimeout() })),
  };
}
