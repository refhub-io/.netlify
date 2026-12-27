// GET /api/v1/search: everything the caller may read, through list_library_papers (refhub.io's
// All papers), confined to an API key's vaults when it has some (refhub-io/.netlify#102).
import { describe, it, expect } from "vitest";
import { handleSearchLibrary } from "../../src/routes/library-search.js";
import { makeApiKeyPrincipal, makeContext, makeEvent, makeMockSupabaseMulti, parseBody, withRecordedRpc } from "../helpers.js";
import { expectRouteOutput } from "../helpers/output.js";

const CTX = makeContext();

const page = {
  papers: [
    { id: "lib1", title: "Alpha", authors: ["Zed Zimmer"], year: 2019, journal: "TVCG", doi: "10.1/a", is_library_record: true, created_at: "2026-01-01T00:00:00Z", notes: "mine" },
    { id: "vp9", title: "Beta", authors: [], year: null, journal: null, is_library_record: false, created_at: "2026-01-02T00:00:00Z" },
  ],
  vaults: { lib1: ["v1", "v2"], vp9: ["v2"] },
  copies: { lib1: ["vp1", "vp2"], vp9: ["vp9"] },
  tags: { lib1: ["t1"], vp9: [] },
  relation_counts: { lib1: 3 },
  pdf_assets: [],
  total: 7,
  next_cursor: { k: "2026-01-02 00:00:00+00", id: "vp9" },
};

/** A user-scoped client (as getUserSupabase makes) answering the search and the copy/vault lookups. */
function client(result = { data: page, error: null }, { actsAsUser = true } = {}) {
  const base = makeMockSupabaseMulti({
    vault_publications: [{ data: [{ id: "vp1", vault_id: "v1" }, { id: "vp2", vault_id: "v2" }, { id: "vp9", vault_id: "v2" }], error: null }],
    vaults: [{ data: [{ id: "v1", name: "one" }, { id: "v2", name: "two" }], error: null }],
  });
  const recorded = withRecordedRpc(base, { list_library_papers: result });
  if (actsAsUser) Object.defineProperty(recorded.supabase, "actsAsUser", { value: true });
  return recorded;
}
const searchArgs = (/** @type {{ fn: string; args: any }[]} */ calls) => calls.find((c) => c.fn === "list_library_papers")?.args;

describe("handleSearchLibrary", () => {
  it("searches everything for a key without vault limits, and says so", async () => {
    const { supabase, rpcCalls } = client();
    const res = await handleSearchLibrary(supabase, makeApiKeyPrincipal(), CTX, makeEvent({ query: { q: "graph layout" } }));
    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleSearchLibrary", res);
    expect(searchArgs(rpcCalls)).toEqual({ p_query: "graph layout", p_filters: [], p_sort: "created", p_direction: "desc", p_after: null, p_limit: 25, p_vault_ids: undefined });
    const body = parseBody(res);
    expect(body.meta).toMatchObject({ total: 7, per_page: 25, scope: { vaults: "all" } });
    expect(typeof body.meta.next_cursor).toBe("string");
  });

  it("names each paper's vaults and which copy is in which, its tags and its links", async () => {
    const { supabase } = client();
    const body = parseBody(await handleSearchLibrary(supabase, makeApiKeyPrincipal(), CTX, makeEvent()));
    expect(body.data[0]).toMatchObject({
      id: "lib1", title: "Alpha", is_library_record: true, tag_ids: ["t1"], relation_count: 3,
      vaults: [{ id: "v1", name: "one" }, { id: "v2", name: "two" }],
      copies: [{ id: "vp1", vault_id: "v1" }, { id: "vp2", vault_id: "v2" }],
    });
    expect(body.data[1]).toMatchObject({ id: "vp9", is_library_record: false, tag_ids: [], relation_count: 0, vaults: [{ id: "v2", name: "two" }], copies: [{ id: "vp9", vault_id: "v2" }] });
  });

  it("confines a vault-limited key to its vaults, and says which", async () => {
    const { supabase, rpcCalls } = client();
    const principal = makeApiKeyPrincipal({ restrictedVaultIds: new Set(["v2", "v1"]) });
    const body = parseBody(await handleSearchLibrary(supabase, principal, CTX, makeEvent()));
    expect(searchArgs(rpcCalls).p_vault_ids).toEqual(["v1", "v2"]);
    expect(body.meta.scope).toEqual({ vault_ids: ["v1", "v2"], note: "this key can only read these vaults: papers in other vaults, or in no vault, are not searched" });
  });

  it("turns author, year, DOI, tag and type into the list's filters", async () => {
    const { supabase, rpcCalls } = client();
    await handleSearchLibrary(supabase, makeApiKeyPrincipal(), CTX, makeEvent({ query: { author: "john  smith", year: "2021", doi: "https://doi.org/10.1/ABC", tag: "t1", type: "article" } }));
    expect(searchArgs(rpcCalls).p_filters).toEqual([
      { field: "authors", operator: "contains", value: "john" },
      { field: "authors", operator: "contains", value: "smith" },
      { field: "year", operator: "equals", value: "2021" },
      { field: "doi", operator: "equals", value: "10.1/ABC" },
      { field: "tags", operator: "contains", value: "t1" },
      { field: "publication_type", operator: "equals", value: "article" },
    ]);
  });

  it("sorts as asked and caps a page at 100", async () => {
    const { supabase, rpcCalls } = client();
    await handleSearchLibrary(supabase, makeApiKeyPrincipal(), CTX, makeEvent({ query: { sort: "title", order: "asc", per_page: "500" } }));
    expect(searchArgs(rpcCalls)).toMatchObject({ p_sort: "title", p_direction: "asc", p_limit: 100 });
  });

  it("reads the next page from the cursor it gave", async () => {
    const first = client();
    const cursor = parseBody(await handleSearchLibrary(first.supabase, makeApiKeyPrincipal(), CTX, makeEvent())).meta.next_cursor;
    const second = client({ data: { ...page, next_cursor: null }, error: null });
    const body = parseBody(await handleSearchLibrary(second.supabase, makeApiKeyPrincipal(), CTX, makeEvent({ query: { cursor } })));
    expect(searchArgs(second.rpcCalls).p_after).toEqual(page.next_cursor);
    expect(body.meta.next_cursor).toBeNull();
  });

  it("refuses a cursor it didn't make", async () => {
    const { supabase, rpcCalls } = client();
    const res = await handleSearchLibrary(supabase, makeApiKeyPrincipal(), CTX, makeEvent({ query: { cursor: "not-a-cursor" } }));
    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_query");
    expect(searchArgs(rpcCalls)).toBeUndefined();
  });

  it("refuses to answer without a client acting as the user, rather than return an empty list", async () => {
    const { supabase, rpcCalls } = client(undefined, { actsAsUser: false });
    const res = await handleSearchLibrary(supabase, makeApiKeyPrincipal(), CTX, makeEvent());
    expect(res.statusCode).toBe(503);
    expect(searchArgs(rpcCalls)).toBeUndefined();
  });

  it("lets a database error surface", async () => {
    const { supabase } = client({ data: null, error: { message: "boom", code: "XX000" } });
    await expect(handleSearchLibrary(supabase, makeApiKeyPrincipal(), CTX, makeEvent())).rejects.toMatchObject({ message: "boom" });
  });
});
