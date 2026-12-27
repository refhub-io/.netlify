// Ids are uuids, as real ones are: the routes these tests reach check them (#101). vault-1 = 000000c0…, item-1 = 000000c1….
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/auth.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    authenticateApiKey: vi.fn(),
  };
});

import { authenticateApiKey } from "../src/auth.js";
import { handler } from "../src/handler.js";
import { makeApiKeyPrincipal, makeCapturingSupabaseMulti, parseBody } from "./helpers.js";

const VAULT = { id: "000000c0-0000-4000-8000-0000000000c0", user_id: "user-test", visibility: "private" };

const EXISTING_ITEM = {
  id: "000000c1-0000-4000-8000-0000000000c1",
  vault_id: "000000c0-0000-4000-8000-0000000000c0",
  title: "Deep Learning for Vision",
  authors: ["ada lovelace", "alan turing"],
  year: 2019,
  publication_type: "book",
  pdf_url: null,
  version: 1,
};

function makePatchEvent(body) {
  return {
    httpMethod: "PATCH",
    path: "/api/v1/vaults/000000c0-0000-4000-8000-0000000000c0/items/000000c1-0000-4000-8000-0000000000c1",
    headers: {
      origin: "https://refhub.io",
      authorization: "Bearer rhk_test_secret",
      "content-type": "application/json",
    },
    queryStringParameters: null,
    body: JSON.stringify(body),
    isBase64Encoded: false,
  };
}

/** Builds the mock supabase client + a spy for the rollup RPC. */
function makeSupabaseWithRpc({ existingItem = EXISTING_ITEM, refreshedItem, rpcError = null } = {}) {
  const supabase = makeCapturingSupabaseMulti(
    {
      vaults: [{ data: VAULT, error: null }],
      vault_shares: [{ data: null, error: null }],
      vault_publications: [
        { data: existingItem, error: null }, // existingResult read
        { data: refreshedItem ?? existingItem, error: null }, // refreshed read
      ],
    },
    ["vault_publications"],
  ).supabase;

  const rpc = vi.fn().mockResolvedValue({ data: null, error: rpcError });
  supabase.rpc = rpc;

  return { supabase, rpc };
}

