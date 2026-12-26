import { describe, it, expect, vi, afterEach } from "vitest";
import { handleImportBibtex, handleImportDoi, handleImportUrl } from "../../src/routes/import.js";
import {
  makeMockSupabase,
  makeMockSupabaseMulti,
  makeCapturingSupabaseMulti,
  makeApiKeyPrincipal,
  makeContext,
  makeEvent,
  makeMockVault,
  parseBody,
  withRecordedRpc,
} from "../helpers.js";
import { expectRouteOutput } from "../helpers/output.js";

const CTX = makeContext();

// ─── handleImportBibtex ──────────────────────────────────────────────────────

describe("handleImportBibtex", () => {
  it("returns 400 when content is missing", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabase({
      vaults: { data: vault, error: null },
      vault_shares: { data: null, error: null },
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({}) });

    const res = await handleImportBibtex(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_body");
  });

  it("returns 400 when BibTeX has no valid entries", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabase({
      vaults: { data: vault, error: null },
      vault_shares: { data: null, error: null },
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ content: "% no entries here" }) });

    const res = await handleImportBibtex(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_bibtex");
  });

  it("returns 201 with created items on success", async () => {
    const vault = makeMockVault();
    const bibtex = `@article{smith2023, title = {Test Paper}, author = {A Smith}, year = {2023}}`;
    const vaultPub = { id: "vp1", title: "Test Paper" };

    const supabase = makeMockSupabaseMulti(
      { vaults: [{ data: vault, error: null }], vault_shares: [{ data: null, error: null }] },
      { create_vault_publication_as: { data: { publication: vaultPub, publication_tags: [] }, error: null } },
    );
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ content: bibtex }) });

    const res = await handleImportBibtex(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleImportBibtex", res);
    expect(parseBody(res).data.created).toHaveLength(1);
    expect(parseBody(res).data.errors).toHaveLength(0);
  });
});

// ─── insertVaultPublication (via handleImportUrl) ────────────────────────────

describe("handleImportBibtex: what reaches the database", () => {
  it("saves bare-number years and volumes, and lists fields refhub can't store", async () => {
    const vault = makeMockVault();
    const { supabase: base } = makeCapturingSupabaseMulti({ vaults: [{ data: vault, error: null }] }, []);
    const { supabase, rpcCalls } = withRecordedRpc(base, { create_vault_publication_as: { data: { publication: { id: "vp1", title: "T" }, publication_tags: [] }, error: null } });
    const event = makeEvent({ body: JSON.stringify({ content: "@article{k1, title = {T}, year = 2026, volume = 12, address = {Vienna}, month = may}" }) });

    const res = await handleImportBibtex(supabase, makeApiKeyPrincipal(), CTX, vault.id, event);

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleImportBibtex", res);
    expect(rpcCalls[0].args.p_data).toMatchObject({ title: "T", year: 2026, volume: "12" });
    expect(rpcCalls[0].args.p_data).not.toHaveProperty("skipped_fields");
    expect(parseBody(res).data.skipped_fields).toEqual([{ bibtex_key: "k1", title: "T", fields: ["address", "month"] }]);
  });
});

describe("insertVaultPublication", () => {
  it("creates the paper in one database call, as the key's user", async () => {
    const vault = makeMockVault();
    const { supabase: base, captured } = makeCapturingSupabaseMulti(
      { vaults: [{ data: vault, error: null }] },
      ["publications", "vault_publications"],
    );
    const { supabase, rpcCalls } = withRecordedRpc(base, { create_vault_publication_as: { data: { publication: { id: "vp1", url: "https://example.com" }, publication_tags: [] }, error: null } });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ url: "https://example.com", title: "My Custom Title" }) });

    const res = await handleImportUrl(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleImportUrl", res);
    const calls = rpcCalls.filter((c) => c.fn === "create_vault_publication_as");
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toMatchObject({ p_vault_id: vault.id, p_actor_user_id: principal.userId });
    expect(calls[0].args.p_data).toMatchObject({ url: "https://example.com", title: "My Custom Title" });
    expect(Object.keys(calls[0].args.p_data)).not.toContain("user_id");
    // No separate table writes: the database function makes both rows, or neither.
    expect(captured.publications.inserts).toEqual([]);
    expect(captured.vault_publications.inserts).toEqual([]);
  });
});

// ─── handleImportUrl ─────────────────────────────────────────────────────────

