// Running agent tools (refhub-io/.netlify#102): confirm on permanent actions, errors as results, a size cap,
// tools listed by the key's scopes, and every request a tool sends one its route takes (the drift guard).
import { describe, expect, it, vi } from "vitest";

const { executeTool, toolsForPrincipal, makeCall } = await import("../src/tools/execute.js");
const { agentTools } = await import("../src/tools/registry.js");
const { API_KEY_ROUTES, refuseInvalidInput } = await import("../src/router.js");

const V = "00000001-0000-4000-8000-000000000001";
const I = "00000006-0000-4000-8000-000000000006";
const I2 = "00000007-0000-4000-8000-000000000007";
const T = "000000a0-0000-4000-8000-0000000000a0";
const S = "0000000b-0000-4000-8000-00000000000b";
const X = "0000000c-0000-4000-8000-00000000000c";
const principal = (scopes) => ({ authType: "api_key", keyId: "k", userId: "u", label: "l", scopes: new Set(scopes), restrictedVaultIds: null });

/** A fake call: answers by route, and records every request. */
function fakeCall(answer = () => ({ status: 200, data: {}, meta: {} })) {
  const seen = [];
  const call = vi.fn(async (method, path, req = {}) => {
    seen.push({ method, path, ...req });
    return { status: 200, data: null, meta: null, error: null, text: "", headers: {}, ...answer(method, path, req) };
  });
  return { call, seen };
}

