import { describe, it, expect } from "vitest";
import { handleGetItem, handleDeleteItem, handleBulkUpsertItems, handleImportPreview } from "../../src/routes/items.js";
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

// ─── handleGetItem ───────────────────────────────────────────────────────────

describe("handleDeleteItem", () => {
  it("returns 404 when item not found", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      vault_publications: [{ data: null, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleDeleteItem(supabase, principal, CTX, vault.id, "missing");

    expect(res.statusCode).toBe(404);
  });

  it("returns 200 with id on success", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      vault_publications: [
        { data: { id: "item1" }, error: null }, // find
        { data: null, error: null },              // delete
      ],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleDeleteItem(supabase, principal, CTX, vault.id, "item1");

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleDeleteItem", res);
    expect(parseBody(res).data.id).toBe("item1");
  });
});

// ─── handleBulkUpsertItems ───────────────────────────────────────────────────

describe("handleGetItem", () => {
  it("returns one item by id", async () => {
    const vault = makeMockVault();
    const item = { id: "pub1", vault_id: vault.id, title: "One Paper" };
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      readable_vault_publications: [{ data: item, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleGetItem(supabase, principal, CTX, vault.id, item.id);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleGetItem", res);
    const body = parseBody(res);
    expect(body.data.id).toBe(item.id);
    expect(body.meta.vault_id).toBe(vault.id);
  });

  it("returns 404 when an item id is not in the vault", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      readable_vault_publications: [{ data: null, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleGetItem(supabase, principal, CTX, vault.id, "missing");

    expect(res.statusCode).toBe(404);
    expect(parseBody(res).error.code).toBe("item_not_found");
  });

  it("adds drive_pdf_url from publication_pdf_assets without touching pdf_url", async () => {
    const vault = makeMockVault();
    const item = { id: "pub1", vault_id: vault.id, title: "One Paper", pdf_url: "https://journal.example/paper.pdf" };
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      readable_vault_publications: [{ data: item, error: null }],
      publication_pdf_assets: [
        { data: [{ vault_publication_id: "pub1", stored_pdf_url: "https://drive.example/view" }], error: null },
      ],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleGetItem(supabase, principal, CTX, vault.id, item.id);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleGetItem", res);
    const body = parseBody(res);
    expect(body.data.drive_pdf_url).toBe("https://drive.example/view");
    expect(body.data.pdf_url).toBe("https://journal.example/paper.pdf");
  });
});

describe("handleBulkUpsertItems", () => {
  it("returns 400 when items array is empty", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabase({
      vaults: { data: vault, error: null },
      vault_shares: { data: null, error: null },
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ items: [] }) });

    const res = await handleBulkUpsertItems(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(400);
  });

  it("creates a new item in one database call and returns it", async () => {
    const vault = makeMockVault();
    const row = { id: "vp1", title: "New Paper", vault_id: vault.id, version: 1, not_an_api_field: "x" };
    const { supabase: base, captured } = makeCapturingSupabaseMulti(
      { vaults: [{ data: vault, error: null }] },
      ["publications", "vault_publications"],
    );
    const { supabase, rpcCalls } = withRecordedRpc(base, { create_vault_publication_as: { data: { publication: row, publication_tags: [] }, error: null } });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ items: [{ title: "New Paper", year: 2024 }] }) });

    const res = await handleBulkUpsertItems(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleBulkUpsertItems", res);
    const body = parseBody(res);
    expect(body.data.errors).toEqual([]);
    expect(body.data.created).toHaveLength(1);
    expect(body.data.created[0]).toMatchObject({ id: "vp1", title: "New Paper", version: 1 });
    expect(body.data.created[0]).not.toHaveProperty("not_an_api_field");
    const calls = rpcCalls.filter((c) => c.fn === "create_vault_publication_as");
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toMatchObject({ p_vault_id: vault.id, p_actor_user_id: principal.userId, p_tag_ids: [] });
    expect(calls[0].args.p_data).toMatchObject({ title: "New Paper", year: 2024 });
    // No separate table writes: the database function makes both rows, or neither.
    expect(captured.publications.inserts).toEqual([]);
    expect(captured.vault_publications.inserts).toEqual([]);
  });

  it("reports a failed create as that item's error", async () => {
    const vault = makeMockVault();
    const { supabase: base, captured } = makeCapturingSupabaseMulti(
      { vaults: [{ data: vault, error: null }] },
      ["publications", "vault_publications"],
    );
    const { supabase } = withRecordedRpc(base, {
      create_vault_publication_as: { data: null, error: { code: "42501", message: "you can't add papers to this vault" } },
    });
    const event = makeEvent({ body: JSON.stringify({ items: [{ title: "Refused Paper" }] }) });

    const res = await handleBulkUpsertItems(supabase, makeApiKeyPrincipal(), CTX, vault.id, event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleBulkUpsertItems", res);
    expect(parseBody(res).data.created).toEqual([]);
    // A fixed message for the code, not the database's text (#12).
    expect(parseBody(res).data.errors).toEqual([{ title: "Refused Paper", error: "You can't add papers to this vault" }]);
    expect(captured.publications.inserts).toEqual([]);
  });

  it("records error entry when item has no title", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabase({
      vaults: { data: vault, error: null },
      vault_shares: { data: null, error: null },
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ items: [{ doi: "10.x" }] }) });

    const res = await handleBulkUpsertItems(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleBulkUpsertItems", res);
    expect(parseBody(res).data.errors).toHaveLength(1);
  });

  it("does not serve cached result to a different principal", async () => {
    const vault = makeMockVault({ user_id: "user-A" });
    const newVaultPub = { id: "vp1", title: "Paper", vault_id: vault.id };
    const supabaseA = makeMockSupabaseMulti({ vaults: [{ data: vault, error: null }] }, { create_vault_publication_as: { data: { publication: newVaultPub, publication_tags: [] }, error: null } });
    const principalA = makeApiKeyPrincipal({ userId: "user-A" });
    const key = `cross-tenant-${Date.now()}`;
    const makeEvt = () => makeEvent({ body: JSON.stringify({ items: [{ title: "Paper" }], idempotency_key: key }) });

    const first = await handleBulkUpsertItems(supabaseA, principalA, CTX, vault.id, makeEvt());
    expect(first.statusCode).toBe(200);
    expectRouteOutput("handleBulkUpsertItems", first);

    // Principal B uses the same key but must NOT get A's cached result
    const principalB = makeApiKeyPrincipal({ userId: "user-B" });
    const brokenSupabase = makeMockSupabase({ vaults: { data: null, error: null } }); // vault not found for B
    const second = await handleBulkUpsertItems(brokenSupabase, principalB, CTX, vault.id, makeEvt());

    // Buggy code: returns 200 (cache hit). Fixed code: 404 (vault not found, separate cache key).
    expect(second.statusCode).toBe(404);
  });

  it("returns cached result for same idempotency key", async () => {
    const vault = makeMockVault();
    const newVaultPub = { id: "vp1", title: "Cached Paper", vault_id: vault.id };

    // Build a mock that will succeed on the first call
    const makeSupabase = () =>
      makeMockSupabaseMulti(
        { vaults: [{ data: vault, error: null }], vault_shares: [{ data: null, error: null }] },
        { create_vault_publication_as: { data: { publication: newVaultPub, publication_tags: [] }, error: null } },
      );

    const key = `idem-test-${Date.now()}`;
    const principal = makeApiKeyPrincipal();
    const eventFn = () =>
      makeEvent({ body: JSON.stringify({ items: [{ title: "Cached Paper" }], idempotency_key: key }) });

    const first = await handleBulkUpsertItems(makeSupabase(), principal, CTX, vault.id, eventFn());
    expect(first.statusCode).toBe(200);
    expectRouteOutput("handleBulkUpsertItems", first);

    // Second call with same key — even with a broken supabase it should return cached result
    const brokenSupabase = makeMockSupabase({ vaults: { data: null, error: { message: "boom" } } });
    const second = await handleBulkUpsertItems(brokenSupabase, principal, CTX, vault.id, eventFn());
    expect(second.statusCode).toBe(200);
    expectRouteOutput("handleBulkUpsertItems", second);
    expect(parseBody(second)).toEqual(parseBody(first));
  });

  it("sends a matched item's update through the sync rule, without clearing untouched fields", async () => {
    const vault = makeMockVault();
    const existing = { id: "vp1", doi: "10.1/updated", version: 1 };
    const { supabase: base, captured } = makeCapturingSupabaseMulti(
      {
        vaults: [{ data: vault, error: null }],
        vault_publications: [
          { data: [existing], error: null }, // DOI dedup lookup: matches
          { data: { id: "vp1", doi: "10.1/updated", version: 2 }, error: null }, // the updated row, read back
        ],
      },
      ["vault_publications"],
    );
    const { supabase, rpcCalls } = withRecordedRpc(base, { update_vault_publication_with_rollup: { data: null, error: null } });
    const principal = makeApiKeyPrincipal();
    // title is required on every item; authors/publication_type are deliberately omitted.
    const event = makeEvent({ body: JSON.stringify({ items: [{ title: "Updated Paper", doi: "10.1/updated" }] }) });

    const res = await handleBulkUpsertItems(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleBulkUpsertItems", res);
    expect(parseBody(res).data.updated).toEqual([{ id: "vp1", doi: "10.1/updated", version: 2, tag_ids: [], drive_pdf_url: null }]);
    const calls = rpcCalls.filter((c) => c.fn === "update_vault_publication_with_rollup");
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toMatchObject({ p_vault_publication_id: "vp1", p_vault_id: vault.id, p_actor_user_id: principal.userId });
    const patch = calls[0].args.p_patch;
    expect(patch.doi).toBe("10.1/updated");
    // Untouched fields stay out of the patch, so the update doesn't clear or reset them.
    expect(patch).not.toHaveProperty("authors");
    expect(patch).not.toHaveProperty("publication_type");
    expect(patch).not.toHaveProperty("editor");
    expect(patch).not.toHaveProperty("keywords");
    // The rollup writes the vault's copy; the route doesn't write it directly.
    expect(captured.vault_publications.updates).toEqual([]);
  });
});

