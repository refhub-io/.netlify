// Ids are uuids, as real ones are: the routes these calls reach check them (#101). t-maps = 000000a0…, t-new = 000000a1…, t-old = 000000a2…, v-own = 00000001…, v-shared = 00000002…, v-view = 00000003…, v-closed = 00000004…, p1 = 00000006…, p2 = 00000007…, p3 = 00000008…, s1 = 0000000a…, r1 = 0000000f….
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "./bibbi-fake-db.js";

const { runTool } = await import("../src/bibbi/runTool.js");
const { TOOLS } = await import("../src/bibbi/tools.js");
const routesMod = await import("../src/routes/bibbi-proposals.js");
const convoRoutes = await import("../src/routes/bibbi-conversations.js");
const { API_KEY_ROUTES } = await import("../src/router.js");
const { makeContext, parseBody } = await import("./helpers.js");

const CTX = makeContext();
const principal = { authType: "management_user", userId: "user-1", email: null };
const res = (statusCode, data, error) => ({ statusCode, headers: {}, body: JSON.stringify(error ? { error } : { data, meta: {} }) });
const userDb = { marker: "user-scoped" };

/** Route stand-ins keyed by "METHOD path", recording what they were asked. */
function fakeRoutes(handlers) {
  const seen = [];
  const routes = Object.entries(handlers).map(([key, run]) => {
    const [method, path] = key.split(" ");
    const real = API_KEY_ROUTES.find((r) => r.method === method && r.path === path);
    if (!real) throw new Error(`no route ${key}`);
    return { ...real, run: async (args) => { seen.push({ key, params: args.params, body: args.event.body ? JSON.parse(args.event.body) : null, supabase: args.supabase }); return run(args); } };
  });
  return { routes, seen };
}

// user-1 owns v-own; edits v-shared (bibbi on); views v-view (bibbi on); edits v-closed (bibbi off).
const world = () => fakeDb({
  vaults: [
    { id: "00000001-0000-4000-8000-000000000001", user_id: "user-1", name: "maps vs charts", bibbi_allowed: false },
    { id: "00000002-0000-4000-8000-000000000002", user_id: "user-2", name: "lab list", bibbi_allowed: true },
    { id: "00000003-0000-4000-8000-000000000003", user_id: "user-2", name: "read only", bibbi_allowed: true },
    { id: "00000004-0000-4000-8000-000000000004", user_id: "user-2", name: "closed", bibbi_allowed: false },
  ],
  vault_shares: [
    { vault_id: "00000002-0000-4000-8000-000000000002", shared_with_user_id: "user-1", role: "editor" },
    { vault_id: "00000003-0000-4000-8000-000000000003", shared_with_user_id: "user-1", role: "viewer" },
    { vault_id: "00000004-0000-4000-8000-000000000004", shared_with_user_id: "user-1", role: "editor" },
  ],
  vault_publications: [
    { id: "00000006-0000-4000-8000-000000000006", vault_id: "00000001-0000-4000-8000-000000000001", title: "Maps beat charts?", notes: "mine" },
    { id: "00000007-0000-4000-8000-000000000007", vault_id: "00000001-0000-4000-8000-000000000001", title: "Charts win" },
    { id: "00000008-0000-4000-8000-000000000008", vault_id: "00000001-0000-4000-8000-000000000001", title: "A third" },
    { id: "0000000a-0000-4000-8000-00000000000a", vault_id: "00000002-0000-4000-8000-000000000002", title: "Shared paper" },
    { id: "w1", vault_id: "00000003-0000-4000-8000-000000000003", title: "View only paper" },
  ],
  bibbi_conversations: [
    { id: "c1", user_id: "user-1", title: "t", vault_id: "00000001-0000-4000-8000-000000000001", created_at: new Date().toISOString(), last_message_at: new Date().toISOString() },
    { id: "c2", user_id: "user-2", title: "theirs", vault_id: null, created_at: new Date().toISOString(), last_message_at: new Date().toISOString() },
  ],
  bibbi_messages: [],
  bibbi_proposals: [],
});

