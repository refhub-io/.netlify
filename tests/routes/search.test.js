import { describe, it, expect } from "vitest";
import { handleSearchItems, handleGetVaultStats, handleGetVaultChanges } from "../../src/routes/search.js";
import {
  makeMockSupabase,
  makeMockSupabaseMulti,
  makeApiKeyPrincipal,
  makeContext,
  makeEvent,
  makeMockVault,
  parseBody,
} from "../helpers.js";
import { expectRouteOutput } from "../helpers/output.js";

const CTX = makeContext();

// ─── handleSearchItems ───────────────────────────────────────────────────────

describe("handleSearchItems", () => {
  it("returns 404 when vault not found", async () => {
    const supabase = makeMockSupabase({ vaults: { data: null, error: null } });
    const principal = makeApiKeyPrincipal();

    const res = await handleSearchItems(supabase, principal, CTX, "missing", makeEvent());

    expect(res.statusCode).toBe(404);
  });

  it("returns 200 with paginated items", async () => {
    const vault = makeMockVault();
    const items = [{ id: "pub1", title: "Test Paper" }];
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      readable_vault_publications: [{ data: items, error: null, count: 1 }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleSearchItems(supabase, principal, CTX, vault.id, makeEvent());

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleSearchItems", res);
    const body = parseBody(res);
    expect(body.data).toHaveLength(1);
    expect(body.meta.total).toBe(1);
    expect(body.meta.page).toBe(1);
  });

  it("returns empty array when tag has no items", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      publication_tags: [{ data: [], error: null }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ query: { tag: "nonexistent-tag" } });

    const res = await handleSearchItems(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleSearchItems", res);
    expect(parseBody(res).data).toEqual([]);
    expect(parseBody(res).meta.total).toBe(0);
  });

  it("accepts CLI-compatible limit, tag_id, and doi filters", async () => {
    const vault = makeMockVault();
    const items = [{ id: "pub1", title: "Filtered Paper", doi: "10.1/x" }];
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      publication_tags: [{ data: [{ vault_publication_id: "pub1" }], error: null }],
      readable_vault_publications: [{ data: items, error: null, count: 1 }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ query: { limit: "7", tag_id: "tag-1", doi: "10.1/x" } });

    const res = await handleSearchItems(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleSearchItems", res);
    expect(parseBody(res).meta.per_page).toBe(7);
  });
});

// ─── handleGetVaultStats ─────────────────────────────────────────────────────

describe("handleGetVaultStats", () => {
  it("counts relations where a vault item is only the related side, each once", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      readable_vault_publications: [
        { data: null, error: null, count: 1 }, // items count
        { data: [{ id: "p1" }], error: null }, // pub IDs list
      ],
      tags: [{ data: null, error: null, count: 0 }],
      // fetchRelationsTouching asks each side in turn: p1 as publication_id, then as related_publication_id.
      publication_relations: [
        { data: [{ id: "r1" }], error: null },
        { data: [{ id: "r1" }, { id: "r2" }], error: null },
      ],
    });

    const res = await handleGetVaultStats(supabase, makeApiKeyPrincipal(), CTX, vault.id);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleGetVaultStats", res);
    expect(parseBody(res).data.relation_count).toBe(2);
  });

  it("returns 200 with counts", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      // Three parallel queries: items count, tags count, pubIds list
      readable_vault_publications: [
        { data: null, error: null, count: 5 },
        { data: [{ id: "p1" }], error: null },
      ],
      tags: [{ data: null, error: null, count: 3 }],
      publication_relations: [{ data: null, error: null, count: 2 }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleGetVaultStats(supabase, principal, CTX, vault.id);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleGetVaultStats", res);
    const body = parseBody(res);
    expect(body.data.vault_id).toBe(vault.id);
  });
});

// ─── handleGetVaultChanges ───────────────────────────────────────────────────

describe("handleGetVaultChanges", () => {
  it("returns 400 when since param missing", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabase({
      vaults: { data: vault, error: null },
      vault_shares: { data: null, error: null },
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleGetVaultChanges(supabase, principal, CTX, vault.id, makeEvent());

    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_query");
  });

  it("returns 400 when since is not a valid date", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabase({
      vaults: { data: vault, error: null },
      vault_shares: { data: null, error: null },
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ query: { since: "not-a-date" } });

    const res = await handleGetVaultChanges(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(400);
  });

  it("returns 200 with changed items", async () => {
    const vault = makeMockVault();
    const items = [{ id: "pub1", title: "Updated Paper" }];
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      readable_vault_publications: [{ data: items, error: null }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ query: { since: "2025-01-01T00:00:00Z" } });

    const res = await handleGetVaultChanges(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleGetVaultChanges", res);
    expect(parseBody(res).data).toHaveLength(1);
    expect(parseBody(res).meta.since).toBeTruthy();
  });
});

// A tag filter reads vault-copy links only: a link to a library paper has no vault_publication_id,
// and a null in `id=in.(…)` isn't a valid uuid (refhub-io/refhub.io#267).
/** A Supabase stand-in that records every query-builder call. */
function recordingSupabase(results) {
  const calls = [];
  const chain = (table) => {
    const result = results[table]?.shift() ?? { data: null, error: null };
    const proxy = new Proxy({}, {
      get(_, prop) {
        if (prop === "then") return (fn) => Promise.resolve(result).then(fn);
        if (prop === "maybeSingle" || prop === "single") return () => Promise.resolve(result);
        return (...args) => { calls.push({ table, method: prop, args }); return proxy; };
      },
    });
    return proxy;
  };
  return { supabase: { from: (table) => chain(table) }, calls };
}

describe("handleSearchItems tag filter", () => {
  it("asks for vault-copy links only, and never filters by a null id", async () => {
    const vault = makeMockVault();
    const { supabase, calls } = recordingSupabase({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      publication_tags: [{ data: [{ vault_publication_id: null }, { vault_publication_id: "pub1" }], error: null }],
      readable_vault_publications: [{ data: [{ id: "pub1", title: "Tagged" }], error: null, count: 1 }],
    });

    const res = await handleSearchItems(supabase, makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ query: { tag: "tag-1" } }));

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleSearchItems", res);
    expect(calls).toContainEqual({ table: "publication_tags", method: "not", args: ["vault_publication_id", "is", null] });
    expect(calls).toContainEqual({ table: "readable_vault_publications", method: "in", args: ["id", ["pub1"]] });
  });
});