// ─── handleImportPreview ─────────────────────────────────────────────────────

describe("handleImportPreview", () => {
  it("returns 400 when items array is empty", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabase({
      vaults: { data: vault, error: null },
      vault_shares: { data: null, error: null },
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ items: [] }) });

    const res = await handleImportPreview(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(400);
  });

  it("returns 200 for a read-only key (preview writes nothing)", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      readable_vault_publications: [{ data: [], error: null }],
    });
    const principal = makeApiKeyPrincipal({ scopes: ["vaults:read"] });
    const event = makeEvent({ body: JSON.stringify({ items: [{ title: "T", doi: "10.1/x" }] }) });

    const res = await handleImportPreview(supabase, principal, CTX, vault.id, event);

    // Buggy code: 403 (requires write scope). Fixed code: 200 (preview is read-only).
    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleImportPreview", res);
  });

  it("classifies new items as would_create", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      readable_vault_publications: [{ data: [], error: null }], // no existing DOI matches
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({
      body: JSON.stringify({ items: [{ title: "Novel Paper", doi: "10.1/new" }] }),
    });

    const res = await handleImportPreview(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleImportPreview", res);
    const body = parseBody(res);
    expect(body.data.would_create).toHaveLength(1);
    expect(body.data.would_update).toHaveLength(0);
  });

  it("classifies duplicate DOI as would_update", async () => {
    const vault = makeMockVault();
    const existing = { id: "vp1", doi: "10.1/dup", title: "Old Title" };
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      readable_vault_publications: [{ data: [existing], error: null }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({
      body: JSON.stringify({ items: [{ title: "New Title", doi: "10.1/dup" }] }),
    });

    const res = await handleImportPreview(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleImportPreview", res);
    const body = parseBody(res);
    expect(body.data.would_update).toHaveLength(1);
    expect(body.data.would_create).toHaveLength(0);
  });
});
