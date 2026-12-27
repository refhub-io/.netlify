import { describe, it, expect } from "vitest";
import {
  handleCreateVault,
  handleUpdateVault,
  handleDeleteVault,
  handleArchiveVault,
  handleUpdateVaultVisibility,
  handleListVaultShares,
  handleCreateVaultShare,
  handleUpdateVaultShare,
  handleDeleteVaultShare,
} from "../../src/routes/vaults.js";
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
import { expectRouteOutput } from "../helpers/output.js";

// ─── helpers ────────────────────────────────────────────────────────────────

/** Supabase mock that satisfies resolveVaultAccess (owner) + one extra table. */
function makeVaultAccessMock(vault, extraTable = {}) {
  return makeMockSupabase({
    vaults: { data: vault, error: null },
    vault_shares: { data: null, error: null },
    ...extraTable,
  });
}

const CTX = makeContext();

// ─── handleCreateVault ───────────────────────────────────────────────────────

describe("handleCreateVault", () => {


  it("returns 201 with vault on success", async () => {
    const mockVault = makeMockVault({ name: "My Vault" });
    const supabase = makeMockSupabase({ vaults: { data: mockVault, error: null } });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ method: "POST", body: JSON.stringify({ name: "My Vault" }) });

    const res = await handleCreateVault(supabase, principal, CTX, event);

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleCreateVault", res);
    expect(parseBody(res).data).toEqual(mockVault);
  });

  it("returns 400 when visibility is public but public_slug is missing", async () => {
    const supabase = makeMockSupabase({});
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ method: "POST", body: JSON.stringify({ name: "Public Vault", visibility: "public" }) });

    const res = await handleCreateVault(supabase, principal, CTX, event);

    // Buggy code: creates vault without slug → 201. Fixed code: 400.
    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_body");
  });

  it("defaults visibility to private", async () => {
    const mockVault = makeMockVault();
    const supabase = makeMockSupabase({ vaults: { data: mockVault, error: null } });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ method: "POST", body: JSON.stringify({ name: "V" }) });

    const res = await handleCreateVault(supabase, principal, CTX, event);

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleCreateVault", res);
  });
});

// ─── handleUpdateVault ───────────────────────────────────────────────────────

describe("handleUpdateVault", () => {
  it("returns 404 when vault not found", async () => {
    const supabase = makeMockSupabase({ vaults: { data: null, error: null } });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ method: "PATCH", body: JSON.stringify({ name: "New" }) });

    const res = await handleUpdateVault(supabase, principal, CTX, "missing", event);

    expect(res.statusCode).toBe(404);
  });

  it("returns 400 when no updatable fields given", async () => {
    const vault = makeMockVault();
    const supabase = makeVaultAccessMock(vault);
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ method: "PATCH", body: JSON.stringify({}) });

    const res = await handleUpdateVault(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_body");
  });

  it("returns 200 on success", async () => {
    const vault = makeMockVault();
    const updated = { ...vault, name: "Renamed" };
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }, { data: updated, error: null }],
      vault_shares: [{ data: null, error: null }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ method: "PATCH", body: JSON.stringify({ name: "Renamed" }) });

    const res = await handleUpdateVault(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleUpdateVault", res);
    expect(parseBody(res).data.name).toBe("Renamed");
  });
});

// ─── handleDeleteVault ───────────────────────────────────────────────────────

describe("handleDeleteVault", () => {
  it("returns 404 when vault not found", async () => {
    const supabase = makeMockSupabase({ vaults: { data: null, error: null } });
    const principal = makeApiKeyPrincipal();

    const res = await handleDeleteVault(supabase, principal, CTX, "missing");

    expect(res.statusCode).toBe(404);
  });

  it("returns 200 with deleted id on success", async () => {
    const vault = makeMockVault();
    const supabase = makeVaultAccessMock(vault);
    const principal = makeApiKeyPrincipal();

    const res = await handleDeleteVault(supabase, principal, CTX, vault.id);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleDeleteVault", res);
    expect(parseBody(res).data.id).toBe(vault.id);
  });

  it("still succeeds when the vault is archived — owner can always delete", async () => {
    const vault = makeMockVault({ archived_at: "2026-01-01T00:00:00Z" });
    const supabase = makeVaultAccessMock(vault);
    const principal = makeApiKeyPrincipal();

    const res = await handleDeleteVault(supabase, principal, CTX, vault.id);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleDeleteVault", res);
  });
});

// ─── handleArchiveVault ──────────────────────────────────────────────────────