describe("PATCH /vaults/:vaultId/items/:itemId — bibliographic rollup", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "http://localhost";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
    process.env.REFHUB_API_KEY_PEPPER = "test";
    process.env.REFHUB_API_AUDIT_DISABLED = "true";
    process.env.REFHUB_API_MAX_BODY_BYTES = String(50 * 1024 * 1024);
    process.env.GOOGLE_DRIVE_MAX_UPLOAD_BYTES = String(25 * 1024 * 1024);
    vi.mocked(authenticateApiKey).mockReset();
  });

  it("calls the rollup RPC with only the fields the caller sent, no defaults", async () => {
    const { supabase, rpc } = makeSupabaseWithRpc({
      refreshedItem: { ...EXISTING_ITEM, pdf_url: "https://drive.example/view", version: 2 },
    });
    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase,
      principal: makeApiKeyPrincipal({ scopes: ["vaults:write"], userId: "user-test" }),
    });

    const res = await handler(makePatchEvent({ pdf_url: "https://drive.example/view" }));

    expect(res.statusCode).toBe(200);
    expect(rpc).toHaveBeenCalledWith("update_vault_publication_with_rollup", {
      p_vault_publication_id: "000000c1-0000-4000-8000-0000000000c1",
      p_vault_id: "000000c0-0000-4000-8000-0000000000c0",
      p_patch: { pdf_url: "https://drive.example/view" },
      p_actor_user_id: "user-test",
    });
    const body = parseBody(res);
    expect(body.data.pdf_url).toBe("https://drive.example/view");
  });

  it("answers 403 when the database refuses the update (42501, under RLS)", async () => {
    const { supabase } = makeSupabaseWithRpc({ rpcError: { code: "42501", message: "you can't edit this paper" } });
    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase,
      principal: makeApiKeyPrincipal({ scopes: ["vaults:write"], userId: "user-test" }),
    });

    const res = await handler(makePatchEvent({ title: "New Title" }));

    expect(res.statusCode).toBe(403);
    expect(parseBody(res).error.code).toBe("insufficient_vault_access");
  });

  it("still applies fields the caller explicitly sends, via the RPC patch", async () => {
    const { supabase, rpc } = makeSupabaseWithRpc({
      refreshedItem: { ...EXISTING_ITEM, title: "New Title", version: 2 },
    });
    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase,
      principal: makeApiKeyPrincipal({ scopes: ["vaults:write"], userId: "user-test" }),
    });

    const res = await handler(makePatchEvent({ title: "New Title" }));

    expect(res.statusCode).toBe(200);
    expect(rpc).toHaveBeenCalledWith(
      "update_vault_publication_with_rollup",
      expect.objectContaining({ p_patch: { title: "New Title" } }),
    );
  });

  it("a PATCH of only tag_ids sets the tags with set_paper_tags (one transaction), not the rollup", async () => {
    const { supabase, rpc } = makeSupabaseWithRpc();
    supabase.actsAsUser = true;
    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase,
      principal: makeApiKeyPrincipal({ scopes: ["vaults:write"], userId: "user-test" }),
    });

    const res = await handler(makePatchEvent({ tag_ids: [] }));

    expect(res.statusCode).toBe(200);
    expect(rpc.mock.calls).toEqual([["set_paper_tags", { p_vault_publication_id: "000000c1-0000-4000-8000-0000000000c1", p_tag_ids: [] }]]);
  });

  it("without the server acting as the user, a PATCH with tag_ids answers 503 before writing anything", async () => {
    const { supabase, rpc } = makeSupabaseWithRpc();
    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase,
      principal: makeApiKeyPrincipal({ scopes: ["vaults:write"], userId: "user-test" }),
    });

    const res = await handler(makePatchEvent({ title: "New Title", tag_ids: [] }));

    expect([res.statusCode, parseBody(res).error.code]).toEqual([503, "writes_unavailable"]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("calls the RPC for a notes-only PATCH (notes is vault-local but still updates the target row)", async () => {
    const { supabase, rpc } = makeSupabaseWithRpc({
      refreshedItem: { ...EXISTING_ITEM, notes: "updated notes", version: 2 },
    });
    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase,
      principal: makeApiKeyPrincipal({ scopes: ["vaults:write"], userId: "user-test" }),
    });

    const res = await handler(makePatchEvent({ notes: "updated notes" }));

    // notes IS one of PUBLICATION_FIELDS, so pickPublicationFieldsForUpdate includes it and
    // the RPC is called — the SQL function applies it to the target row only and skips the
    // canonical/sibling rollup itself (no other bibliographic field is present in the patch).
    expect(res.statusCode).toBe(200);
    expect(rpc).toHaveBeenCalledWith("update_vault_publication_with_rollup", {
      p_vault_publication_id: "000000c1-0000-4000-8000-0000000000c1",
      p_vault_id: "000000c0-0000-4000-8000-0000000000c0",
      p_patch: { notes: "updated notes" },
      p_actor_user_id: "user-test",
    });
  });

  it("returns a structured 502 and does not report success when the rollup RPC fails", async () => {
    const { supabase, rpc } = makeSupabaseWithRpc({
      rpcError: { message: "constraint violation applying patch", code: "23514" },
    });
    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase,
      principal: makeApiKeyPrincipal({ scopes: ["vaults:write"], userId: "user-test" }),
    });

    const res = await handler(makePatchEvent({ doi: "10.1/new" }));

    expect(res.statusCode).toBe(502);
    const body = parseBody(res);
    expect(body.error.code).toBe("publication_rollup_failed");
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("maps the RPC's own not-found race (P0002) to 404 item_not_found, not a generic 502", async () => {
    const { supabase, rpc } = makeSupabaseWithRpc({
      rpcError: { message: "vault publication 000000c1-0000-4000-8000-0000000000c1 not found in vault 000000c0-0000-4000-8000-0000000000c0", code: "P0002" },
    });
    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase,
      principal: makeApiKeyPrincipal({ scopes: ["vaults:write"], userId: "user-test" }),
    });

    const res = await handler(makePatchEvent({ doi: "10.1/new" }));

    expect(res.statusCode).toBe(404);
    const body = parseBody(res);
    expect(body.error.code).toBe("item_not_found");
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("PATCH /vaults/:vaultId/items/:itemId — section/featured fields (#196)", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "http://localhost";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
    process.env.REFHUB_API_KEY_PEPPER = "test";
    process.env.REFHUB_API_AUDIT_DISABLED = "true";
    process.env.REFHUB_API_MAX_BODY_BYTES = String(50 * 1024 * 1024);
    process.env.GOOGLE_DRIVE_MAX_UPLOAD_BYTES = String(25 * 1024 * 1024);
    vi.mocked(authenticateApiKey).mockReset();
  });

  it("owner can set featured/featured_note; no rollup RPC call for vault-local-only fields", async () => {
    const capture = makeCapturingSupabaseMulti(
      {
        // resolveVaultAccess is called twice: the route's own editor-level
        // check, then this handler's second, owner-level check gating the
        // section/featured patch specifically.
        vaults: [{ data: VAULT, error: null }, { data: VAULT, error: null }],
        vault_shares: [{ data: null, error: null }],
        vault_publications: [
          { data: EXISTING_ITEM, error: null }, // existingResult read
          { data: null, error: null }, // section/featured direct update
          { data: { ...EXISTING_ITEM, featured: true, featured_note: "great paper" }, error: null }, // refreshed read
        ],
      },
      ["vault_publications"],
    );
    const rpcSpy = vi.fn().mockResolvedValue({ data: null, error: null });
    capture.supabase.rpc = rpcSpy;

    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase: capture.supabase,
      principal: makeApiKeyPrincipal({ scopes: ["vaults:write"], userId: "user-test" }),
    });

    const res = await handler(makePatchEvent({ featured: true, featured_note: "great paper" }));

    expect(res.statusCode).toBe(200);
    expect(rpcSpy).not.toHaveBeenCalled();
    expect(capture.captured.vault_publications.updates).toHaveLength(1);
    expect(capture.captured.vault_publications.updates[0]).toEqual({ featured: true, featured_note: "great paper" });
    expect(parseBody(res).data.featured).toBe(true);
  });

  it("rejects a non-owner (editor share) trying to set featured", async () => {
    const supabase = makeCapturingSupabaseMulti(
      {
        // Editor share passes the route's own editor-level check (1st call);
        // the same share fetch happens again for the owner-level check
        // (2nd call), which then correctly fails since editor < owner.
        vaults: [{ data: VAULT, error: null }, { data: VAULT, error: null }],
        vault_shares: [{ data: { role: "editor" }, error: null }, { data: { role: "editor" }, error: null }],
        vault_publications: [{ data: EXISTING_ITEM, error: null }],
      },
      ["vault_publications"],
    ).supabase;

    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase,
      // Not the vault owner (VAULT.user_id is "user-test") — an editor collaborator instead.
      principal: makeApiKeyPrincipal({ scopes: ["vaults:write"], userId: "editor-user" }),
    });

    const res = await handler(makePatchEvent({ featured: true }));

    expect(res.statusCode).toBe(403);
    const body = parseBody(res);
    expect(body.error.code).toBe("insufficient_vault_access");
    expect(body.error.message).toBe("Only the vault owner can change section/featured state");
  });

  it("rejects section_id that doesn't belong to this vault with 400", async () => {
    const supabase = makeCapturingSupabaseMulti(
      {
        vaults: [{ data: VAULT, error: null }, { data: VAULT, error: null }],
        vault_shares: [{ data: null, error: null }],
        vault_publications: [{ data: EXISTING_ITEM, error: null }],
        vault_sections: [{ data: null, error: null }], // section lookup misses
      },
      ["vault_publications"],
    ).supabase;

    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase,
      principal: makeApiKeyPrincipal({ scopes: ["vaults:write"], userId: "user-test" }),
    });

    const res = await handler(makePatchEvent({ section_id: "not-in-this-vault" }));

    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_body");
  });

  it("rejects a malformed section_id (invalid UUID syntax) with 400, not a raw DB 500", async () => {
    const supabase = makeCapturingSupabaseMulti(
      {
        vaults: [{ data: VAULT, error: null }, { data: VAULT, error: null }],
        vault_shares: [{ data: null, error: null }],
        vault_publications: [{ data: EXISTING_ITEM, error: null }],
        // Postgres rejects "" (and other non-UUID strings) as an invalid_text_representation
        // error (22P02) before any row lookup happens.
        vault_sections: [{ data: null, error: { code: "22P02", message: "invalid input syntax for type uuid" } }],
      },
      ["vault_publications"],
    ).supabase;

    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase,
      principal: makeApiKeyPrincipal({ scopes: ["vaults:write"], userId: "user-test" }),
    });

    const res = await handler(makePatchEvent({ section_id: "" }));

    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_body");
  });

  it("applies both a rollup field and a section field from the same PATCH", async () => {
    const capture = makeCapturingSupabaseMulti(
      {
        vaults: [{ data: VAULT, error: null }, { data: VAULT, error: null }],
        vault_shares: [{ data: null, error: null }],
        vault_publications: [
          { data: EXISTING_ITEM, error: null },
          { data: null, error: null },
          { data: { ...EXISTING_ITEM, title: "New Title", featured: true }, error: null },
        ],
      },
      ["vault_publications"],
    );
    const rpcSpy = vi.fn().mockResolvedValue({ data: null, error: null });
    capture.supabase.rpc = rpcSpy;

    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase: capture.supabase,
      principal: makeApiKeyPrincipal({ scopes: ["vaults:write"], userId: "user-test" }),
    });

    const res = await handler(makePatchEvent({ title: "New Title", featured: true }));

    expect(res.statusCode).toBe(200);
    expect(rpcSpy).toHaveBeenCalledWith(
      "update_vault_publication_with_rollup",
      expect.objectContaining({ p_patch: { title: "New Title" } }),
    );
    expect(capture.captured.vault_publications.updates[0]).toEqual({ featured: true });
  });
});

