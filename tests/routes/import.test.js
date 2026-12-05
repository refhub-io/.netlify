import { describe, it, expect } from "vitest";
import { handleImportBibtex, handleImportUrl } from "../../src/routes/import.js";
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
  });
});
