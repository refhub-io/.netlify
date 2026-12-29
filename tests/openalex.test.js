import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconstructAbstractFromInvertedIndex, normalizePaperFromWork, fetchOpenAlexDoiMetadata, fetchOpenAlexReferences, fetchOpenAlexCitations, fetchOpenAlexSearch, fetchOpenAlexRecommendationsForSet, fetchOpenAlexPaperIdByTitle, takeOpenAlexBudget, fetchOpenAlexWorksByDois, fetchOpenAlexWorksByIds, fetchOpenAlexCitingWorks } from "../src/openalex.js";

describe("reconstructAbstractFromInvertedIndex", () => {
  it("reorders words back into original sentence order", () => {
    const invertedIndex = {
      Quantum: [0],
      sensing: [1],
      is: [2],
      useful: [3],
    };

    expect(reconstructAbstractFromInvertedIndex(invertedIndex)).toBe("Quantum sensing is useful");
  });

  it("handles repeated words at multiple positions", () => {
    const invertedIndex = {
      the: [0, 3],
      cat: [1],
      and: [2],
      dog: [4],
    };

    expect(reconstructAbstractFromInvertedIndex(invertedIndex)).toBe("the cat and the dog");
  });
});

describe("normalizePaperFromWork", () => {
  it("normalizes a full OpenAlex work into the shared paper shape", () => {
    const work = {
      id: "https://openalex.org/W2159974629",
      doi: "https://doi.org/10.1038/nature12373",
      title: "Nanometre-scale thermometry in a living cell",
      publication_year: 2013,
      primary_location: { source: { display_name: "Nature" } },
      cited_by_count: 1962,
      open_access: { oa_url: "https://arxiv.org/pdf/1304.1068" },
      best_oa_location: { pdf_url: "https://arxiv.org/pdf/1304.1068" },
      abstract_inverted_index: { Quantum: [0], sensing: [1] },
      authorships: [
        { author: { id: "https://openalex.org/A5033043101", display_name: "Georg Kucsko" } },
      ],
    };

    expect(normalizePaperFromWork(work)).toEqual({
      paper_id: "W2159974629",
      external_ids: { DOI: "10.1038/nature12373" },
      title: "Nanometre-scale thermometry in a living cell",
      abstract: "Quantum sensing",
      year: 2013,
      venue: "Nature",
      url: "https://doi.org/10.1038/nature12373",
      citation_count: 1962,
      open_access_pdf_url: "https://arxiv.org/pdf/1304.1068",
      authors: [{ author_id: "A5033043101", name: "Georg Kucsko" }],
    });
  });

  it("handles a minimal work with missing optional fields", () => {
    const work = { id: "https://openalex.org/W1", title: "Untitled Work" };

    expect(normalizePaperFromWork(work)).toEqual({
      paper_id: "W1",
      external_ids: { DOI: undefined },
      title: "Untitled Work",
      abstract: null,
      year: null,
      venue: null,
      // Falls back to the OpenAlex work page when there's no DOI to link to.
      url: "https://openalex.org/W1",
      citation_count: null,
      open_access_pdf_url: null,
      authors: [],
    });
  });
});

describe("fetchOpenAlexDoiMetadata", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("fetches and normalizes DOI metadata to the BibTeX-like shape", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "https://openalex.org/W2159974629",
          doi: "https://doi.org/10.1038/nature12373",
          title: "Nanometre-scale thermometry in a living cell",
          publication_year: 2013,
          type: "article",
          primary_location: { source: { display_name: "Nature" } },
          abstract_inverted_index: { Quantum: [0], sensing: [1] },
          authorships: [{ author: { display_name: "Georg Kucsko" } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const metadata = await fetchOpenAlexDoiMetadata({
      apiKey: "test-key",
      doi: "10.1038/nature12373",
      signal: undefined,
    });

    expect(metadata).toEqual({
      title: "Nanometre-scale thermometry in a living cell",
      authors: ["Georg Kucsko"],
      year: 2013,
      journal: "Nature",
      doi: "10.1038/nature12373",
      url: "https://doi.org/10.1038/nature12373",
      abstract: "Quantum sensing",
      type: "article",
    });

    const [calledUrl] = vi.mocked(fetch).mock.calls[0];
    expect(String(calledUrl)).toBe(
      "https://api.openalex.org/works/doi:10.1038%2Fnature12373?api_key=test-key",
    );
  });

  it("classifies dissertation/book-chapter/conference-paper types correctly", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ title: "A Thesis", type: "dissertation" }), { status: 200 }),
    );

    const metadata = await fetchOpenAlexDoiMetadata({ apiKey: null, doi: "10.1/x", signal: undefined });
    expect(metadata.type).toBe("thesis");
  });

  it("throws openalex_not_found on 404", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response("{}", { status: 404 }));

    await expect(
      fetchOpenAlexDoiMetadata({ apiKey: "test-key", doi: "10.1/missing", signal: undefined }),
    ).rejects.toMatchObject({ code: "openalex_not_found", status: 404 });
  });

  it("omits api_key param when no key is configured", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ title: "X" }), { status: 200 }));

    await fetchOpenAlexDoiMetadata({ apiKey: null, doi: "10.1/x", signal: undefined });

    const [calledUrl] = vi.mocked(fetch).mock.calls[0];
    expect(String(calledUrl)).not.toContain("api_key");
  });

  it("throws a fallback-eligible openalex_error when the response body isn't valid JSON", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response("not json", { status: 200 }));

    await expect(
      fetchOpenAlexDoiMetadata({ apiKey: "test-key", doi: "10.1/broken", signal: undefined }),
    ).rejects.toMatchObject({ code: "openalex_error", status: 502 });
  });
});

