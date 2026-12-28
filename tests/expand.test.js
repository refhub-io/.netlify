// The expansion core (cascading citation expansion): one source per call, from seed papers to
// candidates with lineage (which seed, and how), flagged when already in the vault.
import { describe, expect, it, vi } from "vitest";
import { expandSource, scoreSimilarity } from "../src/expand/expand.js";
import { CITING_FETCH_CAP } from "../src/expand/limits.js";
import { normalizeDoi, sameTitle } from "../src/expand/match.js";

const paper = (n, extra = {}) => ({ paper_id: `W${n}`, external_ids: { DOI: `10.1/${n}` }, title: `Paper ${n}`, abstract: null, year: 2020, venue: "J", citation_count: n, authors: [{ name: "Ada" }], ...extra });
const work = (n, referenced = [], extra = {}) => ({ work_id: `W${n}`, doi: `10.1/${n}`, referenced: referenced.map((r) => `W${r}`), paper: paper(n, extra) });
const seed = (n, doi = `10.1/${n}`) => ({ id: `s${n}`, doi, title: `Seed ${n}`, year: 2019 });

function deps(overrides = {}) {
  return {
    worksByDois: vi.fn(async (dois) => dois.map((d) => work(Number(d.split("/")[1]), []))),
    worksByIds: vi.fn(async (ids) => ids.map((id) => work(Number(id.slice(1))))),
    citing: vi.fn(async () => []),
    recommendations: vi.fn(async () => []),
    embeddings: vi.fn(async () => new Map()),
    search: vi.fn(async () => []),
    ...overrides,
  };
}

describe("match", () => {
  it("normalizes DOIs and compares titles loosely", () => {
    expect(normalizeDoi("https://doi.org/10.1/AbC")).toBe("10.1/abc");
    expect(normalizeDoi("doi:10.1/X")).toBe("10.1/x");
    expect(normalizeDoi("")).toBeNull();
    expect(sameTitle("Attention Is All You Need.", "attention is all you need")).toBe(true);
    expect(sameTitle("Attention", "Attention again")).toBe(false);
  });
});