describe("handleImportUrl", () => {
  it("returns 400 when url is missing", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabase({
      vaults: { data: vault, error: null },
      vault_shares: { data: null, error: null },
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ title: "No URL" }) });

    const res = await handleImportUrl(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(400);
  });

  it("returns 400 when url is malformed", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabase({
      vaults: { data: vault, error: null },
      vault_shares: { data: null, error: null },
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ url: "not-a-url" }) });

    const res = await handleImportUrl(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(400);
  });

  it("returns 201 with created item on success", async () => {
    const vault = makeMockVault();
    const vaultPub = { id: "vp1", title: "example.com", url: "https://example.com" };

    const supabase = makeMockSupabaseMulti(
      { vaults: [{ data: vault, error: null }], vault_shares: [{ data: null, error: null }] },
      { create_vault_publication_as: { data: { publication: vaultPub, publication_tags: [] }, error: null } },
    );
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ url: "https://example.com" }) });

    const res = await handleImportUrl(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleImportUrl", res);
    expect(parseBody(res).data.id).toBe("vp1");
  });

  it("uses supplied title when provided", async () => {
    const vault = makeMockVault();
    const vaultPub = { id: "vp1", title: "My Custom Title", url: "https://example.com" };

    const supabase = makeMockSupabaseMulti(
      { vaults: [{ data: vault, error: null }], vault_shares: [{ data: null, error: null }] },
      { create_vault_publication_as: { data: { publication: vaultPub, publication_tags: [] }, error: null } },
    );
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({
      body: JSON.stringify({ url: "https://example.com", title: "My Custom Title" }),
    });

    const res = await handleImportUrl(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleImportUrl", res);
  });
});

// ─── the request's BibTeX field and tag_ids ─────────────────────────────────

const TAG_A = "11111111-1111-1111-1111-111111111111";
const TAG_B = "22222222-2222-2222-2222-222222222222";

/** A vault, its tags for validateVaultTagIds, and a recorded create RPC that hands out vp1, vp2, … */
function importSupabase(tags = [], vaultPapers = []) {
  const vault = makeMockVault();
  const { supabase: base, captured } = makeCapturingSupabaseMulti(
    {
      vaults: [{ data: vault, error: null }],
      tags: [{ data: tags.map((id) => ({ id })), error: null }],
      readable_vault_publications: [{ data: vaultPapers, error: null }],
    },
    ["publication_tags"],
  );
  let n = 0;
  const { supabase, rpcCalls } = withRecordedRpc(base, {
    create_vault_publication_as: () => ({ data: { publication: { id: `vp${++n}`, title: "T" }, publication_tags: [] }, error: null }),
  });
  return { vault, supabase, captured, rpcCalls };
}

describe("handleImportBibtex: the BibTeX field", () => {
  it("accepts the BibTeX as `bibtex` as well as `content` (refhub-cli and refhub-skill send `bibtex`)", async () => {
    const { vault, supabase, rpcCalls } = importSupabase();
    const event = makeEvent({ body: JSON.stringify({ bibtex: "@article{k1, title = {From bibtex}, year = 2024}" }) });

    const res = await handleImportBibtex(supabase, makeApiKeyPrincipal(), CTX, vault.id, event);

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleImportBibtex", res);
    expect(rpcCalls[0].args.p_data).toMatchObject({ title: "From bibtex", year: 2024 });
  });

  it("prefers `content` when both are sent", async () => {
    const { vault, supabase, rpcCalls } = importSupabase();
    const event = makeEvent({ body: JSON.stringify({ content: "@misc{a, title = {Content}}", bibtex: "@misc{b, title = {Bibtex}}" }) });

    await handleImportBibtex(supabase, makeApiKeyPrincipal(), CTX, vault.id, event);

    expect(rpcCalls.map((c) => c.args.p_data.title)).toEqual(["Content"]);
  });
});

