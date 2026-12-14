import { describe, it, expect } from "vitest";
import { attachDrivePdfUrls, fetchPage, normalizeDoi, parsePagination, pickPublicationFields, stripDoiPrefix, touchVaultUpdatedAt, validateVaultTagIds } from "../../src/routes/utils.js";
import { makeMockSupabase, makeMockSupabaseMulti } from "../helpers.js";

describe("pickPublicationFields", () => {
  it("picks only known fields", () => {
    const result = pickPublicationFields({ title: "T", unknown: "X", doi: "10.x" });
    expect(result.title).toBe("T");
    expect(result.doi).toBe("10.x");
    expect(result.unknown).toBeUndefined();
  });

  it("defaults arrays and publication_type", () => {
    const result = pickPublicationFields({ title: "T" });
    expect(result.authors).toEqual([]);
    expect(result.editor).toEqual([]);
    expect(result.keywords).toEqual([]);
    expect(result.publication_type).toBe("article");
  });

  it("does not override provided arrays", () => {
    const result = pickPublicationFields({ title: "T", authors: ["Alice"], publication_type: "book" });
    expect(result.authors).toEqual(["Alice"]);
    expect(result.publication_type).toBe("book");
  });

  it("passes through reading_state and important when provided", () => {
    const result = pickPublicationFields({ title: "T", reading_state: "read", important: true });
    expect(result.reading_state).toBe("read");
    expect(result.important).toBe(true);
  });

  it("omits reading_state and important when absent, letting the DB column default apply", () => {
    const result = pickPublicationFields({ title: "T" });
    expect(result.reading_state).toBeUndefined();
    expect(result.important).toBeUndefined();
  });
});

describe("validateVaultTagIds", () => {
  it("returns empty array for empty input", async () => {
    const supabase = makeMockSupabase({});
    expect(await validateVaultTagIds(supabase, "v1", [])).toEqual([]);
    expect(await validateVaultTagIds(supabase, "v1", null)).toEqual([]);
  });

  it("returns ids when all found", async () => {
    const supabase = makeMockSupabase({ tags: { data: [{ id: "t1" }, { id: "t2" }], error: null } });
    const result = await validateVaultTagIds(supabase, "v1", ["t1", "t2"]);
    expect(result).toEqual(["t1", "t2"]);
  });

  it("throws with code invalid_tag_ids when some are missing", async () => {
    const supabase = makeMockSupabase({ tags: { data: [{ id: "t1" }], error: null } });
    await expect(validateVaultTagIds(supabase, "v1", ["t1", "t2"])).rejects.toMatchObject({
      code: "invalid_tag_ids",
    });
  });
});

describe("attachDrivePdfUrls", () => {
  it("returns items unchanged (empty array) when given none", async () => {
    const supabase = makeMockSupabase({});
    expect(await attachDrivePdfUrls(supabase, [], "user-1")).toEqual([]);
  });

  it("prefers the vault-specific asset over the canonical-publication fallback", async () => {
    const supabase = makeMockSupabaseMulti({
      publication_pdf_assets: [
        { data: [{ vault_publication_id: "item1", stored_pdf_url: "https://drive.example/vault-copy" }], error: null },
        { data: [{ publication_id: "pub1", stored_pdf_url: "https://drive.example/canonical-copy" }], error: null },
      ],
    });

    const [result] = await attachDrivePdfUrls(supabase, [
      { id: "item1", original_publication_id: "pub1", pdf_url: "https://journal.example/paper.pdf" },
    ], "user-1");

    expect(result.drive_pdf_url).toBe("https://drive.example/vault-copy");
    expect(result.pdf_url).toBe("https://journal.example/paper.pdf");
  });

  it("falls back to the canonical-publication asset when no vault-specific copy exists", async () => {
    const supabase = makeMockSupabaseMulti({
      publication_pdf_assets: [
        { data: [], error: null },
        { data: [{ publication_id: "pub1", stored_pdf_url: "https://drive.example/canonical-copy" }], error: null },
      ],
    });

    const [result] = await attachDrivePdfUrls(supabase, [{ id: "item1", original_publication_id: "pub1" }], "user-1");

    expect(result.drive_pdf_url).toBe("https://drive.example/canonical-copy");
  });

  it("sets drive_pdf_url to null when no asset has been stored", async () => {
    const supabase = makeMockSupabaseMulti({
      publication_pdf_assets: [{ data: [], error: null }],
    });

    const [result] = await attachDrivePdfUrls(supabase, [{ id: "item1", original_publication_id: null }], "user-1");

    expect(result.drive_pdf_url).toBeNull();
  });

  it("scopes both asset lookups to the given userId, not just any uploader", async () => {
    const eqCalls = [];
    function makeTrackingChain(result) {
      return new Proxy({}, {
        get(_, prop) {
          if (prop === "then") return (fn) => Promise.resolve(result).then(fn);
          return (...args) => {
            if (prop === "eq") eqCalls.push(args);
            return makeTrackingChain(result);
          };
        },
      });
    }
    const supabase = { from: () => makeTrackingChain({ data: [], error: null }) };

    await attachDrivePdfUrls(supabase, [{ id: "item1", original_publication_id: "pub1" }], "user-42");

    const userIdFilters = eqCalls.filter(([column]) => column === "user_id");
    // One .eq("user_id", ...) per lookup (vault-scoped + canonical), both scoped to the caller.
    expect(userIdFilters.length).toBe(2);
    expect(userIdFilters.every(([, value]) => value === "user-42")).toBe(true);
  });

  it("does not leak a different user's uploaded asset into drive_pdf_url", async () => {
    // Mock mirrors real Supabase behavior: a userId-scoped query for a different
    // user's asset returns no rows, even though a row exists for that item.
    const supabase = makeMockSupabaseMulti({
      publication_pdf_assets: [
        { data: [], error: null }, // vault-scoped lookup for "other-user": nothing visible
        { data: [], error: null }, // canonical lookup for "other-user": nothing visible
      ],
    });

    const [result] = await attachDrivePdfUrls(supabase, [
      { id: "item1", original_publication_id: "pub1" },
    ], "other-user");

    expect(result.drive_pdf_url).toBeNull();
  });
});