describe("executeTool", () => {
  it("runs a tool through its routes and shapes the answer", async () => {
    const { call, seen } = fakeCall(() => ({ data: [{ id: V, name: "maps", item_count: 3, permission: "owner", visibility: "private", extra: "dropped" }] }));
    const out = await executeTool({ name: "list_vaults", args: {}, call });
    expect(out.ok).toBe(true);
    expect(out.result).toEqual({ vaults: [{ id: V, name: "maps", description: null, item_count: 3, permission: "owner", visibility: "private", archived: false }] });
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual(["GET /vaults"]);
  });

  it("refuses a permanent action without confirm, before any request", async () => {
    const { call } = fakeCall();
    const out = await executeTool({ name: "remove_papers", args: { vault_id: V, item_ids: [I] }, call });
    expect(out).toMatchObject({ ok: false, result: { error: "confirm_required" } });
    expect(call).not.toHaveBeenCalled();
    const tag = await executeTool({ name: "manage_tags", args: { vault_id: V, action: "delete", tag_id: T }, call });
    expect(tag.result.error).toBe("confirm_required");
    const create = await executeTool({ name: "manage_tags", args: { vault_id: V, action: "create", name: "x" }, call });
    expect(create.ok).toBe(true);
  });

  it("an action a tool doesn't know is refused before any request (never treated as a delete)", async () => {
    const { call } = fakeCall();
    for (const [name, args] of [
      ["manage_sharing", { vault_id: V, action: "removee", share_id: X }],
      ["manage_tags", { vault_id: V, action: "purge", tag_id: T }],
      ["relate_papers", { vault_id: V, action: "drop", relation_id: X }],
      ["triage_inbox", { item_id: X, action: "../../vaults" }],
    ]) {
      const out = await executeTool({ name, args, call });
      expect(out.result.error, `${name} ${args.action}`).toBe("invalid_arguments");
    }
    expect(call).not.toHaveBeenCalled();
  });

  it("arguments are checked against the tool's input first: unknown fields or wrong values are refused, before confirm and before any request", async () => {
    const { call } = fakeCall();
    for (const [name, args] of [
      ["create_vault", { name: "v", bibbi_allowed: true }],
      ["manage_sharing", { vault_id: V, action: "change", share_id: X, role: "Editor" }],
      ["remove_papers", { vault_id: V, item_ids: "all", confirm: true }],
      ["update_vault", { vault_id: V, visibility: "public", confirm: "yes" }],
    ]) {
      const out = await executeTool({ name, args, call });
      expect(out.result.error, `${name} ${JSON.stringify(args)}`).toBe("invalid_arguments");
    }
    expect(call).not.toHaveBeenCalled();
  });

  it("making a vault more visible, or giving someone access, also needs confirm", async () => {
    const { call } = fakeCall(() => ({ data: { id: V } }));
    for (const [name, args] of [
      ["update_vault", { vault_id: V, visibility: "public", public_slug: "s" }],
      ["update_vault", { vault_id: V, visibility: "protected" }],
      ["update_vault", { vault_id: V, bibbi_allowed: true }],
      ["create_vault", { name: "v", visibility: "public", public_slug: "s" }],
      ["manage_sharing", { vault_id: V, action: "add", email: "a@b.co", role: "viewer" }],
      ["manage_sharing", { vault_id: V, action: "change", share_id: X, role: "editor" }],
    ]) {
      expect((await executeTool({ name, args, call })).result.error, `${name} ${JSON.stringify(args)}`).toBe("confirm_required");
    }
    expect(call).not.toHaveBeenCalled();
    expect((await executeTool({ name: "update_vault", args: { vault_id: V, name: "renamed", visibility: "private" }, call })).ok).toBe(true);
    expect((await executeTool({ name: "manage_sharing", args: { vault_id: V, action: "change", share_id: X, role: "viewer" }, call })).ok).toBe(true);
  });

  it("answers a refused request as an error result with the API's code and message", async () => {
    const { call } = fakeCall(() => ({ status: 403, error: { code: "vault_not_allowed", message: "This API key is not allowed to access this vault" } }));
    const out = await executeTool({ name: "list_tags", args: { vault_id: V }, call });
    expect(out).toEqual({ ok: false, result: { error: "vault_not_allowed", message: "This API key is not allowed to access this vault" } });
  });

  it("an unknown tool is an error result, not a throw", async () => {
    const out = await executeTool({ name: "drop_tables", args: {}, call: fakeCall().call });
    expect(out.result.error).toBe("unknown_tool");
  });

  it("caps a huge result under 50 000 characters, saying it was cut", async () => {
    const big = Array.from({ length: 900 }, (_, i) => ({ id: `${i}`, title: "t".repeat(200), authors: ["a"], abstract: "x".repeat(300) }));
    const { call } = fakeCall(() => ({ data: big, meta: { total: 900, page: 1 } }));
    const out = await executeTool({ name: "search_papers", args: { vault_id: V }, call });
    expect(JSON.stringify(out.result).length).toBeLessThanOrEqual(50_000);
    expect(out.result).toMatchObject({ truncated: true });
    expect(out.result.papers.length).toBeGreaterThan(0);
  });
});

describe("capResult", () => {
  it("stays under the cap even for a result with no list to shorten and text full of quotes", async () => {
    const { capResult, MAX_RESULT_CHARS } = await import("../src/tools/execute.js");
    for (const result of [{ notes: '"\\'.repeat(40_000) }, { paper: { notes: 'a "quote"\n'.repeat(9_000), title: "t" } }]) {
      const capped = capResult(result);
      expect(JSON.stringify(capped).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
      expect(capped.truncated).toBe(true);
    }
  });
});

describe("toolsForPrincipal", () => {
  it("lists a tool only when the key has the scope of every route it may call", () => {
    const read = toolsForPrincipal(principal(["vaults:read"]));
    expect(read.length).toBeGreaterThan(10);
    expect(read.every((t) => t.kind === "read")).toBe(true);
    expect(toolsForPrincipal(principal(["vaults:read", "vaults:write", "vaults:export", "vaults:admin"]))).toHaveLength(34);
    expect(toolsForPrincipal(principal(["vaults:read", "vaults:write", "vaults:export", "vaults:admin"]), { readOnly: true }).every((t) => t.kind === "read")).toBe(true);
  });
});

describe("makeCall", () => {
  it("sends the request to the API's handler with the caller's key and the audit note, and reads the answer", async () => {
    const handler = vi.fn(async () => ({ statusCode: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ data: [{ id: 1 }], meta: { total: 1 } }) }));
    const call = makeCall({ handler, authorization: "Bearer rhk_x", auditMetadata: { via: "mcp", client: "test" } });
    const res = await call("GET", "/vaults/:vaultId/tags", { params: { vaultId: V }, query: { page: "2" } });
    const [event, options] = handler.mock.calls[0];
    expect(event).toMatchObject({ httpMethod: "GET", path: `/api/v1/vaults/${V}/tags`, queryStringParameters: { page: "2" } });
    expect(event.headers.authorization).toBe("Bearer rhk_x");
    expect(options).toEqual({ auditMetadata: { via: "mcp", client: "test" } });
    expect(res).toMatchObject({ status: 200, data: [{ id: 1 }], meta: { total: 1 } });
  });
});