describe("fetchOpenAlexReferences", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("fetches the work, then hydrates referenced_works into full papers", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "https://openalex.org/W2159974629",
            referenced_works: [
              "https://openalex.org/W111",
              "https://openalex.org/W222",
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [
              { id: "https://openalex.org/W111", title: "Ref One" },
              { id: "https://openalex.org/W222", title: "Ref Two" },
            ],
          }),
          { status: 200 },
        ),
      );

    const papers = await fetchOpenAlexReferences({
      apiKey: "test-key",
      doi: "10.1038/nature12373",
      limit: 10,
      signal: undefined,
    });

    expect(papers).toEqual([
      expect.objectContaining({ paper_id: "W111", title: "Ref One" }),
      expect.objectContaining({ paper_id: "W222", title: "Ref Two" }),
    ]);

    expect(fetch).toHaveBeenCalledTimes(2);
    const [, secondUrl] = vi.mocked(fetch).mock.calls.map((call) => String(call[0]));
    expect(secondUrl).toContain("filter=openalex_id%3AW111%7CW222");
  });

  it("returns an empty array without a hydration call when there are no references", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "https://openalex.org/W1", referenced_works: [] }), { status: 200 }),
    );

    const papers = await fetchOpenAlexReferences({
      apiKey: "test-key",
      doi: "10.1/x",
      limit: 10,
      signal: undefined,
    });

    expect(papers).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("respects the limit by truncating referenced_works before hydrating", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "https://openalex.org/W1",
            referenced_works: ["https://openalex.org/W1", "https://openalex.org/W2", "https://openalex.org/W3"],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: [{ id: "https://openalex.org/W1", title: "One" }] }), { status: 200 }),
      );

    await fetchOpenAlexReferences({ apiKey: "test-key", doi: "10.1/x", limit: 1, signal: undefined });

    const [, secondUrl] = vi.mocked(fetch).mock.calls.map((call) => String(call[0]));
    expect(secondUrl).toContain("filter=openalex_id%3AW1");
    expect(secondUrl).not.toContain("W2");
  });

  it("throws openalex_not_found when the seed work doesn't exist", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response("{}", { status: 404 }));

    await expect(
      fetchOpenAlexReferences({ apiKey: "test-key", doi: "10.1/missing", limit: 10, signal: undefined }),
    ).rejects.toMatchObject({ code: "openalex_not_found" });
  });

  it("throws openalex_error when the hydration call fails", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "https://openalex.org/W2159974629",
            referenced_works: ["https://openalex.org/W111"],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 500 }));

    await expect(
      fetchOpenAlexReferences({ apiKey: "test-key", doi: "10.1038/nature12373", limit: 10, signal: undefined }),
    ).rejects.toMatchObject({ code: "openalex_error", message: "OpenAlex reference lookup failed" });
  });
});

