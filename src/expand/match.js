// Is a found paper already in the vault? Matched by DOI (however it's written) or by title.

/** A DOI without its link or `doi:` prefix, lowercase; null when there's none. */
export function normalizeDoi(/** @type {string | null | undefined} */ doi) {
  const bare = String(doi ?? "").trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "").toLowerCase();
  return bare || null;
}

/** A title reduced to its letters and digits, for comparing. */
export const titleKey = (/** @type {string | null | undefined} */ title) =>
  String(title ?? "").toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Two titles name the same paper (case, punctuation and spacing ignored). */
export function sameTitle(/** @type {string | null | undefined} */ a, /** @type {string | null | undefined} */ b) {
  const ka = titleKey(a);
  return Boolean(ka) && ka === titleKey(b);
}

/** A title's words, for comparing: lowercase letters and digits, a plural s dropped. */
const titleWords = (/** @type {string | null | undefined} */ title) =>
  new Set(titleKey(title).split(" ").filter(Boolean).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w)));

/**
 * The found title holds most (80%) of my paper's title words: probably my paper, garbled or in another
 * version ("…Model Serving with PagedAttention" in "…Models (LLMs) Serving with Paged Attention of…").
 * One way only, and only for titles of eight words or more: a short title's words turn up in other
 * papers' titles ("Attention Is All You Need" in "Is Space-Time Attention All You Need for Video…").
 * And every word of four letters or more must be there (two adjacent words may join: "paged
 * attention" is "pagedattention"): a paper named after mine lacks its telling word ("TLoRA: …Low
 * Rank Adaptation of Large Language Models" isn't "LoRA: Low-Rank Adaptation of Large Language Models").
 */
const NEAR_COPY_MIN_WORDS = 8;
export function nearCopyTitle(/** @type {string | null | undefined} */ mine, /** @type {string | null | undefined} */ found) {
  const a = titleWords(mine), b = titleWords(found);
  if (a.size < NEAR_COPY_MIN_WORDS) return false;
  const words = titleKey(found).split(" ").filter(Boolean);
  const joined = new Set(words.slice(1).map((w, i) => words[i] + w));
  const has = (/** @type {string} */ w) => b.has(w) || joined.has(w);
  return [...a].filter(has).length / a.size >= 0.8 && [...a].filter((w) => w.length >= 4).every(has);
}
