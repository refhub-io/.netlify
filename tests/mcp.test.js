// The MCP endpoint (refhub-io/.netlify#102): POST /mcp, stateless, a refhub API key as Bearer. Tools are
// listed by the key's scopes; a call runs through the API's handler as the key, so its checks apply.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/auth.js", async (importOriginal) => ({ ...(await importOriginal()), authenticateApiKey: vi.fn() }));
vi.mock("../src/handler.js", () => ({ handler: vi.fn() }));

const { authenticateApiKey } = await import("../src/auth.js");
const { handler } = await import("../src/handler.js");
const mcp = (await import("../functions/mcp.mjs")).default;

const V = "00000001-0000-4000-8000-000000000001";
const OTHER = "00000002-0000-4000-8000-000000000002";
const ALL = ["vaults:read", "vaults:write", "vaults:export", "vaults:admin"];
const principal = (scopes, restricted = null) => ({ authType: "api_key", keyId: "k", userId: "u", label: "l", scopes: new Set(scopes), restrictedVaultIds: restricted });

let id = 0;
async function rpc(method, params = {}, { key = "rhk_test", url = "https://api.test/mcp", agent = "test-client/1.0" } = {}) {
  id += 1;
  const res = await mcp(new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(key ? { authorization: `Bearer ${key}` } : {}), "user-agent": agent },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  }), {});
  const text = await res.text();
  return { res, body: text ? JSON.parse(text) : null };
}

beforeEach(() => {
  vi.mocked(authenticateApiKey).mockReset();
  vi.mocked(handler).mockReset();
  vi.mocked(authenticateApiKey).mockResolvedValue({ supabase: {}, principal: principal(ALL) });
});

describe("POST /mcp", () => {
  it("without a key: 401 with WWW-Authenticate: Bearer", async () => {
    vi.mocked(authenticateApiKey).mockResolvedValue({ error: "missing_api_key" });
    const { res } = await rpc("tools/list", {}, { key: null });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
  });

  it("GET and DELETE are not served (stateless): 405", async () => {
    for (const method of ["GET", "DELETE"]) {
      const res = await mcp(new Request("https://api.test/mcp", { method, headers: { authorization: "Bearer rhk_test" } }), {});
      expect(res.status, method).toBe(405);
    }
  });

  it("initialize: refhub, with the guardrails as instructions", async () => {
    const { body } = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(body.result.serverInfo.name).toBe("refhub");
    expect(body.result.instructions).toMatch(/never infer a vault id from a vault's name/);
    expect(body.result.instructions).toMatch(/confirm: true/);
  });

  it("tools/list follows the key's scopes; ?tools=read serves only read tools", async () => {
    expect((await rpc("tools/list")).body.result.tools).toHaveLength(34);
    vi.mocked(authenticateApiKey).mockResolvedValue({ supabase: {}, principal: principal(["vaults:read"]) });
    const read = (await rpc("tools/list")).body.result.tools;
    expect(read.length).toBeGreaterThan(10);
    expect(read.every((t) => t.annotations.readOnlyHint === true)).toBe(true);
    vi.mocked(authenticateApiKey).mockResolvedValue({ supabase: {}, principal: principal(ALL) });
    const only = (await rpc("tools/list", {}, { url: "https://api.test/mcp?tools=read" })).body.result.tools;
    expect(only.every((t) => t.annotations.readOnlyHint === true)).toBe(true);
    const remove = (await rpc("tools/list")).body.result.tools.find((t) => t.name === "remove_papers");
    expect(remove.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(remove.inputSchema.properties).toHaveProperty("confirm");
  });

  it("tools/call runs through the API's handler as the key, noting MCP and the client in the audit", async () => {
    vi.mocked(handler).mockResolvedValue({ statusCode: 200, headers: {}, body: JSON.stringify({ data: [{ id: V, name: "maps", item_count: 2, permission: "owner", visibility: "private" }], meta: {} }) });
    const { body } = await rpc("tools/call", { name: "list_vaults", arguments: {} });
    expect(body.result.isError).toBeFalsy();
    expect(body.result.structuredContent.vaults[0]).toMatchObject({ id: V, name: "maps" });
    expect(JSON.parse(body.result.content[0].text)).toEqual(body.result.structuredContent);
    const [event, options] = vi.mocked(handler).mock.calls[0];
    expect(event.headers.authorization).toBe("Bearer rhk_test");
    expect(options.auditMetadata).toMatchObject({ via: "mcp", client: "test-client/1.0", tool: "list_vaults" });
  });

  it("a tool the key's scopes hide is an error result (missing_scope), not a protocol failure", async () => {
    vi.mocked(authenticateApiKey).mockResolvedValue({ supabase: {}, principal: principal(["vaults:read"]) });
    const { res, body } = await rpc("tools/call", { name: "add_papers", arguments: { vault_id: V, dois: ["10.1/x"] } });
    expect(res.status).toBe(200);
    expect(body.result.isError).toBe(true);
    expect(body.result.structuredContent.error).toBe("missing_scope");
    expect(handler).not.toHaveBeenCalled();
  });

  it("a vault-limited key on another vault gets the API's vault_not_allowed as an error result", async () => {
    vi.mocked(authenticateApiKey).mockResolvedValue({ supabase: {}, principal: principal(ALL, new Set([V])) });
    vi.mocked(handler).mockResolvedValue({ statusCode: 403, headers: {}, body: JSON.stringify({ error: { code: "vault_not_allowed", message: "This API key is not allowed to access this vault" } }) });
    const { body } = await rpc("tools/call", { name: "list_tags", arguments: { vault_id: OTHER } });
    expect(body.result.isError).toBe(true);
    expect(body.result.structuredContent).toEqual({ error: "vault_not_allowed", message: "This API key is not allowed to access this vault" });
  });

  it("a destructive call without confirm is refused before anything runs", async () => {
    const { body } = await rpc("tools/call", { name: "remove_papers", arguments: { vault_id: V, item_ids: [V] } });
    expect(body.result.isError).toBe(true);
    expect(body.result.structuredContent.error).toBe("confirm_required");
    expect(handler).not.toHaveBeenCalled();
  });
});