describe("fetchOpenAlexCitations", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("fetches the work for its id, then filters by cites:{id}", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "https://openalex.org/W2159974629" }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ results: [{ id: "https://openalex.org/W999", title: "Citing Paper" }] }),
          { status: 200 },
        ),
      );

    const papers = await fetchOpenAlexCitations({
      apiKey: "test-key",
      doi: "10.1038/nature12373",
      limit: 5,
      signal: undefined,
    });

    expect(papers).toEqual([expect.objectContaining({ paper_id: "W999", title: "Citing Paper" })]);

    const [, secondUrl] = vi.mocked(fetch).mock.calls.map((call) => String(call[0]));
    expect(secondUrl).toContain("filter=cites%3AW2159974629");
    expect(secondUrl).toContain("per-page=5");
  });

  it("throws openalex_not_found when the seed work doesn't exist", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response("{}", { status: 404 }));

    await expect(
      fetchOpenAlexCitations({ apiKey: "test-key", doi: "10.1/missing", limit: 10, signal: undefined }),
    ).rejects.toMatchObject({ code: "openalex_not_found" });
  });

  it("throws openalex_error when the filter call itself fails", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "https://openalex.org/W1" }), { status: 200 }))
      .mockResolvedValueOnce(new Response("{}", { status: 500 }));

    await expect(
      fetchOpenAlexCitations({ apiKey: "test-key", doi: "10.1/x", limit: 10, signal: undefined }),
    ).rejects.toMatchObject({ code: "openalex_error", message: "OpenAlex citation lookup failed" });
  });
});

describe("fetchOpenAlexSearch", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("searches and normalizes results", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(
        JSON.stringify({ results: [{ id: "https://openalex.org/W1", title: "Visual Analytics Survey" }] }),
        { status: 200 },
      ),
    );

    const papers = await fetchOpenAlexSearch({
      apiKey: "test-key",
      query: "visual analytics",
      limit: 20,
      signal: undefined,
    });

    expect(papers).toEqual([expect.objectContaining({ paper_id: "W1", title: "Visual Analytics Survey" })]);

    const [calledUrl] = vi.mocked(fetch).mock.calls.map((call) => String(call[0]));
    expect(calledUrl).toContain("search=visual+analytics");
    expect(calledUrl).toContain("per-page=20");
  });

  it("throws openalex_error on a failed search", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response("{}", { status: 500 }));

    await expect(
      fetchOpenAlexSearch({ apiKey: "test-key", query: "x", limit: 20, signal: undefined }),
    ).rejects.toMatchObject({ code: "openalex_error", message: "OpenAlex search failed" });
  });
});

describe("fetchOpenAlexRecommendationsForSet", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("unions related_works across every seed, then hydrates the deduplicated set", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: "https://openalex.org/W1", related_works: ["https://openalex.org/W10", "https://openalex.org/W11"] }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: "https://openalex.org/W2", related_works: ["https://openalex.org/W11", "https://openalex.org/W12"] }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [
              { id: "https://openalex.org/W10", title: "Related Ten" },
              { id: "https://openalex.org/W11", title: "Related Eleven" },
              { id: "https://openalex.org/W12", title: "Related Twelve" },
            ],
          }),
          { status: 200 },
        ),
      );

    const papers = await fetchOpenAlexRecommendationsForSet({
      apiKey: "test-key",
      dois: ["10.1/a", "10.1/b"],
      limit: 10,
      signal: undefined,
    });

    expect(papers).toEqual([
      expect.objectContaining({ paper_id: "W10", title: "Related Ten" }),
      expect.objectContaining({ paper_id: "W11", title: "Related Eleven" }),
      expect.objectContaining({ paper_id: "W12", title: "Related Twelve" }),
    ]);

    expect(fetch).toHaveBeenCalledTimes(3);
    const [, , thirdUrl] = vi.mocked(fetch).mock.calls.map((call) => String(call[0]));
    // W11 appears in both seeds' related_works but the hydration filter only
    // requests it once -- confirms the union is deduplicated before hydrating.
    expect((thirdUrl.match(/W11/g) || []).length).toBe(1);
  });

  it("respects the limit by truncating the hydrated result", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: "https://openalex.org/W1", related_works: ["https://openalex.org/W10", "https://openalex.org/W11"] }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [
              { id: "https://openalex.org/W10", title: "Related Ten" },
              { id: "https://openalex.org/W11", title: "Related Eleven" },
            ],
          }),
          { status: 200 },
        ),
      );

    const papers = await fetchOpenAlexRecommendationsForSet({
      apiKey: "test-key",
      dois: ["10.1/a"],
      limit: 1,
      signal: undefined,
    });

    expect(papers).toHaveLength(1);
  });

  it("returns an empty array (not an error) when every seed resolves but none has related works", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "https://openalex.org/W1", related_works: [] }), { status: 200 }),
    );

    const papers = await fetchOpenAlexRecommendationsForSet({
      apiKey: "test-key",
      dois: ["10.1/a"],
      limit: 10,
      signal: undefined,
    });

    expect(papers).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("still returns whatever related works it found when only some seeds fail", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: "https://openalex.org/W2", related_works: ["https://openalex.org/W20"] }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: [{ id: "https://openalex.org/W20", title: "Related Twenty" }] }), {
          status: 200,
        }),
      );

    const papers = await fetchOpenAlexRecommendationsForSet({
      apiKey: "test-key",
      dois: ["10.1/broken", "10.1/ok"],
      limit: 10,
      signal: undefined,
    });

    expect(papers).toEqual([expect.objectContaining({ paper_id: "W20", title: "Related Twenty" })]);
  });

  it("throws openalex_error when every seed lookup fails, so the caller can fall back to Semantic Scholar", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}", { status: 500 }));

    await expect(
      fetchOpenAlexRecommendationsForSet({ apiKey: "test-key", dois: ["10.1/a", "10.1/b"], limit: 10, signal: undefined }),
    ).rejects.toMatchObject({ code: "openalex_error" });
  });
});

