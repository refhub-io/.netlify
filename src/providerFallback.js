// @ts-check
/**
 * Tries OpenAlex, then Semantic Scholar when OpenAlex's failure allows it.
 * @template T
 * @param {{
 *   primary: () => Promise<T>;
 *   fallback: () => Promise<T>;
 *   isFallbackEligible: (error: unknown) => boolean;
 *   onProviderUsed?: (provider: 'openalex' | 'semantic_scholar') => void;
 * }} options
 * @returns {Promise<T>}
 */
export async function withProviderFallback({ primary, fallback, isFallbackEligible, onProviderUsed }) {
  /** @type {T} */
  let value;
  /** @type {'openalex' | 'semantic_scholar'} */
  let usedProvider;

  try {
    value = await primary();
    usedProvider = "openalex";
  } catch (error) {
    if (!isFallbackEligible(error)) {
      throw error;
    }

    value = await fallback();
    usedProvider = "semantic_scholar";
  }

  // Called outside the try/catch so a throwing onProviderUsed can't get
  // mistaken for a primary failure and trigger a spurious fallback attempt.
  onProviderUsed?.(usedProvider);
  return value;
}
