// MCP resources and prompts (#159): vaults and papers to attach, and task prompts, read as the key
// through the same tools as tools/call, so its scopes and vault limits apply.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/auth.js", async (importOriginal) => ({ ...(await importOriginal()), authenticateApiKey: vi.fn() }));
vi.mock("../src/handler.js", () => ({ handler: vi.fn() }));

const { authenticateApiKey } = await import("../src/auth.js");
const { handler } = await import("../src/handler.js");
const mcp = (await import("../functions/mcp.mjs")).default;

const V = "00000001-0000-4000-8000-000000000001";
const W2 = "00000003-0000-4000-8000-000000000003";
const OTHER = "00000002-0000-4000-8000-000000000002";
const P = "00000009-0000-4000-8000-000000000009";
const ALL = ["vaults:read", "vaults:write", "vaults:export", "vaults:admin"];
const principal = (scopes, restricted = null) => ({ authType: "api_key", keyId: "k", userId: "u", label: "l", scopes: new Set(scopes), restrictedVaultIds: restricted });

let id = 0;
async function rpc(method, params = {}) {
  id += 1;
  const res = await mcp(new Request("https://api.test/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer rhk_test", "user-agent": "test-client/1.0" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  }), {});
  return JSON.parse(await res.text());
}

// A fake API: the vaults, one vault's details and papers (total set per test), one paper.
let totalPapers = 3;
const paper = (i) => ({ id: `p${i}`, title: `Paper ${i}`, authors: ["Ada Lovelace", "Alan Turing", "Grace Hopper", "Edsger Dijkstra"], year: 2000 + (i % 20), journal: "J. Maps", doi: `10.1/${i}`, abstract: "long ".repeat(200), notes: "private notes" });
const ok = (data, meta = {}) => ({ statusCode: 200, headers: {}, body: JSON.stringify({ data, meta }) });
function api(event) {
  const path = event.path.replace("/api/v1", "");
  const q = event.queryStringParameters ?? {};
  if (path === "/vaults") return ok([
    { id: V, name: "maps", description: "map papers", item_count: totalPapers, permission: "owner", visibility: "private" },
    { id: W2, name: "Maps of Science", item_count: 1, permission: "editor", visibility: "protected" },
    { id: OTHER, name: "old stuff", item_count: 0, permission: "owner", visibility: "private", archived_at: "2026-01-01" },
  ]);
  if (path === `/vaults/${V}`) return ok({ vault: { id: V, name: "maps", description: "map papers" }, permission: "owner", tags: [{ id: "t1", name: "cartography" }] });
  if (path === `/vaults/${V}/stats`) return ok({ item_count: totalPapers, tag_count: 1, relation_count: 4 });
  if (path === `/vaults/${V}/items`) {
    const page = Number(q.page ?? 1), per = Number(q.per_page ?? 25);
    const from = (page - 1) * per;
    return ok(Array.from({ length: Math.max(0, Math.min(per, totalPapers - from)) }, (_, i) => paper(from + i)), { total: totalPapers, page, per_page: per });
  }
  if (path === `/vaults/${V}/items/${P}`) return ok({ ...paper(9), id: P });
  if (path.startsWith(`/vaults/${OTHER}`)) return { statusCode: 403, headers: {}, body: JSON.stringify({ error: { code: "vault_not_allowed", message: "This API key is not allowed to access this vault" } }) };
  return { statusCode: 404, headers: {}, body: JSON.stringify({ error: { code: "not_found", message: `no fake for ${event.httpMethod} ${path}` } }) };
}

beforeEach(() => {
  totalPapers = 3;
  vi.mocked(authenticateApiKey).mockReset();
  vi.mocked(handler).mockReset();
  vi.mocked(authenticateApiKey).mockResolvedValue({ supabase: {}, principal: principal(ALL) });
  vi.mocked(handler).mockImplementation(async (event) => api(event));
});