describe("handleArchiveVault", () => {
  it("returns 404 when vault not found", async () => {
    const supabase = makeMockSupabase({ vaults: { data: null, error: null } });
    const principal = makeApiKeyPrincipal();

    const res = await handleArchiveVault(supabase, principal, CTX, "missing");

    expect(res.statusCode).toBe(404);
  });

  it("returns 403 when caller only has editor access, not owner", async () => {
    const vault = makeMockVault({ user_id: "someone-else" });
    const supabase = makeMockSupabase({
      vaults: { data: vault, error: null },
      vault_shares: { data: { role: "editor" }, error: null },
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleArchiveVault(supabase, principal, CTX, vault.id);

    expect(res.statusCode).toBe(403);
    expect(parseBody(res).error.code).toBe("insufficient_vault_access");
  });

  it("returns 409 vault_archived when the vault is already archived — no re-archiving, no unarchive path", async () => {
    const vault = makeMockVault({ archived_at: "2026-01-01T00:00:00Z" });
    const supabase = makeVaultAccessMock(vault);
    const principal = makeApiKeyPrincipal();

    const res = await handleArchiveVault(supabase, principal, CTX, vault.id);

    expect(res.statusCode).toBe(409);
    expect(parseBody(res).error.code).toBe("vault_archived");
    expect(parseBody(res).error.message).toBe("This vault is archived and is permanently read-only");
  });

  it("returns 200 with archived_at set on success", async () => {
    const vault = makeMockVault();
    const archived = { ...vault, archived_at: "2026-01-01T00:00:00Z" };
    // First "vaults" result is resolveVaultAccess's read (must be
    // non-archived to pass); second is the handler's own update+select --
    // distinct from the first, so this only passes if handleArchiveVault
    // actually performs the update rather than echoing back the initial read.
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }, { data: archived, error: null }],
      vault_shares: [{ data: null, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleArchiveVault(supabase, principal, CTX, vault.id);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleArchiveVault", res);
    expect(parseBody(res).data.id).toBe(vault.id);
    expect(parseBody(res).data.archived_at).toBe("2026-01-01T00:00:00Z");
  });
});

// ─── handleUpdateVaultVisibility ─────────────────────────────────────────────

describe("handleUpdateVaultVisibility", () => {
  it("returns 400 when visibility is invalid", async () => {
    const vault = makeMockVault();
    const supabase = makeVaultAccessMock(vault);
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ visibility: "secret" }) });

    const res = await handleUpdateVaultVisibility(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(400);
  });

  it("returns 400 when public without public_slug", async () => {
    const vault = makeMockVault();
    const supabase = makeVaultAccessMock(vault);
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ visibility: "public" }) });

    const res = await handleUpdateVaultVisibility(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_body");
  });

  it("does not include public_slug in update when switching to protected without providing a slug", async () => {
    const vault = makeMockVault({ visibility: "public", public_slug: "my-slug" });
    const { supabase, captured } = makeCapturingSupabaseMulti(
      {
        vaults: [{ data: vault, error: null }, { data: vault, error: null }],
      },
      ["vaults"],
    );
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ visibility: "protected" }) });

    await handleUpdateVaultVisibility(supabase, principal, CTX, vault.id, event);

    const updateArg = captured["vaults"].updates[0];
    expect(updateArg).toBeDefined();
    // Buggy code: updateArg.public_slug === null. Fixed code: public_slug not in updateArg.
    expect(Object.keys(updateArg)).not.toContain("public_slug");
  });

  it("returns 200 when setting to public with slug", async () => {
    const vault = makeMockVault();
    const updatedVault = { ...vault, visibility: "public", public_slug: "my-vault" };
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }, { data: updatedVault, error: null }],
      vault_shares: [{ data: null, error: null }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ visibility: "public", public_slug: "my-vault" }) });

    const res = await handleUpdateVaultVisibility(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleUpdateVaultVisibility", res);
  });
});

// ─── handleListVaultShares ───────────────────────────────────────────────────