describe("fetchOpenAlexPaperIdByTitle", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("returns a DOI:-prefixed id when the top search result has a DOI", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [{ id: "https://openalex.org/W1", doi: "https://doi.org/10.1038/nature12373", title: "Match" }],
        }),
        { status: 200 },
      ),
    );

    const paperId = await fetchOpenAlexPaperIdByTitle({ apiKey: "test-key", title: "some title", signal: undefined });

    expect(paperId).toBe("DOI:10.1038/nature12373");
  });

  it("throws openalex_not_found when the top result has no DOI", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ results: [{ id: "https://openalex.org/W1", title: "No DOI" }] }), { status: 200 }),
    );

    await expect(
      fetchOpenAlexPaperIdByTitle({ apiKey: "test-key", title: "some title", signal: undefined }),
    ).rejects.toMatchObject({ code: "openalex_not_found" });
  });

  it("throws openalex_not_found when there are no search results at all", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ results: [] }), { status: 200 }));

    await expect(
      fetchOpenAlexPaperIdByTitle({ apiKey: "test-key", title: "no matches", signal: undefined }),
    ).rejects.toMatchObject({ code: "openalex_not_found" });
  });
});

describe("takeOpenAlexBudget", () => {
  const config = { openalexDailyBudgetUsd: 1.0 };

  it("calls the global budget RPC with the configured daily budget", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ allowed: true, spent_usd: 0.0001 }], error: null });
    const supabase = { rpc };

    const result = await takeOpenAlexBudget(supabase, config, 0.0001);

    expect(result).toEqual({ allowed: true, spentUsd: 0.0001 });
    expect(rpc).toHaveBeenCalledWith("take_openalex_budget", {
      p_bucket_key: "global",
      p_cost_usd: 0.0001,
      p_daily_budget_usd: 1.0,
    });
  });

  it("reports not-allowed when the RPC says the budget would be exceeded", async () => {
    const supabase = {
      rpc: vi.fn().mockResolvedValue({ data: [{ allowed: false, spent_usd: 1.0 }], error: null }),
    };

    const result = await takeOpenAlexBudget(supabase, config, 0.001);
    expect(result).toEqual({ allowed: false, spentUsd: 1.0 });
  });

  it("throws if the RPC call itself fails", async () => {
    const supabase = {
      rpc: vi.fn().mockResolvedValue({ data: null, error: new Error("connection refused") }),
    };

    await expect(takeOpenAlexBudget(supabase, config, 0.0001)).rejects.toThrow("connection refused");
  });
});