describe("MCP resources", () => {
  it("initialize offers resources, prompts and argument completion beside tools", async () => {
    const { result } = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(Object.keys(result.capabilities)).toEqual(expect.arrayContaining(["tools", "resources", "prompts", "completions"]));
  });

  it("resources/list: the vault list, then each vault the key can reach (not archived ones), to attach", async () => {
    const { result } = await rpc("resources/list");
    expect(result.resources.map((r) => r.uri)).toEqual(["refhub://vaults", `refhub://vaults/${V}`, `refhub://vaults/${W2}`]);
    expect(result.resources[1]).toMatchObject({ name: "maps", mimeType: "application/json" });
    expect(result.resources[1].description).toMatch(/3 papers/);
  });

  it("resources/templates/list: a vault, and one paper in it", async () => {
    const { result } = await rpc("resources/templates/list");
    expect(result.resourceTemplates.map((t) => t.uriTemplate)).toEqual(["refhub://vaults/{vault_id}", "refhub://vaults/{vault_id}/papers/{item_id}"]);
  });

  it("a vault: its details and every paper, read a page of 100 at a time, kept short (no abstracts or notes)", async () => {
    totalPapers = 230;
    const { result } = await rpc("resources/read", { uri: `refhub://vaults/${V}` });
    const doc = JSON.parse(result.contents[0].text);
    expect(result.contents[0]).toMatchObject({ uri: `refhub://vaults/${V}`, mimeType: "application/json" });
    expect(doc.vault).toMatchObject({ id: V, name: "maps" });
    expect(doc.counts.papers).toBe(230);
    expect(doc.papers).toHaveLength(230);
    expect(doc.papers[0]).toEqual({ id: "p0", title: "Paper 0", authors: "Ada Lovelace, Alan Turing, Grace Hopper et al.", year: 2000, venue: "J. Maps", doi: "10.1/0", bibkey: expect.any(String) });
    expect(doc.more).toBeUndefined();
    const pages = vi.mocked(handler).mock.calls.map(([e]) => e).filter((e) => e.path.endsWith("/items"));
    expect(pages.map((e) => e.queryStringParameters.page)).toEqual(["1", "2", "3"]);
    expect(pages.every((e) => e.queryStringParameters.per_page === "100")).toBe(true);
  });

  it("a big vault stops at 500 papers and says how to reach the rest", async () => {
    totalPapers = 650;
    const doc = JSON.parse((await rpc("resources/read", { uri: `refhub://vaults/${V}` })).result.contents[0].text);
    expect(doc.papers).toHaveLength(500);
    expect(doc.more).toMatch(/150 more.*search_papers/);
  });

  it("a paper: in full, as get_paper gives it", async () => {
    const { result } = await rpc("resources/read", { uri: `refhub://vaults/${V}/papers/${P}` });
    expect(JSON.parse(result.contents[0].text)).toMatchObject({ id: P, title: "Paper 9", has_pdf: false });
  });

  it("reads run as the key, noted as MCP resource reads in the audit; a vault it can't reach is an error, not a crash", async () => {
    await rpc("resources/read", { uri: `refhub://vaults/${V}` });
    const [event, options] = vi.mocked(handler).mock.calls[0];
    expect(event.headers.authorization).toBe("Bearer rhk_test");
    expect(options.auditMetadata).toMatchObject({ via: "mcp", client: "test-client/1.0", resource: `refhub://vaults/${V}` });
    const denied = await rpc("resources/read", { uri: `refhub://vaults/${OTHER}` });
    expect(denied.error.message).toMatch(/not allowed to access this vault/);
  });

  it("an address that isn't refhub's, or a key without read access: an error / no resources", async () => {
    expect((await rpc("resources/read", { uri: "refhub://nope" })).error).toBeTruthy();
    vi.mocked(authenticateApiKey).mockResolvedValue({ supabase: {}, principal: principal(["vaults:write"]) });
    expect((await rpc("resources/list")).result.resources).toEqual([]);
  });
});

describe("MCP prompts", () => {
  it("prompts/list: refhub tasks, each taking a vault; inbox triage only for a key that can triage", async () => {
    const names = (await rpc("prompts/list")).result.prompts.map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(["summarize_vault", "find_gaps", "related_work", "tidy_vault", "triage_inbox"]));
    const summarize = (await rpc("prompts/list")).result.prompts.find((p) => p.name === "summarize_vault");
    expect(summarize.arguments).toEqual([expect.objectContaining({ name: "vault", required: true })]);
    vi.mocked(authenticateApiKey).mockResolvedValue({ supabase: {}, principal: principal(["vaults:read"]) });
    const readOnly = (await rpc("prompts/list")).result.prompts.map((p) => p.name);
    expect(readOnly).toContain("summarize_vault");
    expect(readOnly).not.toContain("triage_inbox");
    expect(readOnly).not.toContain("tidy_vault");
  });

  it("a vault named or by id: the task, the guardrails, and the vault attached", async () => {
    for (const vault of ["maps", "MAPS", V]) {
      const { result } = await rpc("prompts/get", { name: "summarize_vault", arguments: { vault } });
      const [task, attached] = result.messages;
      expect(task.role).toBe("user");
      expect(task.content.text).toMatch(/summar/i);
      expect(task.content.text).toMatch(/maps/);
      expect(task.content.text).toMatch(/never infer a vault id from a vault's name/);
      expect(attached.content).toMatchObject({ type: "resource", resource: { uri: `refhub://vaults/${V}`, mimeType: "application/json" } });
    }
  });

  it("a write-minded prompt tells the model to ask before changing anything", async () => {
    const { result } = await rpc("prompts/get", { name: "tidy_vault", arguments: { vault: "maps" } });
    expect(result.messages[0].content.text).toMatch(/ask .*before/i);
  });

  it("a vault name that matches none, or several, is an error naming the choices", async () => {
    expect((await rpc("prompts/get", { name: "summarize_vault", arguments: { vault: "nothing like it" } })).error.message).toMatch(/no vault named.*maps/);
    expect((await rpc("prompts/get", { name: "summarize_vault", arguments: { vault: "map" } })).error.message).toMatch(/no vault named/);
  });

  it("completion: vault names that start with what was typed, case ignored", async () => {
    const { result } = await rpc("completion/complete", { ref: { type: "ref/prompt", name: "summarize_vault" }, argument: { name: "vault", value: "ma" } });
    expect(result.completion.values).toEqual(["maps", "Maps of Science"]);
  });
});