describe("audit entries for calls made inside the API (the MCP server)", () => {
  it("carry the caller's note (via, client, tool), never overwrite the route, and keep the original client's IP and user agent", async () => {
    const before = process.env.REFHUB_API_AUDIT_DISABLED;
    process.env.REFHUB_API_AUDIT_DISABLED = "false";
    try {
    const capture = makeCapturingSupabaseMulti(
      {
        vaults: [{ data: VAULT, error: null }],
        vault_shares: [{ data: null, error: null }],
        vault_publications: [{ data: EXISTING_ITEM, error: null }],
      },
      ["api_request_audit_logs"],
    );
    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase: capture.supabase,
      principal: makeApiKeyPrincipal({ scopes: ["vaults:read"], userId: "user-test" }),
    });
    const event = {
      httpMethod: "GET",
      path: "/api/v1/vaults/000000c0-0000-4000-8000-0000000000c0/items/000000c1-0000-4000-8000-0000000000c1",
      headers: { authorization: "Bearer rhk_test_secret", "x-nf-client-connection-ip": "203.0.113.7", "user-agent": "claude-desktop/1.2" },
      queryStringParameters: null, body: null, isBase64Encoded: false,
    };
    await handler(event, { auditMetadata: { via: "mcp", client: "claude-desktop/1.2", tool: "get_paper", route: "/spoofed" } });
    const [entry] = capture.captured.api_request_audit_logs.inserts;
    expect(entry.metadata).toEqual({ via: "mcp", client: "claude-desktop/1.2", tool: "get_paper", route: event.path });
    expect(entry.ip_address).toBe("203.0.113.7");
    expect(entry.user_agent).toBe("claude-desktop/1.2");
    } finally {
      process.env.REFHUB_API_AUDIT_DISABLED = before;
    }
  });
});
