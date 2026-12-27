import { describe, it, expect } from "vitest";
import {
  handleListTags,
  handleCreateTag,
  handleUpdateTag,
  handleDeleteTag,
} from "../../src/routes/tags.js";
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
import { outputProblems } from "../helpers/output.js";
import { createTag, listTags } from "../../src/schemas/tags.js";
import { expectRouteOutput } from "../helpers/output.js";

const LIST_TAGS = { method: "GET", path: "/vaults/:vaultId/tags", ...listTags };
const CREATE_TAG = { method: "POST", path: "/vaults/:vaultId/tags", ...createTag };

const CTX = makeContext();

function makeVaultMock(vault, extra = {}) {
  return makeMockSupabase({
    vaults: { data: vault, error: null },
    vault_shares: { data: null, error: null },
    vaults_touch: { data: null, error: null },
    ...extra,
  });
}

// ─── handleListTags ──────────────────────────────────────────────────────────

describe("handleListTags", () => {
  it("returns 200 with tags array", async () => {
    const vault = makeMockVault();
    const tags = [{ id: "t1", name: "ML", color: "#ff0000", parent_id: null, depth: 0 }];
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      tags: [{ data: tags, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleListTags(supabase, principal, CTX, vault.id);
    expect(outputProblems(LIST_TAGS, res)).toEqual([]);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListTags", res);
    expect(parseBody(res).data).toHaveLength(1);
  });
});

// ─── handleCreateTag ─────────────────────────────────────────────────────────

describe("handleCreateTag", () => {

  it("leaves the colour to the column default when none is given, and never writes null", async () => {
    const vault = makeMockVault();
    const { supabase, captured } = makeCapturingSupabaseMulti(
      { vaults: [{ data: vault, error: null }], vault_shares: [{ data: null, error: null }], tags: [{ data: { id: "t1", name: "ML" }, error: null }] },
      ["tags"],
    );

    await handleCreateTag(supabase, makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ body: JSON.stringify({ name: "ML" }) }));
    await handleCreateTag(supabase, makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ body: JSON.stringify({ name: "ML", color: null }) }));

    for (const row of captured.tags.inserts) expect(row).not.toHaveProperty("color");
  });

  it("clearing a colour on update resets it to the default instead of null", async () => {
    const vault = makeMockVault();
    const { supabase, captured } = makeCapturingSupabaseMulti(
      { vaults: [{ data: vault, error: null }], vault_shares: [{ data: null, error: null }], tags: [{ data: { id: "t1", name: "ML" }, error: null }] },
      ["tags"],
    );

    await handleUpdateTag(supabase, makeApiKeyPrincipal(), CTX, vault.id, "t1", makeEvent({ body: JSON.stringify({ color: null }) }));

    expect(captured.tags.updates[0].color).toBe("#6366f1");
  });

  it("returns 201 with tag on success", async () => {
    const vault = makeMockVault();
    const tag = { id: "t1", name: "ML", color: null, parent_id: null, depth: 0 };
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      tags: [{ data: tag, error: null }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ name: "ML" }) });

    const res = await handleCreateTag(supabase, principal, CTX, vault.id, event);
    if (res.statusCode === 201) expect(outputProblems(CREATE_TAG, res)).toEqual([]);

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleCreateTag", res);
    expect(parseBody(res).data.name).toBe("ML");
  });
});

// ─── handleUpdateTag ─────────────────────────────────────────────────────────

describe("handleUpdateTag", () => {
  it("returns 404 when tag not found", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      tags: [{ data: null, error: null }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ color: "#0f0" }) });

    const res = await handleUpdateTag(supabase, principal, CTX, vault.id, "missing", event);

    expect(res.statusCode).toBe(404);
  });

  it("returns 200 on success", async () => {
    const vault = makeMockVault();
    const tag = { id: "t1", name: "ML", color: "#0f0", parent_id: null, depth: 0 };
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      tags: [{ data: tag, error: null }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ color: "#0f0" }) });

    const res = await handleUpdateTag(supabase, principal, CTX, vault.id, "t1", event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleUpdateTag", res);
  });
});

// ─── handleDeleteTag ─────────────────────────────────────────────────────────

describe("handleDeleteTag", () => {
  it("returns 200 with id on success", async () => {
    const vault = makeMockVault();
    const supabase = makeVaultMock(vault);
    const principal = makeApiKeyPrincipal();

    const res = await handleDeleteTag(supabase, principal, CTX, vault.id, "t1");

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleDeleteTag", res);
    expect(parseBody(res).data.id).toBe("t1");
  });
});

// attach and detach (tag_papers) are covered in tests/routes/tag-section-writes.test.js.