describe("expandSource", () => {
  it("references links each candidate to the seeds that cite it", async () => {
    const d = deps({ worksByDois: vi.fn(async () => [work(1, [9, 8]), work(2, [9])]) });
    const { candidates, meta } = await expandSource({ deps: d, source: "references", seeds: [seed(1), seed(2)], vaultPapers: [] });
    const nine = candidates.find((c) => c.paper.ids.openalex === "W9");
    expect(nine.links).toEqual([{ seed_id: "s1", how: "cited_by" }, { seed_id: "s2", how: "cited_by" }]);
    expect(candidates[0].paper.ids.openalex).toBe("W9"); // shared by most seeds first
    expect(meta).toMatchObject({ source: "references", seeds_used: 2, seeds_unresolved: [], provider: "openalex", max_seeds: 50 });
  });

  it("citing links the candidate to the seeds it cites", async () => {
    const d = deps({ worksByDois: vi.fn(async () => [work(1), work(2)]), citing: vi.fn(async () => [work(30, [1, 2, 77])]) });
    const { candidates } = await expandSource({ deps: d, source: "citing", seeds: [seed(1), seed(2)], vaultPapers: [] });
    expect(candidates[0].links).toEqual([{ seed_id: "s1", how: "cites" }, { seed_id: "s2", how: "cites" }]);
  });

  it("similar runs in chunks of 20 seeds", async () => {
    const seeds = Array.from({ length: 45 }, (_, i) => seed(i + 1));
    const d = deps({ recommendations: vi.fn(async (ids) => [paper(Number(ids[0].split("/")[1]) + 1000)]) });
    const { candidates, meta } = await expandSource({ deps: d, source: "similar", seeds, vaultPapers: [] });
    expect(d.recommendations.mock.calls.map(([ids]) => ids.length)).toEqual([20, 20, 5]);
    expect(d.recommendations.mock.calls[0][0][0]).toBe("DOI:10.1/1");
    expect(candidates[0].links.every((l) => l.how === "similar")).toBe(true);
    expect(meta.provider).toBe("semantic_scholar");
  });

  it("batches openalex calls at 50", async () => {
    const d = deps({ worksByDois: vi.fn(async () => [work(1, Array.from({ length: 120 }, (_, i) => 500 + i))]) });
    await expandSource({ deps: d, source: "references", seeds: [seed(1)], vaultPapers: [] });
    expect(d.worksByIds.mock.calls.map(([ids]) => ids.length)).toEqual([50, 50, 20]);
  });

  it("flags papers already in the vault by normalized doi and title", async () => {
    const d = deps({ worksByDois: vi.fn(async () => [work(1, [9, 8])]), worksByIds: vi.fn(async () => [work(9, [], { external_ids: { DOI: "10.1/NINE" } }), work(8, [], { external_ids: {}, title: "Old Friend." })]) });
    const vaultPapers = [{ id: "v9", doi: "https://doi.org/10.1/nine", title: "x", year: 2020 }, { id: "v8", doi: null, title: "old friend", year: 2001 }];
    const { candidates } = await expandSource({ deps: d, source: "references", seeds: [seed(1)], vaultPapers });
    expect(candidates.find((c) => c.paper.ids.openalex === "W9").in_vault).toBe("v9");
    expect(candidates.find((c) => c.paper.ids.openalex === "W8").in_vault).toBe("v8");
  });

  it("merges a paper found twice into one with both links", async () => {
    const d = deps({ worksByDois: vi.fn(async () => [work(1, [9]), work(2, [9])]) , worksByIds: vi.fn(async () => [work(9), work(9)]) });
    const { candidates } = await expandSource({ deps: d, source: "references", seeds: [seed(1), seed(2)], vaultPapers: [] });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].links).toHaveLength(2);
  });

  it("unresolved seeds are reported, not fatal", async () => {
    const d = deps({ worksByDois: vi.fn(async () => [work(1, [9])]) });
    const { candidates, meta } = await expandSource({ deps: d, source: "references", seeds: [seed(1), seed(2), { id: "s3", doi: null, title: "No DOI", year: 2000 }], vaultPapers: [] });
    expect(candidates).toHaveLength(1);
    expect(meta.seeds_used).toBe(1);
    expect(meta.seeds_unresolved.sort()).toEqual(["s2", "s3"]);
  });

  // Similarity has its own call now (one per round): the sources return at once, scores after.
  it("the sources don't ask for embeddings, and their candidates carry no similarity (it has its own call)", async () => {
    const d = deps({ worksByDois: vi.fn(async () => [work(1, [9, 8])]) });
    const { candidates } = await expandSource({ deps: d, source: "references", seeds: [seed(1)], vaultPapers: [] });
    expect(d.embeddings).not.toHaveBeenCalled();
    expect(candidates.every((c) => !("similarity" in c))).toBe(true);
  });

  it("citing asks for its 200 most cited papers: one OpenAlex page", async () => {
    expect(CITING_FETCH_CAP).toBe(200);
    const d = deps();
    await expandSource({ deps: d, source: "citing", seeds: [seed(1)], vaultPapers: [] });
    expect(d.citing.mock.calls[0][1]).toBe(200);
  });


  it("caps candidates and says truncated", async () => {
    const many = Array.from({ length: 250 }, (_, i) => work(1000 + i, [1]));
    const d = deps({ worksByDois: vi.fn(async () => [work(1)]), citing: vi.fn(async () => many) });
    const { candidates, meta } = await expandSource({ deps: d, source: "citing", seeds: [seed(1)], vaultPapers: [] });
    expect(candidates).toHaveLength(200);
    expect(meta.truncated).toBe(true);
  });

  it("topic returns search results without links", async () => {
    const d = deps({ search: vi.fn(async () => [paper(5), paper(6)]) });
    const { candidates, meta } = await expandSource({ deps: d, source: "similar", topic: "graph drawing", vaultPapers: [] });
    expect(d.search).toHaveBeenCalledWith("graph drawing");
    expect(candidates.map((c) => c.links)).toEqual([[], []]);
    expect(meta.seeds_used).toBe(0);
  });

  // Live: four reference batches one after another took 5.8 s of a 10 s function (OpenAlex allows
  // 10 requests a second, so they go together).
  it("reference batches are fetched together, not one after another", async () => {
    let inFlight = 0, most = 0;
    const d = deps({
      worksByDois: vi.fn(async () => [work(1, Array.from({ length: 200 }, (_, i) => 500 + i))]),
      worksByIds: vi.fn(async (ids) => { inFlight++; most = Math.max(most, inFlight); await new Promise((r) => setTimeout(r, 5)); inFlight--; return ids.map((id) => work(Number(id.slice(1)))); }),
    });
    const { candidates } = await expandSource({ deps: d, source: "references", seeds: [seed(1)], vaultPapers: [] });
    expect(d.worksByIds).toHaveBeenCalledTimes(4);
    expect(most).toBe(4);
    expect(candidates).toHaveLength(200);
  });


describe("scoreSimilarity", () => {
  it("scores each paper as the cosine to the seeds' mean embedding, in the order sent; null without one", async () => {
    const embeddings = vi.fn(async (ids) => new Map([["DOI:10.1/1", [1, 0]], ["DOI:10.1/2", [0, 1]], ["DOI:10.1/9", [1, 1]], ["s2x", [1, 0]]].filter(([id]) => ids.includes(id))));
    const { scores, meta } = await scoreSimilarity({ deps: deps({ embeddings }), seeds: [seed(1), seed(2), seed(3, null)], papers: [{ doi: "10.1/9", s2: null }, { doi: null, s2: "s2x" }, { doi: "10.1/none", s2: null }] });
    expect(embeddings).toHaveBeenCalledTimes(1);
    expect(embeddings.mock.calls[0][0]).toEqual(["DOI:10.1/1", "DOI:10.1/2", "DOI:10.1/9", "s2x", "DOI:10.1/none"]);
    expect(scores[0]).toBeCloseTo(1);
    expect(scores[1]).toBeCloseTo(Math.SQRT1_2);
    expect(scores[2]).toBeNull();
    expect(meta).toMatchObject({ source: "similarity", seeds_used: 2, seeds_unresolved: ["s3"], provider: "semantic_scholar" });
  });

  it("no seed embedding: every score is null, without failing", async () => {
    const { scores } = await scoreSimilarity({ deps: deps(), seeds: [seed(1)], papers: [{ doi: "10.1/9", s2: null }] });
    expect(scores).toEqual([null]);
  });

  it("a provider error is the call's error (the view shows no scores)", async () => {
    const embeddings = vi.fn(async () => { throw Object.assign(new Error("slow down"), { status: 429 }); });
    await expect(scoreSimilarity({ deps: deps({ embeddings }), seeds: [seed(1)], papers: [{ doi: "10.1/9", s2: null }] })).rejects.toMatchObject({ status: 429 });
  });
});
});