// A DOI filter matches whatever case the DOI was saved in, and takes a doi.org URL or a doi: prefix.
describe("handleSearchItems doi filter", () => {
  const search = async (doi) => {
    const vault = makeMockVault();
    const { supabase, calls } = recordingSupabase({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      readable_vault_publications: [{ data: [], error: null, count: 0 }],
    });
    const res = await handleSearchItems(supabase, makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ query: { doi } }));
    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleSearchItems", res);
    return calls.filter((c) => c.table === "readable_vault_publications" && (c.method === "ilike" || c.method === "eq") && c.args[0] === "doi");
  };

  it("is a case-insensitive match on the DOI without its prefix", async () => {
    for (const doi of ["10.1038/NATURE14539", "https://doi.org/10.1038/NATURE14539", "doi: 10.1038/NATURE14539", "HTTPS://DX.DOI.ORG/10.1038/NATURE14539"]) {
      expect(await search(doi)).toEqual([{ table: "readable_vault_publications", method: "ilike", args: ["doi", "10.1038/NATURE14539"] }]);
    }
  });

  it("escapes LIKE's wildcards, so _ and % in a DOI match only themselves", async () => {
    expect(await search("10.1000/a_b%c")).toEqual([{ table: "readable_vault_publications", method: "ilike", args: ["doi", "10.1000/a\\_b\\%c"] }]);
  });

  it("matches a DOI with a * exactly, since PostgREST can't escape it", async () => {
    expect(await search("10.1000/a*b")).toEqual([{ table: "readable_vault_publications", method: "eq", args: ["doi", "10.1000/a*b"] }]);
  });
});

describe("handleSearchItems by words (vault_paper_matches, as the web app's vault view)", () => {
  const vault = makeMockVault();
  const rows = [
    { id: "a", title: "Alpha trust uncertainty", year: 2010, created_at: "2026-01-01T00:00:00Z" },
    { id: "b", title: "Beta trust uncertainty", year: 2020, created_at: "2026-03-01T00:00:00Z" },
    { id: "c", title: "Gamma trust uncertainty", year: 2015, created_at: "2026-02-01T00:00:00Z" },
  ];
  const calls = [];
  const supabaseFor = (extra = {}, matches = ["a", "b", "c"]) => {
    const base = makeMockSupabaseMulti(
      { vaults: [{ data: vault, error: null }], vault_shares: [{ data: null, error: null }], readable_vault_publications: [{ data: rows, error: null }], ...extra },
    );
    return { ...base, rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve(fn === "vault_paper_matches" ? { data: matches, error: null } : { data: null, error: { message: `unexpected rpc ${fn}` } }); } };
  };

  it("finds the papers through the same function as the web app, so both list the same papers", async () => {
    calls.length = 0;
    const res = await handleSearchItems(supabaseFor(), makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ query: { q: "trust and uncertainty" } }));
    expect(calls).toEqual([{ fn: "vault_paper_matches", args: { p_vault_id: vault.id, p_query: "trust and uncertainty", p_filters: [] } }]);
    expect(parseBody(res).meta.total).toBe(3);
  });

  it("lists matches newest first, as the web app does, unless a sort is asked for", async () => {
    const newest = await handleSearchItems(supabaseFor(), makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ query: { q: "trust" } }));
    expect(parseBody(newest).data.map((p) => p.id)).toEqual(["b", "c", "a"]);
    const byYear = await handleSearchItems(supabaseFor(), makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ query: { q: "trust", sort: "year", order: "asc" } }));
    expect(parseBody(byYear).data.map((p) => p.id)).toEqual(["a", "c", "b"]);
  });

  it("pages after sorting", async () => {
    const res = await handleSearchItems(supabaseFor(), makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ query: { q: "trust", per_page: "2", page: "2" } }));
    expect(parseBody(res).data.map((p) => p.id)).toEqual(["a"]);
  });

  it("keeps only the matches that carry the tag", async () => {
    const res = await handleSearchItems(supabaseFor({ publication_tags: [{ data: [{ vault_publication_id: "c" }], error: null }] }), makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ query: { q: "trust", tag: "t1" } }));
    expect(parseBody(res).data.map((p) => p.id)).toEqual(["c"]);
  });

  it("answers an empty list when no paper has every word: there is no \"most words\" fallback", async () => {
    const res = await handleSearchItems(supabaseFor({}, []), makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ query: { q: "trust quantum" } }));
    expect(parseBody(res)).toMatchObject({ data: [], meta: { total: 0 } });
  });
});
