// Ids are uuids, as real ones are: the routes these tests reach check them (#101). key-1 = 000000d0…, v1 = 000000d1…, v2 = 000000d2…, v9 = 000000d3….
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/auth.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    authenticateManagementUser: vi.fn(),
  };
});

import { authenticateManagementUser } from "../src/auth.js";
import { handler } from "../src/handler.js";
import { makeManagementPrincipal } from "./helpers.js";

const API_KEY_ROW = {
  id: "000000d0-0000-4000-8000-0000000000d0",
  owner_user_id: "user-test",
  label: "agent key",
  description: null,
  key_prefix: "rhk_testprefix",
  scopes: ["vaults:read"],
  expires_at: null,
  revoked_at: null,
  last_used_at: null,
  created_at: "2026-08-22T06:00:00.000Z",
  api_key_vaults: [],
};

function makeKeyEvent(method, path = "/api/v1/keys/000000d0-0000-4000-8000-0000000000d0", headers = { authorization: "Bearer session-jwt" }) {
  return {
    httpMethod: method,
    path,
    headers,
    queryStringParameters: null,
    body: null,
    isBase64Encoded: false,
  };
}

function makeApiKeySupabase(results) {
  const calls = [];
  const cursors = {};

  function makeChain(result) {
    const chain = new Proxy(
      {},
      {
        get(_, prop) {
          if (prop === "then") return (fn) => Promise.resolve(result).then(fn);
          if (prop === "catch") return (fn) => Promise.resolve(result).catch(fn);
          if (prop === "finally") return (fn) => Promise.resolve(result).finally(fn);
          if (prop === "maybeSingle") return () => Promise.resolve(result);
          if (prop === "single") return () => Promise.resolve(result);
          return (...args) => {
            calls.push({ method: prop, args });
            return chain;
          };
        },
      },
    );
    return chain;
  }

  return {
    calls,
    supabase: {
      from(table) {
        calls.push({ method: "from", args: [table] });
        const queue = results[table] ?? [];
        const idx = cursors[table] ?? 0;
        cursors[table] = idx + 1;
        return makeChain(queue[idx] ?? { data: null, error: null });
      },
      rpc: vi.fn().mockResolvedValue({ data: [{ allowed: true, retry_after_seconds: 0 }], error: null }),
      auth: { getUser: vi.fn() },
    },
  };
}

