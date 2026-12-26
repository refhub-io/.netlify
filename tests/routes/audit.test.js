import { describe, it, expect } from "vitest";
import { handleListVaultAudit, handleListGlobalAudit } from "../../src/routes/audit.js";
import {
  makeMockSupabase,
  makeMockSupabaseMulti,
  makeApiKeyPrincipal,
  makeManagementPrincipal,
  makeContext,
  makeEvent,
  makeMockVault,
  parseBody,
} from "../helpers.js";
import { expectRouteOutput } from "../helpers/output.js";

const CTX = makeContext();

// ─── handleListVaultAudit ────────────────────────────────────────────────────

describe("handleListVaultAudit", () => {
  it("returns 403 when user is not vault owner", async () => {
    // Vault owned by a different user
    const vault = { ...makeMockVault(), user_id: "other-user" };
    const supabase = makeMockSupabase({
      vaults: { data: vault, error: null },
      vault_shares: { data: null, error: null },
    });
    const principal = makeApiKeyPrincipal(); // user_id = 'user-test'

    const res = await handleListVaultAudit(supabase, principal, CTX, vault.id, makeEvent());

    expect(res.statusCode).toBe(403);
  });

  it("returns 404 when vault not found", async () => {
    const supabase = makeMockSupabase({ vaults: { data: null, error: null } });
    const principal = makeApiKeyPrincipal();

    const res = await handleListVaultAudit(supabase, principal, CTX, "missing", makeEvent());

    expect(res.statusCode).toBe(404);
  });

  it("returns 200 with audit log entries", async () => {
    const vault = makeMockVault();
    const logs = [
      { id: "log1", method: "GET", path: "/api/v1/vaults/v1/items", response_status: 200 },
    ];
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      api_request_audit_logs: [{ data: logs, error: null, count: 1 }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleListVaultAudit(supabase, principal, CTX, vault.id, makeEvent());

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListVaultAudit", res);
    const body = parseBody(res);
    expect(body.data).toHaveLength(1);
    expect(body.meta.total).toBe(1);
    expect(body.meta.vault_id).toBe(vault.id);
  });

  it("returns 200 with empty array when no logs", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      api_request_audit_logs: [{ data: [], error: null, count: 0 }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleListVaultAudit(supabase, principal, CTX, vault.id, makeEvent());

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListVaultAudit", res);
    expect(parseBody(res).data).toEqual([]);
  });

  it("respects pagination params", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      api_request_audit_logs: [{ data: [], error: null, count: 50 }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ query: { page: "2", limit: "10", since: "2026-01-01T00:00:00Z", until: "2026-01-31T00:00:00Z" } });

    const res = await handleListVaultAudit(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListVaultAudit", res);
    const body = parseBody(res);
    expect(body.meta.page).toBe(2);
    expect(body.meta.per_page).toBe(10);
    expect(body.meta.total).toBe(50);
  });
});

// ─── handleListGlobalAudit ───────────────────────────────────────────────────

describe("handleListGlobalAudit", () => {
  it("returns 200 with audit entries for the management user", async () => {
    const logs = [
      { id: "log1", method: "POST", path: "/api/v1/vaults/v1/items", response_status: 201 },
    ];
    const supabase = makeMockSupabase({
      api_request_audit_logs: { data: logs, error: null, count: 1 },
    });
    const principal = makeManagementPrincipal();

    const res = await handleListGlobalAudit(supabase, principal, CTX, makeEvent());

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListGlobalAudit", res);
    const body = parseBody(res);
    expect(body.data).toHaveLength(1);
  });

  it("returns 200 with empty array when no logs", async () => {
    const supabase = makeMockSupabase({
      api_request_audit_logs: { data: [], error: null, count: 0 },
    });
    const principal = makeManagementPrincipal();

    const res = await handleListGlobalAudit(supabase, principal, CTX, makeEvent());

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListGlobalAudit", res);
    expect(parseBody(res).data).toEqual([]);
  });

  it("passes vault_id filter when provided", async () => {
    const supabase = makeMockSupabase({
      api_request_audit_logs: { data: [], error: null, count: 0 },
    });
    const principal = makeManagementPrincipal();
    const event = makeEvent({ query: { vault_id: "v1" } });

    const res = await handleListGlobalAudit(supabase, principal, CTX, event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListGlobalAudit", res);
  });
});

// refhub.io#271: one API key's requests, for the key panel.
describe("handleListGlobalAudit key filter", () => {
  function recordingSupabase(result) {
    const calls = [];
    const proxy = new Proxy({}, {
      get(_, prop) {
        if (prop === "then") return (fn) => Promise.resolve(result).then(fn);
        return (...args) => { calls.push({ method: prop, args }); return proxy; };
      },
    });
    return { supabase: { from: (table) => { calls.push({ method: "from", args: [table] }); return proxy; } }, calls };
  }
  const KEY = "3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b";

  it("narrows the user's own log to one key", async () => {
    const { supabase, calls } = recordingSupabase({ data: [{ id: "log1", api_key_id: KEY }], error: null, count: 1 });
    const principal = makeManagementPrincipal();

    const res = await handleListGlobalAudit(supabase, principal, CTX, makeEvent({ query: { key_id: KEY, per_page: "10" } }));

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListGlobalAudit", res);
    expect(calls).toContainEqual({ method: "eq", args: ["owner_user_id", principal.userId] });
    expect(calls).toContainEqual({ method: "eq", args: ["api_key_id", KEY] });
    expect(parseBody(res).meta.per_page).toBe(10);
  });

  it("refuses a key_id that isn't a UUID, without querying", async () => {
    const { supabase, calls } = recordingSupabase({ data: [], error: null, count: 0 });

    const res = await handleListGlobalAudit(supabase, makeManagementPrincipal(), CTX, makeEvent({ query: { key_id: "not-a-key" } }));

    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_query");
    expect(calls).toEqual([]);
  });
});
