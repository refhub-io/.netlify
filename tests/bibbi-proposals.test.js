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
    { id: "v-own", user_id: "user-1", name: "maps vs charts", bibbi_allowed: false },
    { id: "v-shared", user_id: "user-2", name: "lab list", bibbi_allowed: true },
    { id: "v-view", user_id: "user-2", name: "read only", bibbi_allowed: true },
    { id: "v-closed", user_id: "user-2", name: "closed", bibbi_allowed: false },
  ],
  vault_shares: [
    { vault_id: "v-shared", shared_with_user_id: "user-1", role: "editor" },
    { vault_id: "v-view", shared_with_user_id: "user-1", role: "viewer" },
    { vault_id: "v-closed", shared_with_user_id: "user-1", role: "editor" },
  ],
  vault_publications: [
    { id: "p1", vault_id: "v-own", title: "Maps beat charts?", notes: "mine" },
    { id: "p2", vault_id: "v-own", title: "Charts win" },
    { id: "p3", vault_id: "v-own", title: "A third" },
    { id: "s1", vault_id: "v-shared", title: "Shared paper" },
    { id: "w1", vault_id: "v-view", title: "View only paper" },
  ],
  bibbi_conversations: [
    { id: "c1", user_id: "user-1", title: "t", vault_id: "v-own", created_at: new Date().toISOString(), last_message_at: new Date().toISOString() },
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
    const out = await propose(db, "propose_tags", { vault_id: "v-own", item_id: "p1", add: ["maps", "Perception"], remove: ["old"] }, { routes });
    expect(out.ok).toBe(true);
    expect(out.result).toMatchObject({ status: "pending", summary: "tags: +maps +Perception −old on Maps beat charts?", message: "waiting for the user to approve" });
    expect(out.proposal).toMatchObject({ kind: "tags", vault_id: "v-own", status: "pending", tool_call_id: "call_1" });
    expect(db.tables.bibbi_proposals).toHaveLength(1);
    expect(seen).toEqual([]);
  });

  it("summarise each kind", async () => {
    const db = world();
    expect((await propose(db, "propose_relation", { vault_id: "v-own", publication_id: "p1", related_publication_id: "p2", relation_type: "contradicts" })).result.summary)
      .toBe("relation: Maps beat charts? contradicts Charts win");
    expect((await propose(db, "propose_inbox_capture", { doi: "10.1145/3290605.3300234" })).result.summary).toBe("inbox: 10.1145/3290605.3300234");
    expect((await propose(db, "propose_inbox_capture", { title: "Visual Encoding Ranked" })).result.summary).toBe("inbox: Visual Encoding Ranked");
    expect((await propose(db, "propose_note", { vault_id: "v-own", item_id: "p1", text: "within-subjects, n=24" })).result.summary).toBe("note on Maps beat charts?");
    expect((await propose(db, "propose_paper_state", { vault_id: "v-own", all: true, reading_state: "read" })).result.summary).toBe("mark 3 papers in maps vs charts as read");
    expect((await propose(db, "propose_paper_state", { vault_id: "v-own", item_ids: ["p2"], important: true })).result.summary).toBe("star Charts win");
    expect((await propose(db, "propose_paper_state", { vault_id: "v-own", item_ids: ["p1", "p2"], important: false, reading_state: "skimmed" })).result.summary)
      .toBe("unstar and mark as skimmed 2 papers in maps vs charts");
  });

  it("work on a shared vault the user edits and whose owner allows bibbi", async () => {
    const out = await propose(world(), "propose_note", { vault_id: "v-shared", item_id: "s1", text: "x" });
    expect(out.ok).toBe(true);
  });

  it("refuse a viewer, a vault bibbi can't read, and a paper outside the vault", async () => {
    const db = world();
    expect((await propose(db, "propose_note", { vault_id: "v-view", item_id: "w1", text: "x" })).result.error).toBe("read_only_vault");
    expect((await propose(db, "propose_note", { vault_id: "v-closed", item_id: "x", text: "x" })).result.error).toBe("vault_not_available");
    expect((await propose(db, "propose_note", { vault_id: "v-own", item_id: "s1", text: "x" })).result.error).toBe("paper_not_found");
    expect((await propose(db, "propose_paper_state", { vault_id: "v-own", item_ids: ["p1", "s1"], reading_state: "read" })).result.error).toBe("paper_not_found");
    expect(db.tables.bibbi_proposals).toHaveLength(0);
  });

  it("check their arguments", async () => {
    const db = world();
    const bad = [
      ["propose_tags", { vault_id: "v-own", item_id: "p1" }],
      ["propose_tags", { vault_id: "v-own", item_id: "p1", add: ["x".repeat(51)] }],
      ["propose_tags", { vault_id: "v-own", item_id: "p1", add: Array.from({ length: 11 }, (_, i) => `t${i}`) }],
      ["propose_relation", { vault_id: "v-own", publication_id: "p1", related_publication_id: "p1", relation_type: "cites" }],
      ["propose_relation", { vault_id: "v-own", publication_id: "p1", related_publication_id: "p2", relation_type: "likes" }],
      ["propose_inbox_capture", {}],
      ["propose_inbox_capture", { doi: "10.1/x", title: "both" }],
      ["propose_note", { vault_id: "v-own", item_id: "p1", text: "x".repeat(2001) }],
      ["propose_paper_state", { vault_id: "v-own", all: true }],
      ["propose_paper_state", { vault_id: "v-own", reading_state: "read" }],
      ["propose_paper_state", { vault_id: "v-own", all: true, item_ids: ["p1"], reading_state: "read" }],
      ["propose_paper_state", { vault_id: "v-own", all: true, reading_state: "finished" }],
    ];
    for (const [name, args] of bad) expect((await propose(db, name, args)).result.error, `${name} ${JSON.stringify(args)}`).toBe("invalid_arguments");
    expect(db.tables.bibbi_proposals).toHaveLength(0);
  });
});

