import { describe, it, expect } from "vitest";
import { handleSearchItems, handleGetVaultStats, handleGetVaultChanges } from "../../src/routes/search.js";
import {
  makeMockSupabase,
  makeMockSupabaseMulti,
  makeCapturingSupabaseMulti,
  makeApiKeyPrincipal,
  makeContext,
  makeEvent,
  makeMockVault,
  parseBody,
} from "../helpers.js";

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
      vault_publications: [{ data: items, error: null, count: 1 }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleSearchItems(supabase, principal, CTX, vault.id, makeEvent());

    expect(res.statusCode).toBe(200);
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
      vault_publications: [{ data: items, error: null, count: 1 }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ query: { limit: "7", tag_id: "tag-1", doi: "10.1/x" } });

    const res = await handleSearchItems(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(200);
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
      vault_publications: [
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
    expect(parseBody(res).data.relation_count).toBe(2);
  });

  it("returns 200 with counts", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      // Three parallel queries: items count, tags count, pubIds list
      vault_publications: [
        { data: null, error: null, count: 5 },
        { data: [{ id: "p1" }], error: null },
      ],
      tags: [{ data: null, error: null, count: 3 }],
      publication_relations: [{ data: null, error: null, count: 2 }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleGetVaultStats(supabase, principal, CTX, vault.id);

    expect(res.statusCode).toBe(200);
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
      vault_publications: [{ data: items, error: null }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ query: { since: "2025-01-01T00:00:00Z" } });

    const res = await handleGetVaultChanges(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(200);
    expect(parseBody(res).data).toHaveLength(1);
    expect(parseBody(res).meta.since).toBeTruthy();
  });
});

// A tag filter reads vault-copy links only: a link to a library paper has no vault_publication_id,
// and a null in `id=in.(…)` isn't a valid uuid (refhub-io/refhub.io#267).
describe("handleSearchItems tag filter", () => {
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

  it("asks for vault-copy links only, and never filters by a null id", async () => {
    const vault = makeMockVault();
    const { supabase, calls } = recordingSupabase({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      publication_tags: [{ data: [{ vault_publication_id: null }, { vault_publication_id: "pub1" }], error: null }],
      vault_publications: [{ data: [{ id: "pub1", title: "Tagged" }], error: null, count: 1 }],
    });

    const res = await handleSearchItems(supabase, makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ query: { tag: "tag-1" } }));

    expect(res.statusCode).toBe(200);
    expect(calls).toContainEqual({ table: "publication_tags", method: "not", args: ["vault_publication_id", "is", null] });
    expect(calls).toContainEqual({ table: "vault_publications", method: "in", args: ["id", ["pub1"]] });
  });
});
