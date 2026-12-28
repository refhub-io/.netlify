import { EXPAND_SOURCES, MAX_EXPAND_SEEDS, MAX_SIMILARITY_PAPERS } from "./limits.js";
import { normalizeDoi } from "./match.js";

/** @typedef {typeof EXPAND_SOURCES[number]} ExpandSource */

/**
 * An expand request: one source, and either seed papers (up to MAX_EXPAND_SEEDS; left out, the
 * vault's own papers) or a topic (an empty vault's first round). "similarity" also takes the papers to
 * score, each by DOI or Semantic Scholar id.
 * @param {any} body
 * @returns {{ value: { source: ExpandSource; seeds: string[] | null; topic: string | null; papers: { doi: string | null; s2: string | null }[] | null } } | { error: string; message: string }}
 */
export function normalizeExpandRequest(body) {
  const source = body?.source;
  if (!EXPAND_SOURCES.includes(source)) {
    return { error: "invalid_source", message: `source must be one of ${EXPAND_SOURCES.join(", ")}` };
  }
  const topic = typeof body?.topic === "string" && body.topic.trim() ? body.topic.trim() : null;
  /** @type {string[] | null} */
  let seeds = null;
  if (body?.seeds !== undefined) {
    if (!Array.isArray(body.seeds) || body.seeds.length === 0 || !body.seeds.every((/** @type {unknown} */ s) => typeof s === "string" && s.trim())) {
      return { error: "invalid_seeds", message: "seeds must be a non-empty list of paper ids" };
    }
    seeds = [...new Set(body.seeds.map((/** @type {string} */ s) => s.trim()))];
    if (seeds.length > MAX_EXPAND_SEEDS) {
      return { error: "too_many_seeds", message: `A round expands from at most ${MAX_EXPAND_SEEDS} papers (provider limits)` };
    }
  }
  if (seeds && topic) return { error: "seeds_or_topic", message: "Send seeds or a topic, not both" };
  if (source !== "similarity") return { value: { source, seeds, topic, papers: null } };
  if (topic) return { error: "seeds_or_topic", message: "Similarity scores papers against seeds, not a topic" };
  const raw = body?.papers;
  const papers = Array.isArray(raw)
    ? raw.map((/** @type {any} */ p) => ({
      doi: typeof p?.doi === "string" ? normalizeDoi(p.doi.trim()) : null,
      s2: typeof p?.s2 === "string" && p.s2.trim() ? p.s2.trim() : null,
    }))
    : [];
  if (!papers.length || papers.some((p) => !p.doi && !p.s2)) {
    return { error: "invalid_papers", message: "papers must be a non-empty list, each with a doi or an s2 id" };
  }
  if (papers.length > MAX_SIMILARITY_PAPERS) {
    return { error: "too_many_papers", message: `One similarity call scores at most ${MAX_SIMILARITY_PAPERS} papers` };
  }
  return { value: { source, seeds, topic, papers } };
}