describe("approving and rejecting", () => {
  it("approve tags: creates missing tags, matches existing ones ignoring case, attaches and detaches as the user", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({
      "GET /vaults/:vaultId/tags": () => res(200, [{ id: "t-maps", name: "Maps" }, { id: "t-old", name: "old" }]),
      "POST /vaults/:vaultId/tags": (a) => res(201, { id: "t-new", name: JSON.parse(a.event.body).name }),
      "POST /vaults/:vaultId/tags/attach": () => res(200, {}),
      "POST /vaults/:vaultId/tags/detach": () => res(200, {}),
    });
    const { proposal } = await propose(db, "propose_tags", { vault_id: "v-own", item_id: "p1", add: ["maps", "perception"], remove: ["OLD", "never-was"] });
    const out = await approve(db, proposal.id, routes);
    expect(out.statusCode).toBe(200);
    expect(parseBody(out).data).toMatchObject({ status: "approved", decided_at: expect.any(String) });
    expect(seen.map((s) => s.key)).toEqual(["GET /vaults/:vaultId/tags", "POST /vaults/:vaultId/tags", "POST /vaults/:vaultId/tags/attach", "POST /vaults/:vaultId/tags/detach"]);
    expect(seen[1].body).toEqual({ name: "perception" });
    expect(seen[2].body).toEqual({ item_id: "p1", tag_ids: ["t-maps", "t-new"] });
    expect(seen[3].body).toEqual({ item_id: "p1", tag_ids: ["t-old"] });
    expect(seen.every((s) => s.supabase === userDb)).toBe(true);
  });

  it("approve a relation and an inbox capture through their routes", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({ "POST /vaults/:vaultId/relations": () => res(201, { id: "r1" }), "POST /inbox": () => res(201, { id: "i1" }) });
    const rel = (await propose(db, "propose_relation", { vault_id: "v-own", publication_id: "p1", related_publication_id: "p2", relation_type: "extends" })).proposal;
    const inbox = (await propose(db, "propose_inbox_capture", { doi: "10.1/x" })).proposal;
    expect(parseBody(await approve(db, rel.id, routes)).data.status).toBe("approved");
    expect(parseBody(await approve(db, inbox.id, routes)).data.status).toBe("approved");
    expect(seen[0]).toMatchObject({ params: { vaultId: "v-own" }, body: { publication_id: "p1", related_publication_id: "p2", relation_type: "extends" } });
    expect(seen[1].body).toEqual({ source_type: "doi", source_ref: "10.1/x" });
  });

  it("approve a note: reads the paper's notes and appends under bibbi's heading", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({
      "GET /vaults/:vaultId/items/:itemId": () => res(200, { id: "p1", notes: "mine" }),
      "PATCH /vaults/:vaultId/items/:itemId": () => res(200, { id: "p1" }),
    });
    const { proposal } = await propose(db, "propose_note", { vault_id: "v-own", item_id: "p1", text: "within-subjects, n=24" });
    expect(parseBody(await approve(db, proposal.id, routes)).data.status).toBe("approved");
    expect(seen[1].body).toEqual({ notes: "mine\n\n## bibbi's research notes\n\n*2026-12-22* — within-subjects, n=24\n" });
  });

  it("approve paper states: one bulk update, for all papers or chosen ones", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({ "PATCH /vaults/:vaultId/items/state": () => res(200, { updated: 3 }) });
    const all = (await propose(db, "propose_paper_state", { vault_id: "v-own", all: true, reading_state: "read" })).proposal;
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
    const { proposal } = await propose(db, "propose_note", { vault_id: "v-shared", item_id: "s1", text: "x" });
    db.tables.vault_shares.find((s) => s.vault_id === "v-shared").role = "viewer";
    const out = parseBody(await approve(db, proposal.id, routes)).data;
    expect(out).toMatchObject({ status: "failed", error: "you can no longer change this vault" });
    expect(seen).toEqual([]);
  });

  it("fails cleanly when the paper is gone", async () => {
    const db = world();
    const { routes } = fakeRoutes({ "GET /vaults/:vaultId/items/:itemId": () => res(404, null, { code: "item_not_found", message: "Item not found" }) });
    const { proposal } = await propose(db, "propose_note", { vault_id: "v-own", item_id: "p1", text: "x" });
    expect(parseBody(await approve(db, proposal.id, routes)).data).toMatchObject({ status: "failed", error: "Item not found" });
  });

  it("approve all applies what it can and reports each", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({
      "POST /inbox": () => res(201, {}),
      "POST /vaults/:vaultId/relations": () => res(409, null, { code: "relation_exists", message: "These papers are already linked" }),
    });
    const a = (await propose(db, "propose_inbox_capture", { title: "a" })).proposal;
    const b = (await propose(db, "propose_relation", { vault_id: "v-own", publication_id: "p1", related_publication_id: "p2", relation_type: "cites" })).proposal;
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
    "GET /vaults/:vaultId/tags": () => res(200, [{ id: "t-maps", name: "maps" }]),
    "POST /vaults/:vaultId/tags": (a) => res(201, { id: "t-new", name: JSON.parse(a.event.body).name }),
    "POST /vaults/:vaultId/tags/attach": () => res(200, {}),
    "POST /vaults/:vaultId/tags/detach": () => res(200, {}),
  });

  it("proposes the same tags for several papers as one card, naming them", async () => {
    const db = world();
    const out = await propose(db, "propose_tags", { vault_id: "v-own", item_ids: ["p1", "p2", "p3", "p1"], add: ["maps"] });
    expect(out.ok).toBe(true);
    expect(out.result.summary).toBe("tags: +maps on 3 papers: Maps beat charts?, Charts win, A third");
    expect(db.tables.bibbi_proposals).toHaveLength(1);
    expect(db.tables.bibbi_proposals[0].payload).toMatchObject({ item_ids: ["p1", "p2", "p3"], titles: ["Maps beat charts?", "Charts win", "A third"], add: ["maps"], remove: [] });
  });

  it("refuses papers outside the vault, an empty list, and more than 50", async () => {
    const db = world();
    expect((await propose(db, "propose_tags", { vault_id: "v-own", item_ids: ["p1", "s1"], add: ["maps"] })).result).toMatchObject({ error: "paper_not_found" });
    expect((await propose(db, "propose_tags", { vault_id: "v-own", item_ids: [], add: ["maps"] })).result).toMatchObject({ error: "invalid_arguments" });
    expect((await propose(db, "propose_tags", { vault_id: "v-own", add: ["maps"] })).result).toMatchObject({ error: "invalid_arguments" });
    const many = Array.from({ length: 51 }, (_, i) => `p${i}`);
    expect((await propose(db, "propose_tags", { vault_id: "v-own", item_ids: many, add: ["maps"] })).result).toMatchObject({ error: "invalid_arguments" });
  });

  it("approving tags every paper, creating a missing tag once", async () => {
    const db = world();
    const { routes, seen } = tagRoutes();
    const { proposal } = await propose(db, "propose_tags", { vault_id: "v-own", item_ids: ["p1", "p2"], add: ["maps", "fresh"] });
    const out = await approve(db, proposal.id, routes);
    expect(parseBody(out).data.status).toBe("approved");
    expect(seen.filter((s) => s.key === "POST /vaults/:vaultId/tags").map((s) => s.body)).toEqual([{ name: "fresh" }]);
    expect(seen.filter((s) => s.key === "POST /vaults/:vaultId/tags/attach").map((s) => s.body)).toEqual([
      { item_id: "p1", tag_ids: ["t-maps", "t-new"] },
      { item_id: "p2", tag_ids: ["t-maps", "t-new"] },
    ]);
    expect(db.tables.bibbi_proposals[0].result).toMatchObject({ papers: 2, created: ["fresh"] });
  });

  it("still applies a waiting proposal stored for one paper (item_id)", async () => {
    const db = world();
    const { routes, seen } = tagRoutes();
    const { proposal } = await propose(db, "propose_tags", { vault_id: "v-own", item_id: "p1", add: ["maps"] });
    db.tables.bibbi_proposals[0].payload = { item_id: "p1", add: ["maps"], remove: [] };
    expect(parseBody(await approve(db, proposal.id, routes)).data.status).toBe("approved");
    expect(seen.filter((s) => s.key === "POST /vaults/:vaultId/tags/attach").map((s) => s.body)).toEqual([{ item_id: "p1", tag_ids: ["t-maps"] }]);
  });
});