describe("management API key routes", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "http://localhost";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
    process.env.REFHUB_API_KEY_PEPPER = "test";
    process.env.REFHUB_API_AUDIT_DISABLED = "true";
    vi.mocked(authenticateManagementUser).mockReset();
  });

  it("refuses to create a key without vaults:read, before writing anything", async () => {
    const { supabase, calls } = makeApiKeySupabase({});
    vi.mocked(authenticateManagementUser).mockResolvedValue({ supabase, principal: makeManagementPrincipal() });

    for (const scopes of [["vaults:write"], ["vaults:export", "vaults:admin"]]) {
      const res = await handler({ ...makeKeyEvent("POST", "/api/v1/keys"), body: JSON.stringify({ label: "no read", scopes }) });
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).error).toMatchObject({ code: "invalid_scopes", message: "Every API key needs the vaults:read scope" });
    }
    expect(calls.filter((c) => c.method === "insert")).toEqual([]);
  });

  it("still creates a key whose scopes include vaults:read", async () => {
    const { supabase, calls } = makeApiKeySupabase({ api_keys: [{ data: { id: "000000d0-0000-4000-8000-0000000000d0" }, error: null }, { data: { ...API_KEY_ROW, scopes: ["vaults:read", "vaults:write"] }, error: null }] });
    vi.mocked(authenticateManagementUser).mockResolvedValue({ supabase, principal: makeManagementPrincipal() });

    const res = await handler({ ...makeKeyEvent("POST", "/api/v1/keys"), body: JSON.stringify({ label: "read and write", scopes: ["vaults:write", "vaults:read"] }) });

    expect(res.statusCode).toBe(201);
    expect(calls.find((c) => c.method === "insert").args[0]).toMatchObject({ scopes: ["vaults:write", "vaults:read"] });
  });

  it("hard-deletes an owned API key on DELETE /keys/:keyId", async () => {
    const { supabase, calls } = makeApiKeySupabase({
      api_keys: [
        { data: API_KEY_ROW, error: null },
        { data: null, error: null, count: 1 },
      ],
    });
    vi.mocked(authenticateManagementUser).mockResolvedValue({
      supabase,
      principal: makeManagementPrincipal({ userId: "user-test" }),
    });

    const res = await handler(makeKeyEvent("DELETE"));

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).data).toEqual({ id: "000000d0-0000-4000-8000-0000000000d0" });
    expect(calls).toContainEqual({ method: "delete", args: [{ count: "exact" }] });
    expect(calls).toContainEqual({ method: "eq", args: ["owner_user_id", "user-test"] });
    expect(calls.some((call) => call.method === "update")).toBe(false);
  });

  it("keeps POST /keys/:keyId/revoke as a soft revoke", async () => {
    const revokedRow = { ...API_KEY_ROW, revoked_at: "2026-08-22T06:10:00.000Z" };
    const { supabase, calls } = makeApiKeySupabase({
      api_keys: [
        { data: API_KEY_ROW, error: null },
        { data: null, error: null },
        { data: revokedRow, error: null },
      ],
    });
    vi.mocked(authenticateManagementUser).mockResolvedValue({
      supabase,
      principal: makeManagementPrincipal({ userId: "user-test" }),
    });

    const res = await handler(makeKeyEvent("POST", "/api/v1/keys/000000d0-0000-4000-8000-0000000000d0/revoke"));

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).data.revoked_at).toBe(revokedRow.revoked_at);
    expect(calls.some((call) => call.method === "update" && call.args[0].revoked_at)).toBe(true);
    expect(calls.some((call) => call.method === "delete")).toBe(false);
  });

  it("returns 404 when deleting a key not owned by the user", async () => {
    const { supabase, calls } = makeApiKeySupabase({
      api_keys: [{ data: null, error: null }],
    });
    vi.mocked(authenticateManagementUser).mockResolvedValue({
      supabase,
      principal: makeManagementPrincipal({ userId: "user-test" }),
    });

    const res = await handler(makeKeyEvent("DELETE"));

    expect(res.statusCode).toBe(404);
    expect(JSON.parse(res.body).error.code).toBe("api_key_not_found");
    expect(calls.some((call) => call.method === "delete")).toBe(false);
  });

  it("rejects RefHub API keys on management delete routes", async () => {
    const res = await handler(makeKeyEvent("DELETE", "/api/v1/keys/000000d0-0000-4000-8000-0000000000d0", {
      authorization: "Bearer rhk_testprefix_secret",
    }));

    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body).error.code).toBe("refhub_api_key_not_supported");
    expect(authenticateManagementUser).not.toHaveBeenCalled();
  });
});

