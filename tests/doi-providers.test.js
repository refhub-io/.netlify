import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanAbstract, fetchFromCrossRef, fetchFromDataCite, resolveDoiMetadata } from "../src/routes/import.js";

// The DOI providers that need no key: CrossRef (most journals) and DataCite (arXiv, Zenodo and
// other repositories, whose DOIs CrossRef doesn't know). The network is mocked per URL.
const respond = (routes) => vi.fn(async (url) => {
  const hit = Object.entries(routes).find(([prefix]) => String(url).startsWith(prefix));
  if (!hit) return new Response("not found", { status: 404 });
  return new Response(JSON.stringify(hit[1]), { status: 200, headers: { "content-type": "application/json" } });
});

const DATACITE_ARXIV = {
  data: {
    id: "10.48550/arxiv.2312.00752",
    attributes: {
      doi: "10.48550/arxiv.2312.00752",
      titles: [{ title: "Mamba: Linear-Time Sequence Modeling with Selective State Spaces" }],
      creators: [
        { name: "Gu, Albert", givenName: "Albert", familyName: "Gu", nameType: "Personal" },
        { name: "Dao, Tri", givenName: "Tri", familyName: "Dao", nameType: "Personal" },
      ],
      publisher: "arXiv",
      publicationYear: 2023,
      descriptions: [{ description: "  Foundation models, now powering   most of the exciting\n applications…  ", descriptionType: "Abstract" }],
      url: "https://arxiv.org/abs/2312.00752",
      types: { resourceTypeGeneral: "Preprint" },
    },
  },
};

afterEach(() => vi.unstubAllGlobals());

describe("cleanAbstract", () => {
  it("drops markup and squeezes whitespace", () => {
    expect(cleanAbstract("<jats:title>Abstract</jats:title>\n   <jats:p>Transformer   model\n architectures have</jats:p> ")).toBe("Abstract Transformer model architectures have");
  });

  it("is null for nothing left", () => {
    expect(cleanAbstract("  <jats:p> </jats:p>")).toBeNull();
    expect(cleanAbstract(undefined)).toBeNull();
  });
});

describe("fetchFromCrossRef", () => {
  it("cleans the abstract's markup and whitespace", async () => {
    vi.stubGlobal("fetch", respond({
      "https://api.crossref.org/works/": { message: { title: ["A survey"], author: [], abstract: "<jats:p>\n      Transformer model\n</jats:p>" } },
    }));
    expect((await fetchFromCrossRef("10.1145/3530811"))?.abstract).toBe("Transformer model");
  });
});

describe("fetchFromDataCite", () => {
  it("reads an arXiv record: title, authors, year, venue, abstract", async () => {
    vi.stubGlobal("fetch", respond({ "https://api.datacite.org/dois/": DATACITE_ARXIV }));
    expect(await fetchFromDataCite("10.48550/arXiv.2312.00752")).toEqual({
      title: "Mamba: Linear-Time Sequence Modeling with Selective State Spaces",
      authors: ["Albert Gu", "Tri Dao"],
      year: 2023,
      journal: "arXiv",
      volume: null,
      issue: null,
      pages: null,
      url: "https://arxiv.org/abs/2312.00752",
      abstract: "Foundation models, now powering most of the exciting applications…",
      type: "article",
    });
  });

  it("is null when DataCite doesn't know the DOI", async () => {
    vi.stubGlobal("fetch", respond({}));
    expect(await fetchFromDataCite("10.1/none")).toBeNull();
  });
});

describe("resolveDoiMetadata", () => {
  it("asks DataCite when CrossRef doesn't know the DOI (arXiv)", async () => {
    vi.stubGlobal("fetch", respond({ "https://api.datacite.org/dois/": DATACITE_ARXIV }));
    expect((await resolveDoiMetadata("10.48550/arXiv.2312.00752"))?.title).toBe("Mamba: Linear-Time Sequence Modeling with Selective State Spaces");
  });
});
