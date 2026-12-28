import { EXPAND_SOURCES, MAX_EXPAND_SEEDS } from "./limits.js";

/** @typedef {typeof EXPAND_SOURCES[number]} ExpandSource */

/**
 * An expand request: one source, and either seed papers (up to MAX_EXPAND_SEEDS; left out, the
 * vault's own papers) or a topic (an empty vault's first round).
 * @param {any} body
 * @returns {{ value: { source: ExpandSource; seeds: string[] | null; topic: string | null } } | { error: string; message: string }}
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
  return { value: { source, seeds, topic } };
}
