// The expansion core (cascading citation expansion): one source per call, from seed papers to
// candidates with lineage (which seed, and how), flagged when already in the vault.
import { describe, expect, it, vi } from "vitest";
import { expandSource } from "../src/expand/expand.js";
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

  // Live comparison (5 papers): OpenAlex related works were on topic, Semantic Scholar's
  // recommendations looser and almost all from this year, with no overlap; and they used the
  // Semantic Scholar rate limit. So "similar" is OpenAlex's related works.
  it("similar is OpenAlex's related works, the ones most seeds share first; no Semantic Scholar", async () => {
    const d = deps({
      worksByDois: vi.fn(async () => [{ ...work(1), related: ["W8", "W9"] }, { ...work(2), related: ["W9"] }]),
      worksByIds: vi.fn(async (ids) => ids.map((id) => work(Number(id.slice(1))))),
    });
    const { candidates, meta } = await expandSource({ deps: d, source: "similar", seeds: [seed(1), seed(2)], vaultPapers: [] });
    expect(d.recommendations).toBeUndefined();
    expect(candidates[0].paper.ids.openalex).toBe("W9");
    expect(candidates[0].links).toEqual([{ seed_id: "s1", how: "similar" }, { seed_id: "s2", how: "similar" }]);
    expect(candidates.map((c) => c.paper.ids.openalex)).toEqual(["W9", "W8"]);
    expect(meta).toMatchObject({ provider: "openalex", seeds_used: 2 });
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
  it("the sources ask no one for embeddings: no Semantic Scholar in expansion", async () => {
    const d = deps({ worksByDois: vi.fn(async () => [work(1, [9, 8])]) });
    await expandSource({ deps: d, source: "references", seeds: [seed(1)], vaultPapers: [] });
    expect(d.embeddings).toBeUndefined();
  });


  // Most cited alone favours old papers; the newest follow-ups come too (OpenAlex, in parallel).
  it("citing asks for its 150 most cited and its 50 newest papers, together, merged", async () => {
    expect(CITING_FETCH_CAP).toBe(200);
    const d = deps({
      worksByDois: vi.fn(async () => [work(1)]),
      citing: vi.fn(async (_ids, _limit, sort) => (sort === "publication_date:desc" ? [work(31, [1]), work(30, [1])] : [work(30, [1])])),
    });
    const { candidates } = await expandSource({ deps: d, source: "citing", seeds: [seed(1)], vaultPapers: [] });
    expect(d.citing.mock.calls.map((c) => [c[1], c[2]])).toEqual([[150, "cited_by_count:desc"], [50, "publication_date:desc"]]);
    expect(candidates.map((c) => c.paper.ids.openalex).sort()).toEqual(["W30", "W31"]);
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




// Tested on 13 papers' related works: 2 translations, 2 non-papers (a news item, a project page) and
// a conference abstract; replies and comments (letters) were the debate about the paper.
describe("papers only", () => {
  const w = (n, type, language = "en", extra = {}) => ({ ...work(n), type, language, paratext: false, ...extra });
  it("similar drops abstracts, non-papers and other languages; keeps replies and comments", async () => {
    const d = deps({
      worksByDois: vi.fn(async () => [{ ...w(1, "article"), related: ["W2", "W3", "W4", "W5", "W6", "W7"] }]),
      worksByIds: vi.fn(async () => [w(2, "article"), w(3, "letter"), w(4, "conference-abstract"), w(5, "other"), w(6, "article", "es"), w(7, "article", "en", { paratext: true })]),
    });
    const { candidates } = await expandSource({ deps: d, source: "similar", seeds: [seed(1)], vaultPapers: [] });
    expect(candidates.map((c) => c.paper.ids.openalex).sort()).toEqual(["W2", "W3"]);
  });

  it("references and citing drop non-papers too, but keep papers in other languages (real citations)", async () => {
    const d = deps({
      worksByDois: vi.fn(async () => [w(1, "article")]),
      citing: vi.fn(async (_ids, _limit, sort) => (sort === "cited_by_count:desc" ? [{ ...w(30, "article", "de"), referenced: ["W1"] }, { ...w(31, "other"), referenced: ["W1"] }] : [])),
    });
    const { candidates } = await expandSource({ deps: d, source: "citing", seeds: [seed(1)], vaultPapers: [] });
    expect(candidates.map((c) => c.paper.ids.openalex)).toEqual(["W30"]);
  });
});

// One score for every card (measured on two vaults: full coverage, nothing off-topic at the top):
// how related a card is to the seeds, from OpenAlex alone — topic overlap, and shared references
// (the square root of the share; fewer than 10 references count as 10). The average of what it has.
describe("relatedness", () => {
  it("spreads instead of piling up at 1: sharing most of many references scores high, a few low", async () => {
    const seedRefs = Array.from({ length: 40 }, (_, i) => `W${200 + i}`);
    const d = deps({
      worksByDois: vi.fn(async () => [{ ...work(1), referenced: [...seedRefs, "W90", "W91"], topics: [] }]),
      worksByIds: vi.fn(async () => [
        { ...work(90), referenced: seedRefs.slice(0, 16).concat(["W1", "W2", "W3", "W4"]), topics: [] }, // 16 of 20
        { ...work(91), referenced: seedRefs.slice(0, 2).concat(Array.from({ length: 18 }, (_, i) => `W${900 + i}`)), topics: [] }, // 2 of 20
      ]),
    });
    const { candidates } = await expandSource({ deps: d, source: "references", seeds: [seed(1)], vaultPapers: [] });
    const by = (id) => candidates.find((c) => c.paper.ids.openalex === id).relatedness;
    expect(by("W90")).toBeCloseTo(Math.sqrt(0.8), 2);
    expect(by("W91")).toBeCloseTo(Math.sqrt(0.1), 2);
    expect(by("W90")).toBeLessThan(1);
  });

  const withProfile = (n, refs, topics) => ({ ...work(n), referenced: refs.map((r) => `W${r}`), topics });
  it("averages topic overlap and shared references; one part when that's all a card has; null with neither", async () => {
    const seedWork = withProfile(1, [100, 101, 102, 103], [{ id: "T1", score: 1 }, { id: "T2", score: 0.5 }]);
    const d = deps({
      worksByDois: vi.fn(async () => [{ ...seedWork, referenced: ["W100", "W101", "W102", "W103", "W50", "W51", "W52"] }]),
      worksByIds: vi.fn(async () => [
        withProfile(50, [100, 101, 900, 901], [{ id: "T1", score: 1 }]),
        withProfile(51, [], [{ id: "T9", score: 1 }]),
        withProfile(52, [], []),
      ]),
    });
    const { candidates } = await expandSource({ deps: d, source: "references", seeds: [seed(1)], vaultPapers: [] });
    const by = (id) => candidates.find((c) => c.paper.ids.openalex === id);
    // W50: 2 of its references are the seeds' (4 references count as 10: sqrt(0.2)), topic cosine 1/sqrt(1.25)
    expect(by("W50").relatedness).toBeCloseTo((Math.sqrt(0.2) + 1 / Math.sqrt(1.25)) / 2, 2);
    expect(by("W51").relatedness).toBe(0); // a topic the seeds don't have, no references
    expect(by("W52").relatedness).toBeNull();
    expect(candidates[0].paper.ids.openalex).toBe("W50");
  });

  it("topics with no weight still count (OpenAlex gives secondary topics 0)", async () => {
    const d = deps({
      worksByDois: vi.fn(async () => [{ ...withProfile(1, [], [{ id: "T1", score: 0 }, { id: "T2", score: 0 }]), referenced: ["W60"] }]),
      worksByIds: vi.fn(async () => [withProfile(60, [], [{ id: "T1", score: 0 }])]),
    });
    const { candidates } = await expandSource({ deps: d, source: "references", seeds: [seed(1)], vaultPapers: [] });
    expect(candidates[0].relatedness).toBeGreaterThan(0);
  });

  it("a topic search has no seeds: no score", async () => {
    const d = deps({ search: vi.fn(async () => [paper(70)]) });
    const { candidates } = await expandSource({ deps: d, source: "similar", topic: "x", vaultPapers: [] });
    expect(candidates[0].relatedness).toBeNull();
  });
});

// A card whose title holds most of a vault paper's title words is probably that paper (a garbled
// record, another version): marked, still addable — a real follow-up can look alike.
describe("near copies", () => {
  const mine = { id: "v1", doi: "10.1/mine", title: "Efficient Memory Management for Large Language Model Serving with PagedAttention" };
  const run = async (title) => {
    const d = deps({ worksByDois: vi.fn(async () => [work(1, [80])]), worksByIds: vi.fn(async () => [work(80, [], { title, external_ids: { DOI: "10.1/other" } })]) });
    return (await expandSource({ deps: d, source: "references", seeds: [seed(1)], vaultPapers: [mine] })).candidates[0];
  };
  it("a garbled copy of a vault paper is near_copy_of it", async () => {
    const c = await run("Open-AI model Efficient Memory Reduce Management for the Large Language Models (LLMs) Serving with Paged Attention of sharing the KV Cashes");
    expect(c).toMatchObject({ near_copy_of: "v1", in_vault: null });
  });
  it("a paper sharing a few words is not", async () => {
    expect((await run("Memory-Efficient Attention for Language Models")).near_copy_of).toBeNull();
  });
  it("short titles don't make near copies (live: \"Attention Is All You Need\", \"…Few-Shot Learners\")", async () => {
    const d = deps({ worksByDois: vi.fn(async () => [work(1, [81, 82])]), worksByIds: vi.fn(async () => [
      work(81, [], { title: "Is Space-Time Attention All You Need for Video Understanding?", external_ids: { DOI: "10.1/a" } }),
      work(82, [], { title: "Finetuned Language Models Are Zero-Shot Learners", external_ids: { DOI: "10.1/b" } }),
    ]) });
    const vaultPapers = [{ id: "v2", doi: "10.1/v2", title: "Attention Is All You Need" }, { id: "v3", doi: "10.1/v3", title: "Language Models are Few-Shot Learners" }];
    const { candidates } = await expandSource({ deps: d, source: "references", seeds: [seed(1)], vaultPapers });
    expect(candidates.every((c) => c.near_copy_of === null)).toBe(true);
  });

  it("a paper named after a vault paper isn't a copy of it (live: TLoRA and LoRA follow-ups)", async () => {
    const d = deps({ worksByDois: vi.fn(async () => [work(1, [83, 84])]), worksByIds: vi.fn(async () => [
      work(83, [], { title: "TLoRA: Task-aware Low Rank Adaptation of Large Language Models", external_ids: { DOI: "10.1/c" } }),
      work(84, [], { title: "Low-Rank Adaptation for Parameter-Efficient Fine-Tuning of Large Language Models", external_ids: { DOI: "10.1/d" } }),
    ]) });
    const vaultPapers = [{ id: "v4", doi: "10.1/v4", title: "LoRA: Low-Rank Adaptation of Large Language Models" }];
    const { candidates } = await expandSource({ deps: d, source: "references", seeds: [seed(1)], vaultPapers });
    expect(candidates.every((c) => c.near_copy_of === null)).toBe(true);
  });

  it("the same title is in_vault, not a near copy", async () => {
    const c = await run("Efficient Memory Management for Large Language Model Serving with PagedAttention.");
    expect(c).toMatchObject({ in_vault: "v1", near_copy_of: null });
  });
});
});