describe("batched works (cascading expansion)", () => {
  const work = (n, refs = [], related = []) => ({ id: `https://openalex.org/W${n}`, doi: `https://doi.org/10.1/${n}`, title: `Work ${n}`, publication_year: 2020, cited_by_count: n, referenced_works: refs.map((r) => `https://openalex.org/W${r}`), related_works: related.map((r) => `https://openalex.org/W${r}`), authorships: [] });
  const page = (results) => new Response(JSON.stringify({ results, meta: { count: results.length } }), { status: 200 });
  const lastUrl = () => new URL(vi.mocked(fetch).mock.calls.at(-1)[0]);
  beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
  afterEach(() => vi.unstubAllGlobals());

  it("by DOI: one OR filter, with each work's references and its paper", async () => {
    vi.mocked(fetch).mockResolvedValue(page([work(1, [7, 8])]));
    const [w] = await fetchOpenAlexWorksByDois({ apiKey: "k", dois: ["10.1/1", "10.1/2"] });
    const url = lastUrl();
    expect(url.searchParams.get("filter")).toBe("doi:10.1/1|10.1/2");
    expect(url.searchParams.get("select")).toMatch(/referenced_works/);
    expect(url.searchParams.get("per-page")).toBe("50");
    expect(url.searchParams.get("api_key")).toBe("k");
    expect(w).toMatchObject({ work_id: "W1", doi: "10.1/1", referenced: ["W7", "W8"], paper: { title: "Work 1", citation_count: 1 } });
  });

  it("by id: openalex_id OR filter", async () => {
    vi.mocked(fetch).mockResolvedValue(page([work(7)]));
    await fetchOpenAlexWorksByIds({ apiKey: null, ids: ["W7", "W8"] });
    expect(lastUrl().searchParams.get("filter")).toBe("openalex_id:W7|W8");
  });

  it("citing: cites OR filter, most cited first, paged to the limit", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(page(Array.from({ length: 200 }, (_, i) => work(100 + i, [1])))).mockResolvedValueOnce(page([work(400, [2])]));
    const citing = await fetchOpenAlexCitingWorks({ apiKey: "k", ids: ["W1", "W2"], limit: 300 });
    const first = new URL(vi.mocked(fetch).mock.calls[0][0]);
    expect(first.searchParams.get("filter")).toBe("cites:W1|W2");
    expect(first.searchParams.get("sort")).toBe("cited_by_count:desc");
    expect(first.searchParams.get("per-page")).toBe("200");
    expect(new URL(vi.mocked(fetch).mock.calls[1][0]).searchParams.get("page")).toBe("2");
    expect(citing).toHaveLength(201);
    expect(citing[0].referenced).toEqual(["W1"]);
  });

  // "similar" in cascading expansion is OpenAlex's related works (not Semantic Scholar's recommendations).
  it("by DOI: each work's related works too", async () => {
    vi.mocked(fetch).mockResolvedValue(page([work(1, [7], [5, 6])]));
    const [w] = await fetchOpenAlexWorksByDois({ apiKey: "k", dois: ["10.1/1"] });
    expect(lastUrl().searchParams.get("select")).toMatch(/related_works/);
    expect(w.related).toEqual(["W5", "W6"]);
  });

  it("batch works carry their type, language and paratext flag (to keep papers only)", async () => {
    vi.mocked(fetch).mockResolvedValue(page([{ ...work(1), type: "letter", language: "en", is_paratext: false }]));
    const [w] = await fetchOpenAlexWorksByIds({ apiKey: null, ids: ["W1"] });
    expect(lastUrl().searchParams.get("select")).toMatch(/type/);
    expect(lastUrl().searchParams.get("select")).toMatch(/language/);
    expect(lastUrl().searchParams.get("select")).toMatch(/is_paratext/);
    expect(w).toMatchObject({ type: "letter", language: "en", paratext: false });
  });

  it("batch works carry their topics (for the relatedness score), ids without the prefix", async () => {
    vi.mocked(fetch).mockResolvedValue(page([{ ...work(1), topics: [{ id: "https://openalex.org/T10118", score: 0.98, display_name: "x" }, { id: "https://openalex.org/T2", score: 0 }] }]));
    const [w] = await fetchOpenAlexWorksByIds({ apiKey: null, ids: ["W1"] });
    expect(lastUrl().searchParams.get("select")).toMatch(/topics/);
    expect(w.topics).toEqual([{ id: "T10118", score: 0.98 }, { id: "T2", score: 0 }]);
  });

  it("citing takes a sort: the newest as well as the most cited", async () => {
    vi.mocked(fetch).mockResolvedValue(page([work(400, [2])]));
    await fetchOpenAlexCitingWorks({ apiKey: "k", ids: ["W2"], limit: 50, sort: "publication_date:desc" });
    expect(lastUrl().searchParams.get("sort")).toBe("publication_date:desc");
    expect(lastUrl().searchParams.get("per-page")).toBe("50");
  });

  it("refuses more than 50 values, and a 429 is openalex_rate_limited", async () => {
    await expect(fetchOpenAlexWorksByIds({ apiKey: null, ids: Array.from({ length: 51 }, (_, i) => `W${i}`) })).rejects.toThrow(/at most 50/);
    vi.mocked(fetch).mockResolvedValue(new Response("{}", { status: 429 }));
    await expect(fetchOpenAlexWorksByDois({ apiKey: null, dois: ["10.1/1"] })).rejects.toMatchObject({ code: "openalex_rate_limited", status: 429 });
  });
});
