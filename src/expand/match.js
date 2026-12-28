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