describe("add_papers", () => {
  it("says honestly which paths skip papers the vault has", async () => {
    const { agentTools } = await import("../src/tools/registry.js");
    const d = agentTools().find((t) => t.name === "add_papers").description;
    expect(d).toMatch(/DOI.*BibTeX.*skip/i);
    expect(d).not.toContain("Papers the vault has already are skipped.");
  });

  it("a failed tagging doesn't hide the papers that were added", async () => {
    const { call } = fakeCall((method, path) => (path.endsWith("/tags/apply")
      ? { status: 500, error: { code: "internal_error", message: "boom" } }
      : { data: [{ id: I }, { id: I2 }] }));
    const out = await executeTool({ name: "add_papers", args: { vault_id: V, papers: [{ title: "a" }, { title: "b" }], tag_names: ["x"] }, call });
    expect(out.ok).toBe(true);
    expect(out.result.added_ids).toEqual([I, I2]);
    expect(out.result.tag_error).toMatchObject({ error: "internal_error" });
  });
});

describe("every request a tool sends is one its route takes (the drift guard)", () => {
  const sample = {
    list_vaults: {}, get_vault: { vault_id: V },
    create_vault: { name: "v", description: "d", category: "hci", abstract: "a", visibility: "public", public_slug: "my-vault", color: "#336699", dois: ["10.1/x"], bibtex: "@article{k, title={T}}", confirm: true },
    update_vault: { vault_id: V, name: "v", description: "d", color: "#336699", category: "c", abstract: "a", visibility: "public", public_slug: "my-vault", bibbi_allowed: true, confirm: true },
    manage_sharing: [{ vault_id: V, action: "list" }, { vault_id: V, action: "add", email: "a@b.co", role: "viewer", name: "A", confirm: true }, { vault_id: V, action: "change", share_id: X, role: "editor", confirm: true }, { vault_id: V, action: "remove", share_id: X, confirm: true }],
    search_papers: [{ vault_id: V, q: "maps", author: "smith", year: 2020, tag_id: T, type: "article", page: 2, per_page: 10 }, { q: "maps", author: "smith", year: 2020, cursor: "eyJrIjoiMSIsImlkIjoiMiJ9" }],
    get_paper: { vault_id: V, item_id: I },
    add_papers: [{ vault_id: V, papers: [{ title: "T", authors: ["A"], year: 2020, doi: "10.1/x" }], dois: ["10.1/y"], bibtex: "@article{k, title={T}}", urls: ["https://example.org/p"], tag_names: ["survey"] }, { vault_id: V, papers: [{ title: "T" }], dry_run: true }],
    update_paper: { vault_id: V, item_id: I, title: "T", year: 2021, notes: "n", section_id: S, featured: true, featured_note: "f", append_note: "more" },
    set_paper_state: [{ vault_id: V, item_ids: [I], reading_state: "read", important: true }, { vault_id: V, all: true, reading_state: "unread" }],
    remove_papers: { vault_id: V, item_ids: [I, I2], confirm: true },
    vault_changes: { vault_id: V, since: "2026-01-01T00:00:00Z", page: 2 },
    export_vault: [{ vault_id: V, format: "bibtex" }, { vault_id: V, format: "json" }],
    list_tags: { vault_id: V },
    tag_papers: { vault_id: V, item_ids: [I, I2], add_names: ["survey"], add: [T], remove: [T], remove_names: ["old"] },
    manage_tags: [{ vault_id: V, action: "create", name: "t", color: "#ff0000", parent_id: T }, { vault_id: V, action: "update", tag_id: T, name: "u" }, { vault_id: V, action: "delete", tag_id: T, confirm: true }],
    list_sections: { vault_id: V },
    arrange_sections: { vault_id: V, sections: [{ section_id: S, name: "s", description: "d", item_ids: [I] }, { name: "new" }], remove_section_ids: [X], confirm: true },
    list_relations: { vault_id: V },
    relate_papers: [{ vault_id: V, action: "add", publication_id: I, related_publication_id: I2, relation_type: "cites" }, { vault_id: V, action: "change", relation_id: X, relation_type: "extends" }, { vault_id: V, action: "remove", relation_id: X, confirm: true }],
    list_inbox: { page: 2 },
    capture_to_inbox: [{ doi: "10.1/x" }, { bibtex: "@article{k, title={T}}" }, { title: "A title" }],
    triage_inbox: [{ item_id: X, action: "accept", vault_id: V, tag_ids: [T] }, { item_id: X, action: "postpone" }, { item_id: X, action: "reject", confirm: true }, { item_id: X, action: "merge", confirm: true }, { item_id: X, action: "delete", confirm: true }],
    find_papers: { query: "maps", limit: 5 }, lookup_paper: [{ doi: "10.1/x" }, { title: "A title" }],
    paper_graph: [{ kind: "recommendations", paper_id: "abc", limit: 5 }, { kind: "references", paper_id: "DOI:10.1/x" }, { kind: "citations", paper_id: "abc" }],
    paper_references: { vault_id: V, item_id: I }, pdf_outline: { vault_id: V, item_id: I },
    read_pdf: [{ vault_id: V, item_id: I, section_id: "s4", part: 2 }, { vault_id: V, item_id: I, from_page: 2, to_page: 3 }],
    attach_pdf: { vault_id: V, item_id: I, url: "https://example.org/p.pdf" }, pdf_link: { vault_id: V, item_id: I },
    vault_activity: { vault_id: V, since: "2026-01-01", until: "2027-01-01", page: 1 },
    enrich_papers: { vault_id: V, dry_run: false, limit: 2 }, suggest_relations: { vault_id: V, limit: 2 },
  };

  it.each(agentTools().map((t) => [t.name]))("%s", async (name) => {
    expect(sample, `a sample call for ${name}`).toHaveProperty([name]);
    const refused = [];
    const call = async (method, path, req = {}) => {
      const route = API_KEY_ROUTES.find((r) => r.method === method && r.path === path);
      if (!route) { refused.push(`no route ${method} ${path}`); return { status: 404, data: null, meta: null, error: { code: "route_not_found" }, text: "", headers: {} }; }
      const event = { httpMethod: method, path, headers: {}, queryStringParameters: req.query ?? null, body: req.body === undefined ? null : JSON.stringify(req.body) };
      const problem = refuseInvalidInput(route, req.params ?? {}, event, "test");
      if (problem) refused.push(`${method} ${path}: ${problem.body}`);
      // Plausible answers, so multi-step tools reach their later requests.
      const data = method === "GET" && !path.endsWith(":itemId") && !path.endsWith(":vaultId") ? [{ id: I, doi: "10.1/x", title: "T", authors: [], publication_id: I, related_publication_id: I2 }]
        : { id: I, title: "T", doi: "10.1/x", notes: "n", created: [{ id: I }], vault: { id: V } };
      return { status: 200, data, meta: { total: 1 }, error: null, text: "@article{k,}", headers: {} };
    };
    for (const args of [].concat(sample[name])) {
      const out = await executeTool({ name, args, call });
      expect(out.ok, `${name} ${JSON.stringify(args)}: ${JSON.stringify(out.result).slice(0, 200)}`).toBe(true);
    }
    expect(refused).toEqual([]);
  });
});
