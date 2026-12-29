// POST /vaults/:vaultId/expand (cascading citation expansion): what a request may ask for.
import { describe, expect, it } from "vitest";
import { normalizeExpandRequest } from "../src/expand/request.js";
import { MAX_EXPAND_SEEDS } from "../src/expand/limits.js";

describe("normalizeExpandRequest", () => {
  it("accepts a source with seeds, deduped and trimmed", () => {
    expect(normalizeExpandRequest({ source: "citing", seeds: [" a ", "a", "b"] }).value).toEqual({ source: "citing", seeds: ["a", "b"], topic: null });
  });

  it("refuses an unknown source, more than 50 seeds, and both seeds and topic", () => {
    expect(MAX_EXPAND_SEEDS).toBe(50);
    expect(normalizeExpandRequest({ source: "x" }).error).toBe("invalid_source");
    expect(normalizeExpandRequest({ source: "citing", seeds: Array.from({ length: 51 }, (_, i) => `s${i}`) }).error).toBe("too_many_seeds");
    expect(normalizeExpandRequest({ source: "similar", seeds: ["a"], topic: "maps" }).error).toBe("seeds_or_topic");
  });

  it("a topic alone is allowed (an empty vault's first round); seeds left out means the vault's papers", () => {
    expect(normalizeExpandRequest({ source: "similar", topic: " graph drawing " }).value).toEqual({ source: "similar", seeds: null, topic: "graph drawing" });
    expect(normalizeExpandRequest({ source: "references" }).value).toEqual({ source: "references", seeds: null, topic: null });
  });

  it("seeds must be a list of strings, and not empty when given", () => {
    expect(normalizeExpandRequest({ source: "citing", seeds: "a" }).error).toBe("invalid_seeds");
    expect(normalizeExpandRequest({ source: "citing", seeds: [] }).error).toBe("invalid_seeds");
    expect(normalizeExpandRequest({ source: "citing", seeds: [1] }).error).toBe("invalid_seeds");
  });

  // Similarity came from Semantic Scholar; the score is OpenAlex's relatedness now, on every card.
  it("similarity is no longer a source", () => {
    expect(normalizeExpandRequest({ source: "similarity", papers: [{ doi: "10.1/x" }] }).error).toBe("invalid_source");
  });

});
