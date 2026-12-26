// Search's author filter matches part of a name, in any case and either order (refhub-io/.netlify#101
// follow-up: author=Smith used to need the exact entry "Smith, J."). Author and tag filters read their
// ids in batches, so a filter matching hundreds of papers never builds a URL too long for PostgREST.
import { describe, expect, it } from "vitest";
import { authorMatches, handleSearchItems } from "../src/routes/search.js";
import { makeApiKeyPrincipal, makeContext, makeEvent, makeMockVault, makeRecordingSupabase, parseBody } from "./helpers.js";

describe("authorMatches", () => {
  it("finds a name by part of it, in any case, accents ignored, words in any order", () => {
    const authors = ["Smith, John", "Gärtner, Anna-Lena", "van der Berg, P."];
    for (const query of ["Smith", "smith", "John Smith", "smith john", "gartner", "Anna-Lena Gärtner", "van der berg"]) {
      expect(authorMatches(authors, query), query).toBe(true);
    }
  });
  it("needs every word in the same author", () => {
    expect(authorMatches(["Smith, John", "Doe, Jane"], "John Doe")).toBe(false);
    expect(authorMatches(["Smith, John"], "Smyth")).toBe(false);
    expect(authorMatches(null, "Smith")).toBe(false);
    expect(authorMatches([], "Smith")).toBe(false);
  });
});

const uuid = (n) => `${String(n).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const vault = makeMockVault();
const access = { vaults: [{ data: vault, error: null }], vault_shares: [{ data: null, error: null }] };
const search = (supabase, query) => handleSearchItems(supabase, makeApiKeyPrincipal(), makeContext(), vault.id, makeEvent({ query }));

describe("the author filter", () => {
  it("returns the papers with a matching author, a page at a time", async () => {
    const papers = [
      { id: uuid(1), authors: ["Smith, John"], created_at: "2026-01-03" },
      { id: uuid(2), authors: ["Doe, Jane"], created_at: "2026-01-02" },
      { id: uuid(3), authors: ["Jane Smithers", "Roe, R."], created_at: "2026-01-01" },
    ];
    const { supabase } = makeRecordingSupabase({
      ...access,
      readable_vault_publications: [{ data: papers, error: null }, { data: [papers[0], papers[2]], error: null }],
    });
    const res = await search(supabase, { author: "smith" });
    expect(res.statusCode).toBe(200);
    expect(parseBody(res).data.map((p) => p.id)).toEqual([uuid(1), uuid(3)]);
    expect(parseBody(res).meta).toMatchObject({ total: 2, page: 1 });
  });
});

describe("id filters read in batches", () => {
  it("a tag on 400 papers never puts 400 ids in one request", async () => {
    const tagged = Array.from({ length: 400 }, (_, i) => ({ vault_publication_id: uuid(i + 1) }));
    const rows = tagged.map((t, i) => ({ id: t.vault_publication_id, created_at: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}Z` }));
    const { supabase, calls } = makeRecordingSupabase({
      ...access,
      publication_tags: [{ data: tagged, error: null }],
      readable_vault_publications: [0, 1, 2].map((b) => ({ data: rows.slice(b * 150, b * 150 + 150), error: null })),
    });
    const res = await search(supabase, { tag: uuid(9999), per_page: "10", page: "2" });
    expect(res.statusCode).toBe(200);
    const inCalls = calls.filter((c) => c.table === "readable_vault_publications" && c.method === "in");
    expect(inCalls.length).toBeGreaterThan(1);
    for (const c of inCalls) expect(c.args[1].length).toBeLessThanOrEqual(150);
    expect(parseBody(res).meta).toMatchObject({ total: 400, page: 2, per_page: 10 });
    expect(parseBody(res).data).toHaveLength(10);
  });
});
