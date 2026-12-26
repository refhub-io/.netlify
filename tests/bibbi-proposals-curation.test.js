// bibbi proposes curated sections and a vault's visibility: owner-only, applied on approval.
// Ids are uuids, as real ones are: the routes these calls reach check them (#101). v-own = 00000001…, v-shared = 00000002…, v-other = 00000005…, p1 = 00000006…, p2 = 00000007…, p3 = 00000008…, p4 = 00000009…, s1 = 0000000a…, sec-keep = 0000000b…, sec-old = 0000000c…, sec-new = 0000000d…, sec-later = 0000000e….
import { beforeEach, describe, expect, it } from "vitest";
import { fakeDb } from "./bibbi-fake-db.js";

const { runTool } = await import("../src/bibbi/runTool.js");
const { TOOLS } = await import("../src/bibbi/tools.js");
const routesMod = await import("../src/routes/bibbi-proposals.js");
const { API_KEY_ROUTES } = await import("../src/router.js");
const { makeContext, parseBody } = await import("./helpers.js");

const CTX = makeContext();
const principal = { authType: "management_user", userId: "user-1", email: null };
const res = (statusCode, data) => ({ statusCode, headers: {}, body: JSON.stringify({ data, meta: {} }) });
const userDb = { marker: "user-scoped" };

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

// user-1 owns v-own (protected, with sections); edits v-shared (bibbi on), owned by user-2.
const world = () => fakeDb({
  vaults: [
    { id: "00000001-0000-4000-8000-000000000001", user_id: "user-1", name: "Agentic Visual Analytics!", bibbi_allowed: false, visibility: "protected", public_slug: null },
    { id: "00000002-0000-4000-8000-000000000002", user_id: "user-2", name: "lab list", bibbi_allowed: true, visibility: "protected", public_slug: null },
    { id: "00000005-0000-4000-8000-000000000005", user_id: "user-3", name: "taken", visibility: "public", public_slug: "agentic-visual-analytics" },
  ],
  vault_shares: [{ vault_id: "00000002-0000-4000-8000-000000000002", shared_with_user_id: "user-1", role: "editor" }],
  vault_sections: [
    { id: "0000000c-0000-4000-8000-00000000000c", vault_id: "00000001-0000-4000-8000-000000000001", name: "misc", description: null, position: 0 },
    { id: "0000000b-0000-4000-8000-00000000000b", vault_id: "00000001-0000-4000-8000-000000000001", name: "agents", description: null, position: 1 },
  ],
  vault_publications: [
    { id: "00000006-0000-4000-8000-000000000006", vault_id: "00000001-0000-4000-8000-000000000001", title: "Exploring Agentic Visual Analytics", section_id: "0000000b-0000-4000-8000-00000000000b", section_position: 0 },
    { id: "00000007-0000-4000-8000-000000000007", vault_id: "00000001-0000-4000-8000-000000000001", title: "BONSAI", section_id: "0000000b-0000-4000-8000-00000000000b", section_position: 1 },
    { id: "00000008-0000-4000-8000-000000000008", vault_id: "00000001-0000-4000-8000-000000000001", title: "Conditional delegation", section_id: "0000000c-0000-4000-8000-00000000000c", section_position: 0 },
    { id: "00000009-0000-4000-8000-000000000009", vault_id: "00000001-0000-4000-8000-000000000001", title: "Levels of automation", section_id: null, section_position: null },
    { id: "0000000a-0000-4000-8000-00000000000a", vault_id: "00000002-0000-4000-8000-000000000002", title: "Shared paper", section_id: null },
  ],
  bibbi_conversations: [{ id: "c1", user_id: "user-1", title: "t", vault_id: "00000001-0000-4000-8000-000000000001", created_at: new Date().toISOString(), last_message_at: new Date().toISOString() }],
  bibbi_messages: [],
  bibbi_proposals: [],
});