let callN = 0;
const call = (name, args) => ({ id: `call_${(callN += 1)}`, name, arguments: JSON.stringify(args) });
/** Proposes through runTool, storing the tool message as the tool-call route would. */
async function propose(db, name, args, { routes = fakeRoutes({}).routes } = {}) {
  const c = call(name, args);
  const outcome = await runTool({ admin: db, principal, call: c, conversationId: "c1", deps: { routes, userSupabase: () => userDb } });
  db.tables.bibbi_messages.push({ id: `m-${c.id}`, conversation_id: "c1", seq: db.tables.bibbi_messages.length + 1, role: "tool", content: JSON.stringify(outcome.result), tool_call_id: c.id, tool_name: name });
  return outcome;
}
const approve = (db, id, routes) => routesMod.handleApproveProposal(db, principal, CTX, id, { routes, userSupabase: () => userDb, today: () => "2026-12-22" });

beforeEach(() => { callN = 0; });

describe("propose tools", () => {
  it("are offered next to the read tools, each naming write routes", () => {
    const propose = TOOLS.filter((t) => t.kind === "propose").map((t) => t.name);
    expect(propose).toEqual(["propose_tags", "propose_relation", "propose_inbox_capture", "propose_note", "propose_paper_state", "propose_sections", "propose_visibility"]);
  });

  it("store a pending proposal and change nothing", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({ "POST /vaults/:vaultId/tags/attach": () => res(200, {}) });
    const out = await propose(db, "propose_tags", { vault_id: "00000001-0000-4000-8000-000000000001", item_id: "00000006-0000-4000-8000-000000000006", add: ["maps", "Perception"], remove: ["old"] }, { routes });
    expect(out.ok).toBe(true);
    expect(out.result).toMatchObject({ status: "pending", summary: "tags: +maps +Perception −old on Maps beat charts?", message: "waiting for the user to approve" });
    expect(out.proposal).toMatchObject({ kind: "tags", vault_id: "00000001-0000-4000-8000-000000000001", status: "pending", tool_call_id: "call_1" });
    expect(db.tables.bibbi_proposals).toHaveLength(1);
    expect(seen).toEqual([]);
  });

  it("summarise each kind", async () => {
    const db = world();
    expect((await propose(db, "propose_relation", { vault_id: "00000001-0000-4000-8000-000000000001", publication_id: "00000006-0000-4000-8000-000000000006", related_publication_id: "00000007-0000-4000-8000-000000000007", relation_type: "contradicts" })).result.summary)
      .toBe("relation: Maps beat charts? contradicts Charts win");
    expect((await propose(db, "propose_inbox_capture", { doi: "10.1145/3290605.3300234" })).result.summary).toBe("inbox: 10.1145/3290605.3300234");
    expect((await propose(db, "propose_inbox_capture", { title: "Visual Encoding Ranked" })).result.summary).toBe("inbox: Visual Encoding Ranked");
    expect((await propose(db, "propose_note", { vault_id: "00000001-0000-4000-8000-000000000001", item_id: "00000006-0000-4000-8000-000000000006", text: "within-subjects, n=24" })).result.summary).toBe("note on Maps beat charts?");
    expect((await propose(db, "propose_paper_state", { vault_id: "00000001-0000-4000-8000-000000000001", all: true, reading_state: "read" })).result.summary).toBe("mark 3 papers in maps vs charts as read");
    expect((await propose(db, "propose_paper_state", { vault_id: "00000001-0000-4000-8000-000000000001", item_ids: ["00000007-0000-4000-8000-000000000007"], important: true })).result.summary).toBe("star Charts win");
    expect((await propose(db, "propose_paper_state", { vault_id: "00000001-0000-4000-8000-000000000001", item_ids: ["00000006-0000-4000-8000-000000000006", "00000007-0000-4000-8000-000000000007"], important: false, reading_state: "skimmed" })).result.summary)
      .toBe("unstar and mark as skimmed 2 papers in maps vs charts");
  });

  it("work on a shared vault the user edits and whose owner allows bibbi", async () => {
    const out = await propose(world(), "propose_note", { vault_id: "00000002-0000-4000-8000-000000000002", item_id: "0000000a-0000-4000-8000-00000000000a", text: "x" });
    expect(out.ok).toBe(true);
  });

  it("refuse a viewer, a vault bibbi can't read, and a paper outside the vault", async () => {
    const db = world();
    expect((await propose(db, "propose_note", { vault_id: "00000003-0000-4000-8000-000000000003", item_id: "w1", text: "x" })).result.error).toBe("read_only_vault");
    expect((await propose(db, "propose_note", { vault_id: "00000004-0000-4000-8000-000000000004", item_id: "x", text: "x" })).result.error).toBe("vault_not_available");
    expect((await propose(db, "propose_note", { vault_id: "00000001-0000-4000-8000-000000000001", item_id: "0000000a-0000-4000-8000-00000000000a", text: "x" })).result.error).toBe("paper_not_found");
    expect((await propose(db, "propose_paper_state", { vault_id: "00000001-0000-4000-8000-000000000001", item_ids: ["00000006-0000-4000-8000-000000000006", "0000000a-0000-4000-8000-00000000000a"], reading_state: "read" })).result.error).toBe("paper_not_found");
    expect(db.tables.bibbi_proposals).toHaveLength(0);
  });

  it("check their arguments", async () => {
    const db = world();
    const bad = [
      ["propose_tags", { vault_id: "00000001-0000-4000-8000-000000000001", item_id: "00000006-0000-4000-8000-000000000006" }],
      ["propose_tags", { vault_id: "00000001-0000-4000-8000-000000000001", item_id: "00000006-0000-4000-8000-000000000006", add: ["x".repeat(51)] }],
      ["propose_tags", { vault_id: "00000001-0000-4000-8000-000000000001", item_id: "00000006-0000-4000-8000-000000000006", add: Array.from({ length: 11 }, (_, i) => `t${i}`) }],
      ["propose_relation", { vault_id: "00000001-0000-4000-8000-000000000001", publication_id: "00000006-0000-4000-8000-000000000006", related_publication_id: "00000006-0000-4000-8000-000000000006", relation_type: "cites" }],
      ["propose_relation", { vault_id: "00000001-0000-4000-8000-000000000001", publication_id: "00000006-0000-4000-8000-000000000006", related_publication_id: "00000007-0000-4000-8000-000000000007", relation_type: "likes" }],
      ["propose_inbox_capture", {}],
      ["propose_inbox_capture", { doi: "10.1/x", title: "both" }],
      ["propose_note", { vault_id: "00000001-0000-4000-8000-000000000001", item_id: "00000006-0000-4000-8000-000000000006", text: "x".repeat(2001) }],
      ["propose_paper_state", { vault_id: "00000001-0000-4000-8000-000000000001", all: true }],
      ["propose_paper_state", { vault_id: "00000001-0000-4000-8000-000000000001", reading_state: "read" }],
      ["propose_paper_state", { vault_id: "00000001-0000-4000-8000-000000000001", all: true, item_ids: ["00000006-0000-4000-8000-000000000006"], reading_state: "read" }],
      ["propose_paper_state", { vault_id: "00000001-0000-4000-8000-000000000001", all: true, reading_state: "finished" }],
    ];
    for (const [name, args] of bad) expect((await propose(db, name, args)).result.error, `${name} ${JSON.stringify(args)}`).toBe("invalid_arguments");
    expect(db.tables.bibbi_proposals).toHaveLength(0);
  });
});