describe("handleListVaultShares", () => {
  it("returns 200 with shares array", async () => {
    const vault = makeMockVault();
    const shares = [{ id: "s1", role: "viewer", shared_with_email: "a@b.com" }];
    // resolveVaultAccess does NOT query vault_shares for the vault owner
    // (vault.user_id === principal.userId), so only one vault_shares entry needed.
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: shares, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleListVaultShares(supabase, principal, CTX, vault.id);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListVaultShares", res);
    expect(parseBody(res).data).toHaveLength(1);
  });

  it("lists every share for the vault's owner", async () => {
    const vault = makeMockVault();
    const { supabase, captured } = makeCapturingSupabaseMulti(
      {
        vaults: [{ data: vault, error: null }],
        vault_shares: [{ data: [{ id: "s1" }, { id: "s2" }], error: null }],
      },
      ["vault_shares"],
    );

    const res = await handleListVaultShares(supabase, makeApiKeyPrincipal(), CTX, vault.id);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListVaultShares", res);
    expect(parseBody(res).data).toHaveLength(2);
    expect(captured.vault_shares.orFilters).toEqual([]);
  });

  it("lists only their own shares for anyone else who can view the vault", async () => {
    const vault = makeMockVault({ user_id: "owner-1", visibility: "public" });
    const { supabase, captured } = makeCapturingSupabaseMulti(
      {
        vaults: [{ data: vault, error: null }],
        // resolveVaultAccess looks up the caller's share first: none, so a public vault makes
        // them a viewer. Then the list.
        vault_shares: [{ data: null, error: null }, { data: [], error: null }],
      },
      ["vault_shares"],
    );
    const principal = makeApiKeyPrincipal({ userId: "stranger-1" });

    const res = await handleListVaultShares(supabase, principal, CTX, vault.id);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListVaultShares", res);
    expect(captured.vault_shares.orFilters).toEqual(["shared_with_user_id.eq.stranger-1,shared_by.eq.stranger-1"]);
  });

  it("lists only their own shares for an editor too", async () => {
    const vault = makeMockVault({ user_id: "owner-1" });
    const { supabase, captured } = makeCapturingSupabaseMulti(
      {
        vaults: [{ data: vault, error: null }],
        vault_shares: [{ data: { role: "editor" }, error: null }, { data: [{ id: "mine" }], error: null }],
      },
      ["vault_shares"],
    );
    const principal = makeApiKeyPrincipal({ userId: "editor-1" });

    const res = await handleListVaultShares(supabase, principal, CTX, vault.id);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListVaultShares", res);
    expect(parseBody(res).data).toEqual([{ id: "mine" }]);
    expect(captured.vault_shares.orFilters).toEqual(["shared_with_user_id.eq.editor-1,shared_by.eq.editor-1"]);
  });
});

// ─── handleCreateVaultShare ──────────────────────────────────────────────────

describe("handleCreateVaultShare", () => {
  it("returns 400 when email is missing", async () => {
    const vault = makeMockVault();
    const supabase = makeVaultAccessMock(vault);
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ role: "viewer" }) });

    const res = await handleCreateVaultShare(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(400);
  });

  it("returns 400 when email is whitespace only", async () => {
    const vault = makeMockVault();
    const supabase = makeVaultAccessMock(vault);
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ email: "   ", role: "viewer" }) });

    const res = await handleCreateVaultShare(supabase, principal, CTX, vault.id, event);

    // Buggy code: "   " passes string check, trimmed to "" and stored → 201.
    // Fixed code: validates after trim → 400.
    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_body");
  });


  it("returns 201 on success", async () => {
    const vault = makeMockVault();
    const share = { id: "s1", role: "viewer", shared_with_email: "a@b.com" };
    // resolveVaultAccess: vaults[0] (owner — no vault_shares query)
    // insert share: vault_shares[0]
    // promote to protected: vaults[1]
    const supabase = makeMockSupabaseMulti({
      vaults: [
        { data: vault, error: null }, // resolveVaultAccess read
        { data: null, error: null },  // promote to protected (update)
      ],
      vault_shares: [
        { data: share, error: null }, // insert share
      ],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ email: "a@b.com", role: "viewer" }) });

    const res = await handleCreateVaultShare(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleCreateVaultShare", res);
    expect(parseBody(res).data.id).toBe("s1");
  });

  it("surfaces a failed promotion to protected, and takes the new share back out", async () => {
    // A private vault whose first share is created must become protected, or the person shared
    // with can't open it. If that update fails, the share was useless: remove it and fail.
    const vault = makeMockVault({ visibility: "private" });
    const promoteError = { message: "update failed", code: "XX000" };
    const supabase = makeMockSupabaseMulti({
      vaults: [
        { data: vault, error: null },          // resolveVaultAccess read
        { data: null, error: promoteError },   // promote to protected fails
      ],
      vault_shares: [
        { data: { id: "s1", role: "viewer", shared_with_email: "a@b.com" }, error: null }, // insert
        { data: null, error: null },           // delete the share again
      ],
    });
    const calls = [];
    const from = supabase.from;
    supabase.from = (table) => { calls.push(table); return from(table); };
    const event = makeEvent({ body: JSON.stringify({ email: "a@b.com", role: "viewer" }) });

    await expect(handleCreateVaultShare(supabase, makeApiKeyPrincipal(), CTX, vault.id, event)).rejects.toBe(promoteError);
    expect(calls).toEqual(["vaults", "vault_shares", "vaults", "vault_shares"]);
  });
});

// ─── handleUpdateVaultShare ──────────────────────────────────────────────────