describe("import tag_ids", () => {
  it("tags every paper a BibTeX import creates", async () => {
    const { vault, supabase, captured } = importSupabase([TAG_A, TAG_B]);
    const event = makeEvent({ body: JSON.stringify({ content: "@misc{a, title = {One}}\n@misc{b, title = {Two}}", tag_ids: [TAG_A, TAG_B] }) });

    const res = await handleImportBibtex(supabase, makeApiKeyPrincipal(), CTX, vault.id, event);

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleImportBibtex", res);
    expect(captured.publication_tags.inserts).toEqual([[
      { vault_publication_id: "vp1", publication_id: null, tag_id: TAG_A },
      { vault_publication_id: "vp1", publication_id: null, tag_id: TAG_B },
      { vault_publication_id: "vp2", publication_id: null, tag_id: TAG_A },
      { vault_publication_id: "vp2", publication_id: null, tag_id: TAG_B },
    ]]);
  });

  it("tags a URL import", async () => {
    const { vault, supabase, captured } = importSupabase([TAG_A]);
    const event = makeEvent({ body: JSON.stringify({ url: "https://example.com/paper", tag_ids: [TAG_A, TAG_A] }) });

    const res = await handleImportUrl(supabase, makeApiKeyPrincipal(), CTX, vault.id, event);

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleImportUrl", res);
    expect(captured.publication_tags.inserts).toEqual([[{ vault_publication_id: "vp1", publication_id: null, tag_id: TAG_A }]]);
  });

  it("writes no tags when none are asked for", async () => {
    const { vault, supabase, captured } = importSupabase();
    const event = makeEvent({ body: JSON.stringify({ url: "https://example.com/paper" }) });

    await handleImportUrl(supabase, makeApiKeyPrincipal(), CTX, vault.id, event);

    expect(captured.publication_tags.inserts).toEqual([]);
  });

  it("rejects tag_ids that aren't an array of strings, before importing anything", async () => {
    for (const tag_ids of ["abc", [1], { id: TAG_A }]) {
      const { vault, supabase, rpcCalls } = importSupabase();
      const event = makeEvent({ body: JSON.stringify({ url: "https://example.com/paper", tag_ids }) });

      const res = await handleImportUrl(supabase, makeApiKeyPrincipal(), CTX, vault.id, event);

      expect(res.statusCode).toBe(400);
      expect(parseBody(res).error.code).toBe("invalid_body");
      expect(rpcCalls).toEqual([]);
    }
  });

  it("refuses a tag from another vault before importing anything", async () => {
    const { vault, supabase, rpcCalls } = importSupabase([]);
    const event = makeEvent({ body: JSON.stringify({ content: "@misc{a, title = {One}}", tag_ids: [TAG_A] }) });

    await expect(handleImportBibtex(supabase, makeApiKeyPrincipal(), CTX, vault.id, event)).rejects.toMatchObject({ code: "invalid_tag_ids" });
    expect(rpcCalls).toEqual([]);
  });
});

// ─── papers already in the vault ────────────────────────────────────────────

describe("import duplicates", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("answers 409 duplicate_doi for a DOI already in the vault, in any case or prefix, without looking it up", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { vault, supabase, rpcCalls } = importSupabase([], [{ id: "vp-old", title: "Deep learning", doi: "10.1038/nature14539", bibtex_key: null }]);
    const event = makeEvent({ body: JSON.stringify({ doi: "https://doi.org/10.1038/NATURE14539" }) });

    const res = await handleImportDoi(supabase, makeApiKeyPrincipal(), CTX, vault.id, event);

    expect(res.statusCode).toBe(409);
    expect(parseBody(res).error).toMatchObject({ code: "duplicate_doi", details: { item_id: "vp-old", title: "Deep learning" } });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(rpcCalls).toEqual([]);
  });

  it("skips BibTeX entries already in the vault or earlier in the file, and lists them", async () => {
    const { vault, supabase, rpcCalls } = importSupabase([], [
      { id: "vp-doi", title: "Old DOI", doi: "10.1/ABC", bibtex_key: null },
      { id: "vp-key", title: "Old key", doi: null, bibtex_key: "knuth1984" },
    ]);
    const content = [
      "@article{a, title = {Same DOI, other case}, doi = {https://doi.org/10.1/abc}}",
      "@article{knuth1984, title = {Same key, no DOI}}",
      "@article{n1, title = {New}, doi = {10.1/new}}",
      "@article{n2, title = {New again}, doi = {10.1/NEW}}",
      "@article{n3, title = {Different}, doi = {10.1/other}}",
    ].join("\n");

    const res = await handleImportBibtex(supabase, makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ body: JSON.stringify({ content }) }));

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleImportBibtex", res);
    const data = parseBody(res).data;
    expect(rpcCalls.map((c) => c.args.p_data.title)).toEqual(["New", "Different"]);
    expect(data.created.map((p) => p.id)).toEqual(["vp1", "vp2"]);
    expect(data.duplicates).toEqual([
      { bibtex_key: "a", title: "Same DOI, other case", doi: "https://doi.org/10.1/abc", item_id: "vp-doi" },
      { bibtex_key: "knuth1984", title: "Same key, no DOI", doi: null, item_id: "vp-key" },
      { bibtex_key: "n2", title: "New again", doi: "10.1/NEW", item_id: "vp1" },
    ]);
  });

  it("matches a BibTeX key only for an entry without a DOI", async () => {
    const { vault, supabase, rpcCalls } = importSupabase([], [{ id: "vp-key", title: "Old", doi: null, bibtex_key: "k1" }]);
    const res = await handleImportBibtex(supabase, makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ body: JSON.stringify({ content: "@article{k1, title = {Has a DOI}, doi = {10.1/fresh}}" }) }));

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleImportBibtex", res);
    expect(rpcCalls).toHaveLength(1);
    expect(parseBody(res).data.duplicates).toEqual([]);
  });
});