describe("touchVaultUpdatedAt", () => {
  it("does not throw on success", async () => {
    const supabase = makeMockSupabase({ vaults: { data: null, error: null } });
    await expect(touchVaultUpdatedAt(supabase, "v1")).resolves.toBeUndefined();
  });

  it("swallows supabase errors instead of propagating", async () => {
    const supabase = makeMockSupabase({ vaults: { data: null, error: { code: "42501", message: "denied" } } });
    await expect(touchVaultUpdatedAt(supabase, "v1")).resolves.toBeUndefined();
  });
});

describe("parsePagination", () => {
  const opts = { defaultPerPage: 25, maxPerPage: 100 };

  it("reads page and per_page, and the rows they cover", () => {
    expect(parsePagination({ page: "3", per_page: "10" }, opts)).toEqual({ page: 3, perPage: 10, from: 20, to: 29 });
  });

  it("takes limit as an alias, and per_page over it", () => {
    expect(parsePagination({ limit: "7" }, opts)).toEqual({ page: 1, perPage: 7, from: 0, to: 6 });
    expect(parsePagination({ limit: "7", per_page: "9" }, opts).perPage).toBe(9);
  });

  it("uses the endpoint's default for a missing, zero or malformed size", () => {
    for (const params of [{}, { per_page: "0" }, { per_page: "abc" }, null, undefined]) {
      expect(parsePagination(params, { defaultPerPage: 50, maxPerPage: 200 }).perPage).toBe(50);
    }
  });

  it("caps the size at the endpoint's maximum, and keeps both at least 1", () => {
    expect(parsePagination({ per_page: "500" }, opts).perPage).toBe(100);
    expect(parsePagination({ per_page: "-5" }, opts).perPage).toBe(1);
    expect(parsePagination({ page: "0" }, opts).page).toBe(1);
    expect(parsePagination({ page: "-2" }, opts).page).toBe(1);
    expect(parsePagination({ page: "x" }, opts).page).toBe(1);
  });
});

describe("fetchPage", () => {
  // A query stand-in: each range() call answers with the next scripted result, and is recorded.
  function scripted(...results) {
    const ranges = [];
    return { ranges, range: (from, to) => { ranges.push([from, to]); return Promise.resolve(results.shift()); } };
  }

  it("passes a page through as the database returns it", async () => {
    const page = { data: [{ id: "a" }], error: null, count: 3, status: 206 };
    const query = scripted(page);
    expect(await fetchPage(query, 0, 24)).toEqual({ data: [{ id: "a" }], error: null, count: 3 });
    expect(query.ranges).toEqual([[0, 24]]);
  });

  it("answers a page past the end with no rows and the real total, instead of PostgREST's 416", async () => {
    const query = scripted({ data: null, error: { message: '{"' }, count: null, status: 416 }, { data: [{ id: "a" }], error: null, count: 7, status: 206 });
    expect(await fetchPage(query, 2450, 2474)).toEqual({ data: [], error: null, count: 7 });
    expect(query.ranges).toEqual([[2450, 2474], [0, 0]]);
  });

  it("passes other errors through", async () => {
    const error = { message: "boom", code: "XX000" };
    expect(await fetchPage(scripted({ data: null, error, count: null, status: 500 }), 0, 24)).toEqual({ data: null, error, count: null });
  });
});

describe("stripDoiPrefix / normalizeDoi (as refhub.io's dupeDetection)", () => {
  it("strips resolver and doi: prefixes in any case, and keeps the DOI's case", () => {
    for (const input of ["10.1038/Nature14539", " https://doi.org/10.1038/Nature14539 ", "http://dx.doi.org/10.1038/Nature14539", "HTTPS://WWW.DOI.ORG/10.1038/Nature14539", "DOI: 10.1038/Nature14539", "doi:10.1038/Nature14539"]) {
      expect(stripDoiPrefix(input)).toBe("10.1038/Nature14539");
    }
  });

  it("lowercases for comparison, and treats no DOI as empty", () => {
    expect(normalizeDoi("https://doi.org/10.1038/Nature14539")).toBe("10.1038/nature14539");
    expect(normalizeDoi(null)).toBe("");
    expect(normalizeDoi(undefined)).toBe("");
    expect(normalizeDoi("  ")).toBe("");
  });
});