let callN = 0;
const call = (name, args) => ({ id: `call_${(callN += 1)}`, name, arguments: JSON.stringify(args) });
async function propose(db, name, args) {
  const c = call(name, args);
  const outcome = await runTool({ admin: db, principal, call: c, conversationId: "c1", deps: { routes: fakeRoutes({}).routes, userSupabase: () => userDb } });
  db.tables.bibbi_messages.push({ id: `m-${c.id}`, conversation_id: "c1", seq: db.tables.bibbi_messages.length + 1, role: "tool", content: JSON.stringify(outcome.result), tool_call_id: c.id, tool_name: name });
  return outcome;
}
const approve = (db, id, routes) => routesMod.handleApproveProposal(db, principal, CTX, id, { routes, userSupabase: () => userDb, today: () => "2026-12-22" });

const layout = {
  vault_id: "00000001-0000-4000-8000-000000000001",
  remove_others: true,
  sections: [
    { name: "agentic systems", description: "agents that plan and act", item_ids: ["00000006-0000-4000-8000-000000000006", "00000008-0000-4000-8000-000000000008"] },
    { section_id: "0000000b-0000-4000-8000-00000000000b", name: "mixed initiative", item_ids: ["00000007-0000-4000-8000-000000000007"] },
  ],
};

beforeEach(() => { callN = 0; });

describe("reading the layout", () => {
  it("list_sections reads a vault's sections, and papers say which section they're in", () => {
    const list = TOOLS.find((t) => t.name === "list_sections");
    expect(list?.kind).toBe("read");
    expect(list.shape([{ id: "s", name: "agents", description: null, position: 0, vault_id: "v", created_at: "x" }])).toEqual({ sections: [{ id: "s", name: "agents", description: null, position: 0 }] });
    const search = TOOLS.find((t) => t.name === "search_papers");
    expect(search.shape([{ id: "00000006-0000-4000-8000-000000000006", title: "t", section_id: "s" }], {}).papers[0].section_id).toBe("s");
    const vaults = TOOLS.find((t) => t.name === "list_vaults");
    expect(vaults.shape([{ id: "v", name: "n", permission: "owner", visibility: "public" }]).vaults[0]).toMatchObject({ visibility: "public", shared: false });
  });
});

