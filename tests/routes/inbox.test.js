import { describe, it, expect, vi, afterEach } from "vitest";
import { handleListInboxItems, handleCreateInboxItem, handleAcceptInboxItem, handleRejectInboxItem, handlePostponeInboxItem, handleMergeInboxItem, handleDeleteInboxItem } from "../../src/routes/inbox.js";
import { makeMockSupabase, makeMockSupabaseMulti, makeCapturingSupabaseMulti, makeApiKeyPrincipal, makeContext, makeEvent, parseBody, makeMockVault } from "../helpers.js";
import { expectRouteOutput } from "../helpers/output.js";

const CTX = makeContext();

describe("handleListInboxItems", () => {
  it("returns only pending items for the caller, ordered by sort_order then created_at", async () => {
    const items = [
      { id: "i1", user_id: "user-test", status: "pending", source_type: "manual", source_ref: "A", parsed_fields: { title: "A" }, sort_order: 0, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", suggested_vault_id: null, suggested_tag_ids: null, duplicate_of_publication_id: null, filed_publication_id: null },
    ];
    const supabase = makeMockSupabaseMulti({
      inbox_items: [{ data: items, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleListInboxItems(supabase, principal, CTX, makeEvent());

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListInboxItems", res);
    expect(parseBody(res).data).toEqual(items);
  });
});

describe("handleListInboxItems paging", () => {
  const list = (query) => handleListInboxItems(
    makeMockSupabaseMulti({ inbox_items: [{ data: [], error: null }] }), makeApiKeyPrincipal(), CTX, makeEvent({ query }));

  it("accepts per_page, and reports it as per_page and limit", async () => {
    const meta = parseBody(await list({ page: "2", per_page: "10" })).meta;
    expect(meta).toMatchObject({ page: 2, per_page: 10, limit: 10 });
  });

  it("still accepts limit, and keeps its default of 50 up to 200", async () => {
    expect(parseBody(await list({ limit: "7" })).meta).toMatchObject({ page: 1, per_page: 7, limit: 7 });
    expect(parseBody(await list(null)).meta.per_page).toBe(50);
    expect(parseBody(await list({ per_page: "500" })).meta.per_page).toBe(200);
  });
});

// ─── handleCreateInboxItem ───────────────────────────────────────────────────

describe("handleCreateInboxItem", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it("manual: requires parsed_fields.title", async () => {
    const supabase = makeMockSupabase({});
    const principal = makeApiKeyPrincipal();

    const res = await handleCreateInboxItem(supabase, principal, CTX, makeEvent({ method: "POST", body: JSON.stringify({ source_type: "manual", source_ref: "X" }) }));

    expect(res.statusCode).toBe(400);
  });

  it("manual: creates one pending item", async () => {
    const created = { id: "new-1", status: "pending", source_type: "manual", source_ref: "My Paper", parsed_fields: { title: "My Paper" } };
    const supabase = makeMockSupabaseMulti({
      inbox_items: [{ data: created, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleCreateInboxItem(supabase, principal, CTX, makeEvent({
      method: "POST",
      body: JSON.stringify({ source_type: "manual", source_ref: "My Paper", parsed_fields: { title: "My Paper" } }),
    }));

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleCreateInboxItem", res);
    expect(parseBody(res).data).toEqual(created);
  });

  it("manual: preserves fields beyond title", async () => {
    const { supabase, captured } = makeCapturingSupabaseMulti(
      { inbox_items: [{ data: { id: "new-1", status: "pending" }, error: null }] },
      ["inbox_items"],
    );
    const principal = makeApiKeyPrincipal();

    await handleCreateInboxItem(supabase, principal, CTX, makeEvent({
      method: "POST",
      body: JSON.stringify({ source_type: "manual", parsed_fields: { title: "My Paper", authors: ["A. Uthor"], year: 2020 } }),
    }));

    expect(captured.inbox_items.inserts[0].parsed_fields).toEqual({ title: "My Paper", authors: ["A. Uthor"], year: 2020 });
  });

  it("doi: stamps doi into a caller-supplied parsed_fields object", async () => {
    const { supabase, captured } = makeCapturingSupabaseMulti(
      { inbox_items: [{ data: { id: "new-1", status: "pending" }, error: null }] },
      ["inbox_items"],
    );
    const principal = makeApiKeyPrincipal();

    await handleCreateInboxItem(supabase, principal, CTX, makeEvent({
      method: "POST",
      body: JSON.stringify({ source_type: "doi", source_ref: "10.1/z", parsed_fields: { title: "Custom Title" } }),
    }));

    expect(captured.inbox_items.inserts[0].parsed_fields).toEqual({ title: "Custom Title", doi: "10.1/z" });
  });

  it("bibtex: creates one item per entry, response data is an array", async () => {
    const bibtex = "@article{k1,\n  title = {Paper One},\n  author = {A. Uthor},\n  year = {2020}\n}\n@article{k2,\n  title = {Paper Two},\n  author = {B. Uthor},\n  year = {2021}\n}";
    const item1 = { id: "i1", status: "pending", source_type: "bibtex", source_ref: "k1" };
    const item2 = { id: "i2", status: "pending", source_type: "bibtex", source_ref: "k2" };
    const supabase = makeMockSupabaseMulti({
      inbox_items: [{ data: item1, error: null }, { data: item2, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleCreateInboxItem(supabase, principal, CTX, makeEvent({
      method: "POST",
      body: JSON.stringify({ source_type: "bibtex", source_ref: bibtex }),
    }));

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleCreateInboxItem", res);
    expect(parseBody(res).data).toEqual([item1, item2]);
    expect(parseBody(res)).not.toHaveProperty("errors");
  });

  it("bibtex: lists fields refhub can't store, and never saves that list in the item", async () => {
    const bibtex = "@inproceedings{k1,\n  title = {Paper One},\n  year = 2020,\n  address = {New York},\n  month = apr\n}";
    const item1 = { id: "i1", status: "pending", source_type: "bibtex", source_ref: "k1" };
    const { supabase, captured } = makeCapturingSupabaseMulti({ inbox_items: [{ data: item1, error: null }] }, ["inbox_items"]);

    const res = await handleCreateInboxItem(supabase, makeApiKeyPrincipal(), CTX, makeEvent({
      method: "POST",
      body: JSON.stringify({ source_type: "bibtex", source_ref: bibtex }),
    }));

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleCreateInboxItem", res);
    expect(parseBody(res).skipped_fields).toEqual([{ index: 0, source_ref: "k1", fields: ["address", "month"] }]);
    const stored = captured.inbox_items.inserts[0].parsed_fields;
    expect(stored).toMatchObject({ title: "Paper One", year: 2020 });
    expect(stored).not.toHaveProperty("skipped_fields");
  });

  it("bibtex: one entry failing to save doesn't discard the others; it's listed in errors (#40)", async () => {
    const bibtex = "@article{k1,\n  title = {Paper One}\n}\n@article{k2,\n  title = {Paper Two}\n}\n@article{k3,\n  title = {Paper Three}\n}";
    const item1 = { id: "i1", status: "pending", source_type: "bibtex", source_ref: "k1" };
    const item3 = { id: "i3", status: "pending", source_type: "bibtex", source_ref: "k3" };
    const supabase = makeMockSupabaseMulti({
      inbox_items: [
        { data: item1, error: null },
        { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint \"secret_internal_name\"" } },
        { data: item3, error: null },
      ],
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await handleCreateInboxItem(supabase, makeApiKeyPrincipal(), CTX, makeEvent({
      method: "POST",
      body: JSON.stringify({ source_type: "bibtex", source_ref: bibtex }),
    }));

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleCreateInboxItem", res);
    const body = parseBody(res);
    expect(body.data).toEqual([item1, item3]);
    expect(body.errors).toEqual([
      { index: 1, source_ref: "k2", error: { code: "internal_error", message: "Could not save this entry" } },
    ]);
    // The database's message is logged for us, never returned to the caller.
    expect(res.body).not.toContain("secret_internal_name");
    expect(consoleError).toHaveBeenCalledWith("Inbox BibTeX entry failed to save", expect.objectContaining({ index: 1, code: "23505" }));
    consoleError.mockRestore();
  });

  it("bibtex: fails as before when no entry saves", async () => {
    const bibtex = "@article{k1,\n  title = {Paper One}\n}";
    const supabase = makeMockSupabaseMulti({ inbox_items: [{ data: null, error: { code: "XX000", message: "boom" } }] });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(handleCreateInboxItem(supabase, makeApiKeyPrincipal(), CTX, makeEvent({
      method: "POST",
      body: JSON.stringify({ source_type: "bibtex", source_ref: bibtex }),
    }))).rejects.toMatchObject({ code: "XX000" });
    consoleError.mockRestore();
  });

  it("bibtex: 400 when no entries parse", async () => {
    const supabase = makeMockSupabase({});
    const principal = makeApiKeyPrincipal();

    const res = await handleCreateInboxItem(supabase, principal, CTX, makeEvent({
      method: "POST",
      body: JSON.stringify({ source_type: "bibtex", source_ref: "not bibtex at all" }),
    }));

    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_bibtex");
  });

  it("doi: degrades to a bare title when lookup fails, never blocks capture", async () => {
    const created = { id: "i1", status: "pending", source_type: "doi", source_ref: "10.1/x", parsed_fields: { title: "10.1/x", doi: "10.1/x" } };
    const supabase = makeMockSupabaseMulti({
      inbox_items: [{ data: created, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    // Stub fetch to simulate both CrossRef and OpenAlex being unreachable --
    // deterministic, no real network call. resolveDoiMetadata (from
    // import.js) tries CrossRef first, then OpenAlex; both must fail here.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));

    const res = await handleCreateInboxItem(supabase, principal, CTX, makeEvent({
      method: "POST",
      body: JSON.stringify({ source_type: "doi", source_ref: "10.1/x" }),
    }));

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleCreateInboxItem", res);
    expect(parseBody(res).data.parsed_fields.title).toBe("10.1/x");
    expect(parseBody(res).data.parsed_fields.doi).toBe("10.1/x");
  });

  it("doi: stamps the resolved doi into parsed_fields on successful lookup", async () => {
    const created = { id: "i2", status: "pending", source_type: "doi", source_ref: "10.1/y", parsed_fields: { title: "Real Paper", doi: "10.1/y" } };
    const supabase = makeMockSupabaseMulti({
      inbox_items: [{ data: created, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ message: { title: ["Real Paper"], author: [] } }),
    }));

    const res = await handleCreateInboxItem(supabase, principal, CTX, makeEvent({
      method: "POST",
      body: JSON.stringify({ source_type: "doi", source_ref: "10.1/y" }),
    }));

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleCreateInboxItem", res);
    expect(parseBody(res).data.parsed_fields.doi).toBe("10.1/y");
  });
});

// ─── handleAcceptInboxItem ──────────────────────────────────────────────────

describe("handleAcceptInboxItem", () => {
  it("returns 400 when vault_id missing", async () => {
    const supabase = makeMockSupabase({});
    const principal = makeApiKeyPrincipal();

    const res = await handleAcceptInboxItem(supabase, principal, CTX, "item-1", makeEvent({ method: "POST", body: JSON.stringify({}) }));

    expect(res.statusCode).toBe(400);
  });

  it("returns vault access error when caller lacks editor permission", async () => {
    const vault = makeMockVault({ user_id: "someone-else" });
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleAcceptInboxItem(supabase, principal, CTX, "item-1", makeEvent({ method: "POST", body: JSON.stringify({ vault_id: vault.id }) }));

    expect(res.statusCode).toBe(403);
  });

  it("happy path: calls the RPC with correct args and returns 200", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti(
      {
        vaults: [{ data: vault, error: null }],
        vault_shares: [{ data: null, error: null }],
      },
      { accept_inbox_item: [{ data: [{ vault_publication_id: "vp-1", publication_id: "pub-1" }], error: null }] },
    );
    const rpcSpy = vi.fn(supabase.rpc.bind(supabase));
    supabase.rpc = rpcSpy;
    const principal = makeApiKeyPrincipal();

    const res = await handleAcceptInboxItem(supabase, principal, CTX, "item-1", makeEvent({
      method: "POST",
      body: JSON.stringify({ vault_id: vault.id, tag_ids: ["t1"] }),
    }));

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleAcceptInboxItem", res);
    expect(parseBody(res).data).toEqual({ vault_publication_id: "vp-1", publication_id: "pub-1", item: null });
    expect(rpcSpy).toHaveBeenCalledWith("accept_inbox_item", {
      p_inbox_item_id: "item-1",
      p_target_vault_id: vault.id,
      p_tag_ids: ["t1"],
      p_user_id: principal.userId,
    });
  });

  it("a user-scoped client calls the three-argument accept_inbox_item, which takes the user from the session", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti(
      {
        vaults: [{ data: vault, error: null }],
        vault_shares: [{ data: null, error: null }],
      },
      { accept_inbox_item: [{ data: [{ vault_publication_id: "vp-1", publication_id: "pub-1" }], error: null }] },
    );
    Object.defineProperty(supabase, "actsAsUser", { value: true });
    const rpcSpy = vi.fn(supabase.rpc.bind(supabase));
    supabase.rpc = rpcSpy;

    const res = await handleAcceptInboxItem(supabase, makeApiKeyPrincipal(), CTX, "item-1", makeEvent({
      method: "POST",
      body: JSON.stringify({ vault_id: vault.id, tag_ids: ["t1"] }),
    }));

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleAcceptInboxItem", res);
    expect(rpcSpy).toHaveBeenCalledWith("accept_inbox_item", { p_inbox_item_id: "item-1", p_target_vault_id: vault.id, p_tag_ids: ["t1"] });
  });

  it("maps a not-found RPC error to 404", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti(
      {
        vaults: [{ data: vault, error: null }],
        vault_shares: [{ data: null, error: null }],
      },
      { accept_inbox_item: [{ data: null, error: { code: "P0002", message: "inbox item not found" } }] },
    );
    const principal = makeApiKeyPrincipal();

    const res = await handleAcceptInboxItem(supabase, principal, CTX, "missing-item", makeEvent({
      method: "POST",
      body: JSON.stringify({ vault_id: vault.id }),
    }));

    expect(res.statusCode).toBe(404);
    expect(parseBody(res).error.code).toBe("inbox_item_not_found");
  });

  it("maps a not-pending RPC error to 409", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti(
      {
        vaults: [{ data: vault, error: null }],
        vault_shares: [{ data: null, error: null }],
      },
      { accept_inbox_item: [{ data: null, error: { code: "23514", message: "inbox item is not pending" } }] },
    );
    const principal = makeApiKeyPrincipal();

    const res = await handleAcceptInboxItem(supabase, principal, CTX, "item-1", makeEvent({
      method: "POST",
      body: JSON.stringify({ vault_id: vault.id }),
    }));

    expect(res.statusCode).toBe(409);
    expect(parseBody(res).error.code).toBe("item_not_pending");
  });
});

// ─── handleRejectInboxItem ──────────────────────────────────────────────────

describe("handleRejectInboxItem", () => {
  it("returns 404 when the item doesn't exist for this user", async () => {
    const supabase = makeMockSupabaseMulti({
      inbox_items: [{ data: null, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleRejectInboxItem(supabase, principal, CTX, "item-1");

    expect(res.statusCode).toBe(404);
  });

  it("returns 409 when the item exists but isn't pending", async () => {
    const supabase = makeMockSupabaseMulti({
      inbox_items: [{ data: { id: "item-1", status: "accepted" }, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleRejectInboxItem(supabase, principal, CTX, "item-1");

    expect(res.statusCode).toBe(409);
    expect(parseBody(res).error.code).toBe("item_not_pending");
  });

  it("happy path: sets status=rejected, returns 200 with id", async () => {
    const supabase = makeMockSupabaseMulti({
      inbox_items: [
        { data: { id: "item-1", status: "pending" }, error: null },
        { data: { id: "item-1" }, error: null },
      ],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleRejectInboxItem(supabase, principal, CTX, "item-1");

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleRejectInboxItem", res);
    expect(parseBody(res).data).toEqual({ id: "item-1" });
  });

  it("returns 409 when the item stops being pending between the check and the update (race)", async () => {
    // Regression test: the update used to omit the pending predicate, so a
    // concurrent accept/merge/postpone that committed between the read and
    // this write would still be silently overwritten by this request.
    const supabase = makeMockSupabaseMulti({
      inbox_items: [
        { data: { id: "item-1", status: "pending" }, error: null },
        { data: null, error: null },
      ],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleRejectInboxItem(supabase, principal, CTX, "item-1");

    expect(res.statusCode).toBe(409);
    expect(parseBody(res).error.code).toBe("item_not_pending");
  });
});

describe("handlePostponeInboxItem", () => {
  it("returns 409 when the item exists but isn't pending", async () => {
    const supabase = makeMockSupabaseMulti({
      inbox_items: [{ data: { id: "item-1", status: "rejected" }, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handlePostponeInboxItem(supabase, principal, CTX, "item-1");

    expect(res.statusCode).toBe(409);
    expect(parseBody(res).error.code).toBe("item_not_pending");
  });

  it("happy path: bumps sort_order past the current max and returns 200", async () => {
    const supabase = makeMockSupabaseMulti({
      inbox_items: [
        { data: { id: "item-1", status: "pending" }, error: null },
        { data: [{ sort_order: 3 }, { sort_order: 7 }], error: null },
        { data: { id: "item-1", sort_order: 8 }, error: null },
      ],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handlePostponeInboxItem(supabase, principal, CTX, "item-1");

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handlePostponeInboxItem", res);
    expect(parseBody(res).data).toEqual({ id: "item-1", sort_order: 8 });
  });

  it("returns 409 when the item stops being pending between the check and the update (race)", async () => {
    const supabase = makeMockSupabaseMulti({
      inbox_items: [
        { data: { id: "item-1", status: "pending" }, error: null },
        { data: [{ sort_order: 3 }], error: null },
        { data: null, error: null },
      ],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handlePostponeInboxItem(supabase, principal, CTX, "item-1");

    expect(res.statusCode).toBe(409);
    expect(parseBody(res).error.code).toBe("item_not_pending");
  });
});

describe("handleMergeInboxItem", () => {
  it("returns 409 when the item has no known duplicate target", async () => {
    const supabase = makeMockSupabaseMulti({
      inbox_items: [{ data: { id: "item-1", status: "pending", duplicate_of_publication_id: null }, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleMergeInboxItem(supabase, principal, CTX, "item-1");

    expect(res.statusCode).toBe(409);
    expect(parseBody(res).error.code).toBe("no_duplicate_target");
  });

  it("happy path: sets status=merged, filed_publication_id=duplicate target", async () => {
    const supabase = makeMockSupabaseMulti({
      inbox_items: [
        { data: { id: "item-1", status: "pending", duplicate_of_publication_id: "pub-1" }, error: null },
        { data: { id: "item-1", filed_publication_id: "pub-1" }, error: null },
      ],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleMergeInboxItem(supabase, principal, CTX, "item-1");

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleMergeInboxItem", res);
    expect(parseBody(res).data).toEqual({ id: "item-1", filed_publication_id: "pub-1" });
  });

  it("merges into a vault copy that has no library record (forks, imports), in its own column", async () => {
    const { supabase, captured } = makeCapturingSupabaseMulti({
      inbox_items: [
        { data: { id: "item-1", status: "pending", duplicate_of_publication_id: null, duplicate_of_vault_publication_id: "vp-1" }, error: null },
        { data: { id: "item-1", filed_publication_id: null, filed_vault_publication_id: "vp-1" }, error: null },
      ],
    }, ["inbox_items"]);

    const res = await handleMergeInboxItem(supabase, makeApiKeyPrincipal(), CTX, "item-1");

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleMergeInboxItem", res);
    expect(captured.inbox_items.updates).toEqual([{ status: "merged", filed_publication_id: null, filed_vault_publication_id: "vp-1" }]);
    expect(parseBody(res).data).toEqual({ id: "item-1", filed_publication_id: null, filed_vault_publication_id: "vp-1" });
  });

  it("merging into a library record clears the copy column", async () => {
    const { supabase, captured } = makeCapturingSupabaseMulti({
      inbox_items: [
        { data: { id: "item-1", status: "pending", duplicate_of_publication_id: "pub-1", duplicate_of_vault_publication_id: null }, error: null },
        { data: { id: "item-1", filed_publication_id: "pub-1", filed_vault_publication_id: null }, error: null },
      ],
    }, ["inbox_items"]);

    await handleMergeInboxItem(supabase, makeApiKeyPrincipal(), CTX, "item-1");

    expect(captured.inbox_items.updates).toEqual([{ status: "merged", filed_publication_id: "pub-1", filed_vault_publication_id: null }]);
  });

  it("returns 409 when the item stops being pending between the check and the update (race)", async () => {
    const supabase = makeMockSupabaseMulti({
      inbox_items: [
        { data: { id: "item-1", status: "pending", duplicate_of_publication_id: "pub-1" }, error: null },
        { data: null, error: null },
      ],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleMergeInboxItem(supabase, principal, CTX, "item-1");

    expect(res.statusCode).toBe(409);
    expect(parseBody(res).error.code).toBe("item_not_pending");
  });

  it("returns 404 when the item isn't found for this user", async () => {
    const supabase = makeMockSupabaseMulti({
      inbox_items: [{ data: null, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleMergeInboxItem(supabase, principal, CTX, "item-1");

    expect(res.statusCode).toBe(404);
  });

  it("returns 409 when the item exists but isn't pending", async () => {
    const supabase = makeMockSupabaseMulti({
      inbox_items: [{ data: { id: "item-1", status: "merged", duplicate_of_publication_id: "pub-1" }, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleMergeInboxItem(supabase, principal, CTX, "item-1");

    expect(res.statusCode).toBe(409);
    expect(parseBody(res).error.code).toBe("item_not_pending");
  });
});

describe("handleDeleteInboxItem", () => {
  it("deletes regardless of status and returns 200 with id", async () => {
    const supabase = makeMockSupabaseMulti({
      inbox_items: [{ data: { id: "item-1" }, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleDeleteInboxItem(supabase, principal, CTX, "item-1");

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleDeleteInboxItem", res);
    expect(parseBody(res).data).toEqual({ id: "item-1" });
  });

  it("returns 404 for another user's item", async () => {
    const supabase = makeMockSupabaseMulti({
      inbox_items: [{ data: null, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleDeleteInboxItem(supabase, principal, CTX, "item-1");

    expect(res.statusCode).toBe(404);
  });
});
