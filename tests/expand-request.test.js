// POST /vaults/:vaultId/expand (cascading citation expansion): what a request may ask for.
import { describe, expect, it } from "vitest";
import { normalizeExpandRequest } from "../src/expand/request.js";
import { MAX_EXPAND_SEEDS, MAX_SIMILARITY_PAPERS } from "../src/expand/limits.js";

describe("normalizeExpandRequest", () => {
  it("accepts a source with seeds, deduped and trimmed", () => {
    expect(normalizeExpandRequest({ source: "citing", seeds: [" a ", "a", "b"] }).value).toEqual({ source: "citing", seeds: ["a", "b"], topic: null, papers: null });
  });

  it("refuses an unknown source, more than 50 seeds, and both seeds and topic", () => {
    expect(MAX_EXPAND_SEEDS).toBe(50);
    expect(normalizeExpandRequest({ source: "x" }).error).toBe("invalid_source");
    expect(normalizeExpandRequest({ source: "citing", seeds: Array.from({ length: 51 }, (_, i) => `s${i}`) }).error).toBe("too_many_seeds");
    expect(normalizeExpandRequest({ source: "similar", seeds: ["a"], topic: "maps" }).error).toBe("seeds_or_topic");
  });

  it("a topic alone is allowed (an empty vault's first round); seeds left out means the vault's papers", () => {
    expect(normalizeExpandRequest({ source: "similar", topic: " graph drawing " }).value).toEqual({ source: "similar", seeds: null, topic: "graph drawing", papers: null });
    expect(normalizeExpandRequest({ source: "references" }).value).toEqual({ source: "references", seeds: null, topic: null, papers: null });
  });

  it("seeds must be a list of strings, and not empty when given", () => {
    expect(normalizeExpandRequest({ source: "citing", seeds: "a" }).error).toBe("invalid_seeds");
    expect(normalizeExpandRequest({ source: "citing", seeds: [] }).error).toBe("invalid_seeds");
    expect(normalizeExpandRequest({ source: "citing", seeds: [1] }).error).toBe("invalid_seeds");
  });

  // One similarity call per round, after its three sources: the cards' ids, scored against the seeds.
  it("similarity takes the round's papers by DOI or Semantic Scholar id, at most 450", () => {
    expect(MAX_SIMILARITY_PAPERS).toBe(450);
    expect(normalizeExpandRequest({ source: "similarity", seeds: ["a"], papers: [{ doi: " 10.1/X " }, { s2: "abc" }] }).value)
      .toEqual({ source: "similarity", seeds: ["a"], topic: null, papers: [{ doi: "10.1/x", s2: null }, { doi: null, s2: "abc" }] });
    expect(normalizeExpandRequest({ source: "similarity" }).error).toBe("invalid_papers");
    expect(normalizeExpandRequest({ source: "similarity", papers: [{}] }).error).toBe("invalid_papers");
    expect(normalizeExpandRequest({ source: "similarity", papers: Array.from({ length: 451 }, (_, i) => ({ s2: `p${i}` })) }).error).toBe("too_many_papers");
    expect(normalizeExpandRequest({ source: "similarity", topic: "maps", papers: [{ s2: "a" }] }).error).toBe("seeds_or_topic");
  });
});