describe("approving and rejecting", () => {
  it("approve tags: creates missing tags, matches existing ones ignoring case, attaches and detaches as the user", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({
      "GET /vaults/:vaultId/tags": () => res(200, [{ id: "000000a0-0000-4000-8000-0000000000a0", name: "Maps" }, { id: "000000a2-0000-4000-8000-0000000000a2", name: "old" }]),
      "POST /vaults/:vaultId/tags/apply": () => res(200, { item_ids: [], added_tag_ids: [], removed_tag_ids: [], created: [{ id: "000000a1-0000-4000-8000-0000000000a1", name: "perception" }], links_added: 2, links_removed: 1 }),
    });
    const { proposal } = await propose(db, "propose_tags", { vault_id: "00000001-0000-4000-8000-000000000001", item_id: "00000006-0000-4000-8000-000000000006", add: ["maps", "perception"], remove: ["OLD", "never-was"] });
    const out = await approve(db, proposal.id, routes);
    expect(out.statusCode).toBe(200);
    expect(parseBody(out).data).toMatchObject({ status: "approved", decided_at: expect.any(String) });
    // One write: tags/apply adds by name (making missing ones) and removes, all or nothing.
    expect(seen.map((s) => s.key)).toEqual(["GET /vaults/:vaultId/tags", "POST /vaults/:vaultId/tags/apply"]);
    const declared = TOOLS.find((t) => t.name === "propose_tags").routes.map((r) => `${r.method} ${r.path}`);
    expect(declared, "propose_tags declares the routes its approval uses").toEqual(expect.arrayContaining(seen.map((s) => s.key)));
    expect(seen[1].body).toEqual({ item_ids: ["00000006-0000-4000-8000-000000000006"], add_names: ["maps", "perception"], remove: ["000000a2-0000-4000-8000-0000000000a2"] });
    expect(seen.every((s) => s.supabase === userDb)).toBe(true);
  });

  it("approve a relation and an inbox capture through their routes", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({ "POST /vaults/:vaultId/relations": () => res(201, { id: "0000000f-0000-4000-8000-00000000000f" }), "POST /inbox": () => res(201, { id: "i1" }) });
    const rel = (await propose(db, "propose_relation", { vault_id: "00000001-0000-4000-8000-000000000001", publication_id: "00000006-0000-4000-8000-000000000006", related_publication_id: "00000007-0000-4000-8000-000000000007", relation_type: "extends" })).proposal;
    const inbox = (await propose(db, "propose_inbox_capture", { doi: "10.1/x" })).proposal;
    expect(parseBody(await approve(db, rel.id, routes)).data.status).toBe("approved");
    expect(parseBody(await approve(db, inbox.id, routes)).data.status).toBe("approved");
    expect(seen[0]).toMatchObject({ params: { vaultId: "00000001-0000-4000-8000-000000000001" }, body: { publication_id: "00000006-0000-4000-8000-000000000006", related_publication_id: "00000007-0000-4000-8000-000000000007", relation_type: "extends" } });
    expect(seen[1].body).toEqual({ source_type: "doi", source_ref: "10.1/x" });
  });

  it("approve a note: reads the paper's notes and appends under bibbi's heading", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({
      "GET /vaults/:vaultId/items/:itemId": () => res(200, { id: "00000006-0000-4000-8000-000000000006", notes: "mine" }),
      "PATCH /vaults/:vaultId/items/:itemId": () => res(200, { id: "00000006-0000-4000-8000-000000000006" }),
    });
    const { proposal } = await propose(db, "propose_note", { vault_id: "00000001-0000-4000-8000-000000000001", item_id: "00000006-0000-4000-8000-000000000006", text: "within-subjects, n=24" });
    expect(parseBody(await approve(db, proposal.id, routes)).data.status).toBe("approved");
    expect(seen[1].body).toEqual({ notes: "mine\n\n## bibbi's research notes\n\n*2026-12-22* — within-subjects, n=24\n" });
  });

  it("approve paper states: one bulk update, for all papers or chosen ones", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({ "PATCH /vaults/:vaultId/items/state": () => res(200, { updated: 3 }) });
    const all = (await propose(db, "propose_paper_state", { vault_id: "00000001-0000-4000-8000-000000000001", all: true, reading_state: "read" })).proposal;
    expect(parseBody(await approve(db, all.id, routes)).data).toMatchObject({ status: "approved", result: { updated: 3 } });
    expect(seen).toHaveLength(1);
    expect(seen[0].body).toEqual({ all: true, reading_state: "read" });
  });

  it("reject runs nothing", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({ "POST /inbox": () => res(201, {}) });
    const { proposal } = await propose(db, "propose_inbox_capture", { title: "x" });
    const out = await routesMod.handleRejectProposal(db, principal, CTX, proposal.id);
    expect(parseBody(out).data.status).toBe("rejected");
    expect(seen).toEqual([]);
    expect((await approve(db, proposal.id, routes)).statusCode).toBe(409);
  });

  it("runs a proposal once even when approved twice", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({ "POST /inbox": () => res(201, {}) });
    const { proposal } = await propose(db, "propose_inbox_capture", { title: "x" });
    expect((await approve(db, proposal.id, routes)).statusCode).toBe(200);
    const again = await approve(db, proposal.id, routes);
    expect(again.statusCode).toBe(409);
    expect(parseBody(again).error.code).toBe("proposal_decided");
    expect(seen).toHaveLength(1);
  });

  it("fails cleanly when the user can no longer edit the vault", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({ "POST /vaults/:vaultId/relations": () => res(201, {}) });
    const { proposal } = await propose(db, "propose_note", { vault_id: "00000002-0000-4000-8000-000000000002", item_id: "0000000a-0000-4000-8000-00000000000a", text: "x" });
    db.tables.vault_shares.find((s) => s.vault_id === "00000002-0000-4000-8000-000000000002").role = "viewer";
    const out = parseBody(await approve(db, proposal.id, routes)).data;
    expect(out).toMatchObject({ status: "failed", error: "you can no longer change this vault" });
    expect(seen).toEqual([]);
  });

  it("fails cleanly when the paper is gone", async () => {
    const db = world();
    const { routes } = fakeRoutes({ "GET /vaults/:vaultId/items/:itemId": () => res(404, null, { code: "item_not_found", message: "Item not found" }) });
    const { proposal } = await propose(db, "propose_note", { vault_id: "00000001-0000-4000-8000-000000000001", item_id: "00000006-0000-4000-8000-000000000006", text: "x" });
    expect(parseBody(await approve(db, proposal.id, routes)).data).toMatchObject({ status: "failed", error: "Item not found" });
  });

  it("approve all applies what it can and reports each", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({
      "POST /inbox": () => res(201, {}),
      "POST /vaults/:vaultId/relations": () => res(409, null, { code: "relation_exists", message: "These papers are already linked" }),
    });
    const a = (await propose(db, "propose_inbox_capture", { title: "a" })).proposal;
    const b = (await propose(db, "propose_relation", { vault_id: "00000001-0000-4000-8000-000000000001", publication_id: "00000006-0000-4000-8000-000000000006", related_publication_id: "00000007-0000-4000-8000-000000000007", relation_type: "cites" })).proposal;
    const c = (await propose(db, "propose_inbox_capture", { title: "c" })).proposal;
    await routesMod.handleRejectProposal(db, principal, CTX, c.id);
    const out = await routesMod.handleApproveProposals(db, principal, CTX, "c1", { httpMethod: "POST", body: JSON.stringify({ proposal_ids: [a.id, b.id, c.id] }) }, { routes, userSupabase: () => userDb });
    expect(out.statusCode).toBe(200);
    expect(parseBody(out).data.map((p) => p.status)).toEqual(["approved", "failed", "rejected"]);
    expect(parseBody(out).data[1].error).toBe("These papers are already linked");
    expect(seen).toHaveLength(2);
  });

  it("keeps other users' proposals to themselves", async () => {
    const db = world();
    const { proposal } = await propose(db, "propose_inbox_capture", { title: "x" });
    const other = { ...principal, userId: "user-2" };
    expect((await routesMod.handleApproveProposal(db, other, CTX, proposal.id, { routes: [] })).statusCode).toBe(404);
    expect((await routesMod.handleRejectProposal(db, other, CTX, proposal.id)).statusCode).toBe(404);
    const batch = await routesMod.handleApproveProposals(db, other, CTX, "c1", { httpMethod: "POST", body: JSON.stringify({ proposal_ids: [proposal.id] }) }, { routes: [] });
    expect(batch.statusCode).toBe(404);
  });

  it("tells bibbi the outcome by rewriting the proposal's tool message", async () => {
    const db = world();
    const { routes } = fakeRoutes({ "POST /inbox": () => res(201, {}) });
    const { proposal } = await propose(db, "propose_inbox_capture", { title: "x" });
    await approve(db, proposal.id, routes);
    const tool = db.tables.bibbi_messages.find((m) => m.tool_call_id === proposal.tool_call_id);
    expect(JSON.parse(tool.content)).toEqual({ proposal_id: proposal.id, status: "approved", summary: "inbox: x" });
  });

  it("checks the approve-all body", async () => {
    const db = world();
    for (const body of [{}, { proposal_ids: [] }, { proposal_ids: Array.from({ length: 21 }, (_, i) => `p${i}`) }, { proposal_ids: [1] }]) {
      const out = await routesMod.handleApproveProposals(db, principal, CTX, "c1", { httpMethod: "POST", body: JSON.stringify(body) }, { routes: [] });
      expect(out.statusCode, JSON.stringify(body)).toBe(400);
    }
  });
});