describe("propose_sections", () => {
  it("stores the whole layout, with what it renames, places and removes, and changes nothing", async () => {
    const db = world();
    const out = await propose(db, "propose_sections", layout);
    expect(out.ok).toBe(true);
    expect(out.result).toMatchObject({ status: "pending", summary: "sections in Agentic Visual Analytics!: 2 (1 new, 1 kept), 3 papers placed, 1 removed" });
    expect(out.proposal.payload).toEqual({
      remove_others: true,
      sections: [
        { section_id: null, name: "agentic systems", description: "agents that plan and act", item_ids: ["00000006-0000-4000-8000-000000000006", "00000008-0000-4000-8000-000000000008"], titles: ["Exploring Agentic Visual Analytics", "Conditional delegation"], renamed_from: null },
        { section_id: "0000000b-0000-4000-8000-00000000000b", name: "mixed initiative", description: null, item_ids: ["00000007-0000-4000-8000-000000000007"], titles: ["BONSAI"], renamed_from: "agents" },
      ],
      removed: [{ id: "0000000c-0000-4000-8000-00000000000c", name: "misc" }],
    });
    expect(db.writes.filter((w) => w.table !== "bibbi_proposals")).toEqual([]);
  });

  it("keeps sections it leaves out when remove_others isn't set", async () => {
    const db = world();
    const out = await propose(db, "propose_sections", { vault_id: "00000001-0000-4000-8000-000000000001", sections: [{ name: "new one", item_ids: ["00000009-0000-4000-8000-000000000009"] }] });
    expect(out.proposal.payload.removed).toEqual([]);
    expect(out.result.summary).toBe("sections in Agentic Visual Analytics!: 1 (1 new), 1 paper placed");
  });

  it("is for the owner only, and checks sections and papers belong to the vault", async () => {
    const db = world();
    expect((await propose(db, "propose_sections", { vault_id: "00000002-0000-4000-8000-000000000002", sections: [{ name: "x", item_ids: ["0000000a-0000-4000-8000-00000000000a"] }] })).result.error).toBe("owner_only");
    expect((await propose(db, "propose_sections", { vault_id: "00000001-0000-4000-8000-000000000001", sections: [{ section_id: "nope", name: "x", item_ids: [] }] })).result.error).toBe("section_not_found");
    expect((await propose(db, "propose_sections", { vault_id: "00000001-0000-4000-8000-000000000001", sections: [{ name: "x", item_ids: ["0000000a-0000-4000-8000-00000000000a"] }] })).result.error).toBe("paper_not_found");
  });

  it("checks its arguments", async () => {
    const db = world();
    const bad = async (args) => (await propose(db, "propose_sections", { vault_id: "00000001-0000-4000-8000-000000000001", ...args })).result.error;
    expect(await bad({ sections: [] })).toBe("invalid_arguments");
    expect(await bad({ sections: [{ name: " ", item_ids: [] }] })).toBe("invalid_arguments");
    expect(await bad({ sections: [{ name: "a", item_ids: ["00000006-0000-4000-8000-000000000006"] }, { name: "b", item_ids: ["00000006-0000-4000-8000-000000000006"] }] })).toBe("invalid_arguments");
    expect(await bad({ sections: [{ name: "a", item_ids: ["00000006-0000-4000-8000-000000000006"] }, { name: "a", item_ids: ["00000007-0000-4000-8000-000000000007"] }] })).toBe("invalid_arguments");
    expect(await bad({ sections: Array.from({ length: 13 }, (_, i) => ({ name: `s${i}`, item_ids: [] })) })).toBe("invalid_arguments");
  });

  it("approve: creates and updates sections in order, places papers, empties what's left out, and removes only what the card listed", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({
      "POST /vaults/:vaultId/sections": () => res(201, { id: "0000000d-0000-4000-8000-00000000000d" }),
      "PATCH /vaults/:vaultId/sections/:sectionId": () => res(200, {}),
      "DELETE /vaults/:vaultId/sections/:sectionId": () => res(200, {}),
      "PATCH /vaults/:vaultId/items/:itemId": () => res(200, {}),
    });
    const { proposal } = await propose(db, "propose_sections", layout);
    // a section made after the card was shown is never removed by it
    db.tables.vault_sections.push({ id: "0000000e-0000-4000-8000-00000000000e", vault_id: "00000001-0000-4000-8000-000000000001", name: "made after", position: 5 });
    const out = await approve(db, proposal.id, routes);
    expect(parseBody(out).data).toMatchObject({ status: "approved", result: { sections: 2, placed: 3, emptied: 0, removed: 1 } });
    const keyed = seen.map((s) => `${s.key} ${JSON.stringify(s.params.sectionId ?? s.params.itemId ?? "")} ${JSON.stringify(s.body)}`);
    expect(keyed).toEqual([
      'POST /vaults/:vaultId/sections "" {"name":"agentic systems","description":"agents that plan and act","position":0}',
      'PATCH /vaults/:vaultId/sections/:sectionId "0000000b-0000-4000-8000-00000000000b" {"name":"mixed initiative","description":null,"position":1}',
      'PATCH /vaults/:vaultId/items/:itemId "00000006-0000-4000-8000-000000000006" {"section_id":"0000000d-0000-4000-8000-00000000000d","section_position":0}',
      'PATCH /vaults/:vaultId/items/:itemId "00000008-0000-4000-8000-000000000008" {"section_id":"0000000d-0000-4000-8000-00000000000d","section_position":1}',
      'PATCH /vaults/:vaultId/items/:itemId "00000007-0000-4000-8000-000000000007" {"section_id":"0000000b-0000-4000-8000-00000000000b","section_position":0}',
      'DELETE /vaults/:vaultId/sections/:sectionId "0000000c-0000-4000-8000-00000000000c" null',
    ]);
    expect(seen.every((s) => s.supabase === userDb)).toBe(true);
  });

  it("approve: a paper left out of a section it keeps is taken out of that section", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({
      "PATCH /vaults/:vaultId/sections/:sectionId": () => res(200, {}),
      "PATCH /vaults/:vaultId/items/:itemId": () => res(200, {}),
    });
    const { proposal } = await propose(db, "propose_sections", { vault_id: "00000001-0000-4000-8000-000000000001", sections: [{ section_id: "0000000b-0000-4000-8000-00000000000b", name: "agents", item_ids: ["00000006-0000-4000-8000-000000000006"] }] });
    expect(parseBody(await approve(db, proposal.id, routes)).data.result).toMatchObject({ placed: 1, emptied: 1, removed: 0 });
    expect(seen.find((s) => s.params.itemId === "00000007-0000-4000-8000-000000000007").body).toEqual({ section_id: null, section_position: 0 }); // section_position is NOT NULL
  });

  it("fails cleanly when the user no longer owns the vault", async () => {
    const db = world();
    const { proposal } = await propose(db, "propose_sections", layout);
    db.tables.vaults[0].user_id = "user-2";
    const out = parseBody(await approve(db, proposal.id, fakeRoutes({}).routes)).data;
    expect(out).toMatchObject({ status: "failed", error: "you can no longer change this vault" });
  });
});