describe("handleUpdateVaultShare", () => {
  it("returns 404 when share not found", async () => {
    const vault = makeMockVault();
    // resolveVaultAccess: vaults[0]; update maybySingle: vault_shares[0] = null → 404
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ role: "editor" }) });

    const res = await handleUpdateVaultShare(supabase, principal, CTX, vault.id, "missing-share", event);

    expect(res.statusCode).toBe(404);
  });

  it("returns 200 on success", async () => {
    const vault = makeMockVault();
    const updatedShare = { id: "s1", role: "editor" };
    // resolveVaultAccess: vaults[0] (owner — no vault_shares query)
    // update share maybySingle: vault_shares[0]
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: updatedShare, error: null }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ role: "editor" }) });

    const res = await handleUpdateVaultShare(supabase, principal, CTX, vault.id, "s1", event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleUpdateVaultShare", res);
    expect(parseBody(res).data.role).toBe("editor");
  });
});

// ─── handleDeleteVaultShare ──────────────────────────────────────────────────

describe("handleDeleteVaultShare", () => {
  it("returns 200 on success", async () => {
    const vault = makeMockVault();
    const supabase = makeVaultAccessMock(vault);
    const principal = makeApiKeyPrincipal();

    const res = await handleDeleteVaultShare(supabase, principal, CTX, vault.id, "s1");

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleDeleteVaultShare", res);
    expect(parseBody(res).data.id).toBe("s1");
  });
});

// ─── every settable property (no gating) ─────────────────────────────────────

describe("vaults take every property they can have", () => {
  const writes = (vault) => makeCapturingSupabaseMulti({ vaults: [{ data: vault, error: null }, { data: vault, error: null }], vault_shares: [{ data: null, error: null }] }, ["vaults"]);

  it("saves category, abstract and bibbi_allowed on create", async () => {
    const { supabase, captured } = writes(makeMockVault());
    const event = makeEvent({ method: "POST", body: JSON.stringify({ name: "v", category: "hci", abstract: "about it", bibbi_allowed: true }) });
    const res = await handleCreateVault(supabase, makeApiKeyPrincipal(), CTX, event);
    expect(res.statusCode).toBe(201);
    expect(captured.vaults.inserts[0]).toMatchObject({ category: "hci", abstract: "about it", bibbi_allowed: true });
  });

  it("changes bibbi_allowed on update", async () => {
    const vault = makeMockVault();
    const { supabase, captured } = writes(vault);
    const res = await handleUpdateVault(supabase, makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ body: JSON.stringify({ bibbi_allowed: true }) }));
    expect(res.statusCode).toBe(200);
    expect(captured.vaults.updates[0]).toEqual({ bibbi_allowed: true });
  });

  it("changes visibility on update, with the visibility route's rules", async () => {
    const vault = makeMockVault({ visibility: "private" });
    const { supabase, captured } = writes(vault);
    const res = await handleUpdateVault(supabase, makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ body: JSON.stringify({ name: "renamed", visibility: "public", public_slug: "renamed" }) }));
    expect(res.statusCode).toBe(200);
    expect(captured.vaults.updates[0]).toEqual({ name: "renamed", visibility: "public", public_slug: "renamed" });
  });

  it("refuses public without a slug on update, as the visibility route does", async () => {
    const vault = makeMockVault();
    const res = await handleUpdateVault(writes(vault).supabase, makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ body: JSON.stringify({ visibility: "public" }) }));
    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_body");
  });

  it("clears the slug when made private on update", async () => {
    const vault = makeMockVault({ visibility: "public", public_slug: "old" });
    const { supabase, captured } = writes(vault);
    await handleUpdateVault(supabase, makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ body: JSON.stringify({ visibility: "private" }) }));
    expect(captured.vaults.updates[0]).toEqual({ visibility: "private", public_slug: null });
  });

  it("refuses an unknown visibility on update", async () => {
    const vault = makeMockVault();
    const res = await handleUpdateVault(writes(vault).supabase, makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ body: JSON.stringify({ visibility: "secret" }) }));
    expect(res.statusCode).toBe(400);
  });

  it("changes a share's display name", async () => {
    const vault = makeMockVault();
    const share = { id: "s1", shared_with_email: "a@b.c", shared_with_user_id: null, shared_with_name: "Ada", role: "viewer", created_at: "2026-01-01" };
    const { supabase, captured } = makeCapturingSupabaseMulti({ vaults: [{ data: vault, error: null }], vault_shares: [{ data: share, error: null }] }, ["vault_shares"]);
    const res = await handleUpdateVaultShare(supabase, makeApiKeyPrincipal(), CTX, vault.id, "s1", makeEvent({ body: JSON.stringify({ name: "Ada L." }) }));
    expect(res.statusCode).toBe(200);
    expect(captured.vault_shares.updates[0]).toEqual({ shared_with_name: "Ada L." });
  });
});