describe("in the conversation", () => {
  it("lists the chat's proposals with it, and in the JSON export", async () => {
    const db = world();
    const { proposal } = await propose(db, "propose_inbox_capture", { title: "x" });
    const got = parseBody(await convoRoutes.handleGetConversation(db, principal, CTX, "c1")).data;
    expect(got.proposals).toEqual([expect.objectContaining({ id: proposal.id, kind: "inbox", status: "pending", summary: "inbox: x" })]);
    expect(got.proposals[0]).not.toHaveProperty("user_id");
    const exported = await convoRoutes.handleExportConversation(db, principal, CTX, "c1", { queryStringParameters: { format: "json" } });
    expect(JSON.parse(exported.body).proposals).toHaveLength(1);
  });
});

vi.restoreAllMocks();

describe("tags for several papers in one proposal", () => {
  const tagRoutes = () => fakeRoutes({
    "GET /vaults/:vaultId/tags": () => res(200, [{ id: "000000a0-0000-4000-8000-0000000000a0", name: "maps" }]),
    "POST /vaults/:vaultId/tags": (a) => res(201, { id: "000000a1-0000-4000-8000-0000000000a1", name: JSON.parse(a.event.body).name }),
    "POST /vaults/:vaultId/tags/apply": (a) => res(200, { item_ids: JSON.parse(a.event.body).item_ids, added_tag_ids: [], removed_tag_ids: [], created: JSON.parse(a.event.body).add_names.filter((n) => n !== "maps").map((name) => ({ id: "000000a1-0000-4000-8000-0000000000a1", name })), links_added: 0, links_removed: 0 }),
  });

  it("proposes the same tags for several papers as one card, naming them", async () => {
    const db = world();
    const out = await propose(db, "propose_tags", { vault_id: "00000001-0000-4000-8000-000000000001", item_ids: ["00000006-0000-4000-8000-000000000006", "00000007-0000-4000-8000-000000000007", "00000008-0000-4000-8000-000000000008", "00000006-0000-4000-8000-000000000006"], add: ["maps"] });
    expect(out.ok).toBe(true);
    expect(out.result.summary).toBe("tags: +maps on 3 papers: Maps beat charts?, Charts win, A third");
    expect(db.tables.bibbi_proposals).toHaveLength(1);
    expect(db.tables.bibbi_proposals[0].payload).toMatchObject({ item_ids: ["00000006-0000-4000-8000-000000000006", "00000007-0000-4000-8000-000000000007", "00000008-0000-4000-8000-000000000008"], titles: ["Maps beat charts?", "Charts win", "A third"], add: ["maps"], remove: [] });
  });

  it("refuses papers outside the vault, an empty list, and more than 50", async () => {
    const db = world();
    expect((await propose(db, "propose_tags", { vault_id: "00000001-0000-4000-8000-000000000001", item_ids: ["00000006-0000-4000-8000-000000000006", "0000000a-0000-4000-8000-00000000000a"], add: ["maps"] })).result).toMatchObject({ error: "paper_not_found" });
    expect((await propose(db, "propose_tags", { vault_id: "00000001-0000-4000-8000-000000000001", item_ids: [], add: ["maps"] })).result).toMatchObject({ error: "invalid_arguments" });
    expect((await propose(db, "propose_tags", { vault_id: "00000001-0000-4000-8000-000000000001", add: ["maps"] })).result).toMatchObject({ error: "invalid_arguments" });
    const many = Array.from({ length: 51 }, (_, i) => `p${i}`);
    expect((await propose(db, "propose_tags", { vault_id: "00000001-0000-4000-8000-000000000001", item_ids: many, add: ["maps"] })).result).toMatchObject({ error: "invalid_arguments" });
  });

  it("approving tags every paper, creating a missing tag once", async () => {
    const db = world();
    const { routes, seen } = tagRoutes();
    const { proposal } = await propose(db, "propose_tags", { vault_id: "00000001-0000-4000-8000-000000000001", item_ids: ["00000006-0000-4000-8000-000000000006", "00000007-0000-4000-8000-000000000007"], add: ["maps", "fresh"] });
    const out = await approve(db, proposal.id, routes);
    expect(parseBody(out).data.status).toBe("approved");
    expect(seen.map((s) => s.key)).toEqual(["POST /vaults/:vaultId/tags/apply"]);
    expect(seen[0].body).toEqual({ item_ids: ["00000006-0000-4000-8000-000000000006", "00000007-0000-4000-8000-000000000007"], add_names: ["maps", "fresh"], remove: [] });
    expect(db.tables.bibbi_proposals[0].result).toMatchObject({ papers: 2, created: ["fresh"] });
  });

  it("a card that only removes tags the vault no longer has approves as a no-op, without a call", async () => {
    const db = world();
    const { routes, seen } = tagRoutes();
    const { proposal } = await propose(db, "propose_tags", { vault_id: "00000001-0000-4000-8000-000000000001", item_id: "00000006-0000-4000-8000-000000000006", remove: ["gone"] });
    const out = parseBody(await approve(db, proposal.id, routes)).data;
    expect(out.status).toBe("approved");
    expect(seen.map((s) => s.key)).toEqual(["GET /vaults/:vaultId/tags"]);
    expect(db.tables.bibbi_proposals[0].result).toMatchObject({ papers: 1, attached: 0, detached: 0, created: [] });
  });

  it("counts the tags actually added, not the names given", async () => {
    const db = world();
    const { routes } = fakeRoutes({
      "POST /vaults/:vaultId/tags/apply": () => res(200, { item_ids: [], added_tag_ids: ["000000a0-0000-4000-8000-0000000000a0"], removed_tag_ids: [], created: [], links_added: 1, links_removed: 0 }),
    });
    const { proposal } = await propose(db, "propose_tags", { vault_id: "00000001-0000-4000-8000-000000000001", item_id: "00000006-0000-4000-8000-000000000006", add: ["ML", "ml"] });
    await approve(db, proposal.id, routes);
    expect(db.tables.bibbi_proposals[0].result).toMatchObject({ attached: 1 });
  });

  it("still applies a waiting proposal stored for one paper (item_id)", async () => {
    const db = world();
    const { routes, seen } = tagRoutes();
    const { proposal } = await propose(db, "propose_tags", { vault_id: "00000001-0000-4000-8000-000000000001", item_id: "00000006-0000-4000-8000-000000000006", add: ["maps"] });
    db.tables.bibbi_proposals[0].payload = { item_id: "00000006-0000-4000-8000-000000000006", add: ["maps"], remove: [] };
    expect(parseBody(await approve(db, proposal.id, routes)).data.status).toBe("approved");
    expect(seen.map((s) => s.body)).toEqual([{ item_ids: ["00000006-0000-4000-8000-000000000006"], add_names: ["maps"], remove: [] }]);
  });
});