describe("propose_visibility", () => {
  it("says what changes, for the owner only, and not to what it already is", async () => {
    const db = world();
    const pub = await propose(db, "propose_visibility", { vault_id: "00000001-0000-4000-8000-000000000001", visibility: "public" });
    expect(pub.result).toMatchObject({ status: "pending", summary: "make Agentic Visual Analytics! public: anyone can find and read it in the codex" });
    expect(pub.proposal.payload).toEqual({ visibility: "public", from: "protected" });
    expect((await propose(db, "propose_visibility", { vault_id: "00000001-0000-4000-8000-000000000001", visibility: "private" })).result.summary).toBe("make Agentic Visual Analytics! private: only you");
    expect((await propose(db, "propose_visibility", { vault_id: "00000001-0000-4000-8000-000000000001", visibility: "protected" })).result.error).toBe("already_set");
    expect((await propose(db, "propose_visibility", { vault_id: "00000002-0000-4000-8000-000000000002", visibility: "public" })).result.error).toBe("owner_only");
    expect((await propose(db, "propose_visibility", { vault_id: "00000001-0000-4000-8000-000000000001", visibility: "everyone" })).result.error).toBe("invalid_arguments");
  });

  it("approve public: a web address from the name, skipping one that's taken", async () => {
    const db = world();
    const { routes, seen } = fakeRoutes({ "PATCH /vaults/:vaultId/visibility": () => res(200, {}) });
    const { proposal } = await propose(db, "propose_visibility", { vault_id: "00000001-0000-4000-8000-000000000001", visibility: "public" });
    expect(parseBody(await approve(db, proposal.id, routes)).data.status).toBe("approved");
    expect(seen[0]).toMatchObject({ params: { vaultId: "00000001-0000-4000-8000-000000000001" }, body: { visibility: "public", public_slug: "agentic-visual-analytics-2" }, supabase: userDb });
  });

  it("approve public keeps a web address the vault already has; private sends none", async () => {
    const db = world();
    db.tables.vaults[0].public_slug = "my-slug";
    const { routes, seen } = fakeRoutes({ "PATCH /vaults/:vaultId/visibility": () => res(200, {}) });
    const pub = (await propose(db, "propose_visibility", { vault_id: "00000001-0000-4000-8000-000000000001", visibility: "public" })).proposal;
    await approve(db, pub.id, routes);
    const priv = (await propose(db, "propose_visibility", { vault_id: "00000001-0000-4000-8000-000000000001", visibility: "private" })).proposal;
    await approve(db, priv.id, routes);
    expect(seen.map((s) => s.body)).toEqual([{ visibility: "public", public_slug: "my-slug" }, { visibility: "private" }]);
  });
});
