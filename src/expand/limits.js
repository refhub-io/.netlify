// Cascading citation expansion (POST /vaults/:vaultId/expand): how much one request may do.
// One round expands from at most MAX_EXPAND_SEEDS papers. The web app reads the number from each
// answer's meta.max_seeds, so this is the one place it's set.

/** Seed papers per round: one OpenAlex OR-filter batch, so each per-source request stays small. */
export const MAX_EXPAND_SEEDS = 50;
/** Values in one OpenAlex OR filter (`a|b|…`): the docs say 50 in one place and 100 in another. */
export const OPENALEX_OR_BATCH = 50;
/** Seeds in one Semantic Scholar recommendations call (the API's MAX_RECOMMENDATION_SEED_IDS). */
export const S2_REC_SEED_BATCH = 20;
/** References whose details are fetched, the ones most seeds share first. */
export const REFERENCE_DETAIL_CAP = 200;
/** Citing works fetched, most cited first: one OpenAlex page, to stay well inside 10 s. */
export const CITING_FETCH_CAP = 200;
/** Candidates one answer returns. */
export const CANDIDATE_RETURN_CAP = 200;
/** Papers one similarity call scores: with up to 50 seeds, inside Semantic Scholar's 500-id batch. */
export const MAX_SIMILARITY_PAPERS = 450;
/**
 * The sources one request can ask for. "similarity" is the round's last call: the cards the three
 * others found, scored against the seeds (one Semantic Scholar call per round, not one per source).
 */
export const EXPAND_SOURCES = /** @type {const} */ (["references", "citing", "similar", "similarity"]);