describe("PATCH /keys/:keyId (refhub-io/.netlify#101)", () => {
  beforeEach(() => {
    vi.mocked(authenticateManagementUser).mockReset();
  });
  const patch = (body) => handler({ ...makeKeyEvent("PATCH"), body: JSON.stringify(body) });

  it("renames a key and changes its description", async () => {
    const renamed = { ...API_KEY_ROW, label: "claude agent", description: "for the paper drafter" };
    const { supabase, calls } = makeApiKeySupabase({ api_keys: [{ data: API_KEY_ROW, error: null }, { data: null, error: null }, { data: renamed, error: null }] });
    vi.mocked(authenticateManagementUser).mockResolvedValue({ supabase, principal: makeManagementPrincipal({ userId: "user-test" }) });
    const res = await patch({ label: "  claude agent ", description: "for the paper drafter" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).data).toMatchObject({ label: "claude agent", description: "for the paper drafter" });
    expect(calls.find((c) => c.method === "update").args[0]).toEqual({ label: "claude agent", description: "for the paper drafter" });
    expect(calls).toContainEqual({ method: "eq", args: ["owner_user_id", "user-test"] });
  });

  it("never changes scopes, expiry or vault limits: those need a new key", async () => {
    for (const body of [{ scopes: ["vaults:read", "vaults:admin"] }, { expires_at: "2030-01-01T00:00:00Z" }, { vault_ids: ["000000d1-0000-4000-8000-0000000000d1"] }, { label: "x", scopes: ["vaults:write", "vaults:read"] }]) {
      const { supabase, calls } = makeApiKeySupabase({ api_keys: [{ data: API_KEY_ROW, error: null }] });
      vi.mocked(authenticateManagementUser).mockResolvedValue({ supabase, principal: makeManagementPrincipal({ userId: "user-test" }) });
      const res = await patch(body);
      expect(res.statusCode).toBe(400);
      const { error } = JSON.parse(res.body);
      expect(error.code).toBe("immutable_field");
      expect(error.message).toMatch(/new key/);
      expect(error.details.fields.length).toBeGreaterThan(0);
      expect(calls.some((c) => c.method === "update")).toBe(false);
    }
  });

  it("accepts the key's own read-only fields sent back, without applying them", async () => {
    const { supabase, calls } = makeApiKeySupabase({ api_keys: [{ data: API_KEY_ROW, error: null }, { data: null, error: null }, { data: { ...API_KEY_ROW, label: "new" }, error: null }] });
    vi.mocked(authenticateManagementUser).mockResolvedValue({ supabase, principal: makeManagementPrincipal({ userId: "user-test" }) });
    const res = await patch({ id: "000000d0-0000-4000-8000-0000000000d0", key_prefix: "rhk_testprefix", created_at: "2026-08-22T06:00:00.000Z", last_used_at: null, revoked_at: null, label: "new" });
    expect(res.statusCode).toBe(200);
    expect(calls.find((c) => c.method === "update").args[0]).toEqual({ label: "new" });
  });

  it("takes a fetched key sent back whole: unchanged scopes, expiry and vault limits are fine", async () => {
    const limited = { ...API_KEY_ROW, expires_at: "2027-01-01T00:00:00.000Z", api_key_vaults: [{ vault_id: "000000d2-0000-4000-8000-0000000000d2" }, { vault_id: "000000d1-0000-4000-8000-0000000000d1" }] };
    const { supabase, calls } = makeApiKeySupabase({ api_keys: [{ data: limited, error: null }, { data: null, error: null }, { data: { ...limited, label: "renamed" }, error: null }] });
    vi.mocked(authenticateManagementUser).mockResolvedValue({ supabase, principal: makeManagementPrincipal({ userId: "user-test" }) });
    const fetched = { id: "000000d0-0000-4000-8000-0000000000d0", owner_user_id: "user-test", created_by: "user-test", label: "renamed", description: null, key_prefix: "rhk_testprefix", scopes: ["vaults:read"], expires_at: "2027-01-01T00:00:00Z", revoked_at: null, last_used_at: null, created_at: "2026-08-22T06:00:00.000Z", vault_ids: ["000000d1-0000-4000-8000-0000000000d1", "000000d2-0000-4000-8000-0000000000d2"] };
    const res = await patch(fetched);
    expect(res.statusCode).toBe(200);
    expect(calls.find((c) => c.method === "update").args[0]).toEqual({ label: "renamed", description: null });
  });

  it("refuses a changed vault limit even when the rest is the fetched key", async () => {
    const { supabase } = makeApiKeySupabase({ api_keys: [{ data: API_KEY_ROW, error: null }] });
    vi.mocked(authenticateManagementUser).mockResolvedValue({ supabase, principal: makeManagementPrincipal({ userId: "user-test" }) });
    const res = await patch({ label: "x", scopes: ["vaults:read"], vault_ids: ["000000d3-0000-4000-8000-0000000000d3"] });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toMatchObject({ code: "immutable_field", details: { fields: [{ field: "body.vault_ids" }] } });
  });

  it("refuses a blank label, and a body that changes nothing", async () => {
    for (const [body, code] of [[{ label: "  " }, "invalid_label"], [{}, "invalid_body"], [{ description: 5 }, "invalid_description"]]) {
      const { supabase } = makeApiKeySupabase({ api_keys: [{ data: API_KEY_ROW, error: null }] });
      vi.mocked(authenticateManagementUser).mockResolvedValue({ supabase, principal: makeManagementPrincipal({ userId: "user-test" }) });
      const res = await patch(body);
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).error.code).toBe(code);
    }
  });

  it("answers 404 for a key that isn't yours", async () => {
    const { supabase } = makeApiKeySupabase({ api_keys: [{ data: null, error: null }] });
    vi.mocked(authenticateManagementUser).mockResolvedValue({ supabase, principal: makeManagementPrincipal({ userId: "user-test" }) });
    expect((await patch({ label: "x" })).statusCode).toBe(404);
  });
});
