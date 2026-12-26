import { describe, expect, it } from "vitest";
import { fakeDb } from "./bibbi-fake-db.js";
import { makeContext, parseBody } from "./helpers.js";
import { handleUpdateItemStates } from "../src/routes/items-state.js";
import { expectRouteOutput } from "./helpers/output.js";

const CTX = makeContext();
const as = (userId) => ({ authType: "management_user", userId, email: null });
const ev = (body) => ({ httpMethod: "PATCH", headers: {}, body: JSON.stringify(body), isBase64Encoded: false, queryStringParameters: null });

// alex owns v1 (three papers) and v2; lin edits v1; sara views v1.
const world = () => fakeDb({
  vaults: [
    { id: "v1", user_id: "alex", name: "lab", visibility: "protected", archived_at: null },
    { id: "v2", user_id: "alex", name: "other", visibility: "private", archived_at: null },
  ],
  vault_shares: [
    { vault_id: "v1", shared_with_user_id: "lin", role: "editor" },
    { vault_id: "v1", shared_with_user_id: "sara", role: "viewer" },
  ],
  vault_publications: [
    { id: "p1", vault_id: "v1", reading_state: "unread", important: false },
    { id: "p2", vault_id: "v1", reading_state: "skimmed", important: false },
    { id: "p3", vault_id: "v1", reading_state: "unread", important: true },
    { id: "q1", vault_id: "v2", reading_state: "unread", important: false },
  ],
});
const state = (db, id) => db.tables.vault_publications.find((p) => p.id === id);

describe("PATCH /vaults/:vaultId/items/state", () => {
  it("marks every paper in the vault as read in one update, and only that vault's", async () => {
    const db = world();
    const res = await handleUpdateItemStates(db, as("alex"), CTX, "v1", ev({ all: true, reading_state: "read" }));
    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleUpdateItemStates", res);
    expect(parseBody(res).data).toEqual({ updated: 3 });
    expect(["p1", "p2", "p3"].map((id) => state(db, id).reading_state)).toEqual(["read", "read", "read"]);
    expect(state(db, "q1").reading_state).toBe("unread");
    expect(db.writes.filter((w) => w.table === "vault_publications" && w.op === "update")).toHaveLength(1);
  });

  it("stars or unstars chosen papers, as an editor", async () => {
    const db = world();
    const res = await handleUpdateItemStates(db, as("lin"), CTX, "v1", ev({ item_ids: ["p1", "p2"], important: true }));
    expect(parseBody(res).data).toEqual({ updated: 2 });
    expect([state(db, "p1").important, state(db, "p2").important, state(db, "p3").important]).toEqual([true, true, true]);
  });

  it("refuses a viewer", async () => {
    const res = await handleUpdateItemStates(world(), as("sara"), CTX, "v1", ev({ all: true, reading_state: "read" }));
    expect(res.statusCode).toBe(403);
  });

  it("refuses papers that aren't in the vault, changing nothing", async () => {
    const db = world();
    const res = await handleUpdateItemStates(db, as("alex"), CTX, "v1", ev({ item_ids: ["p1", "q1"], reading_state: "read" }));
    expect(res.statusCode).toBe(404);
    expect(parseBody(res).error.code).toBe("item_not_found");
    expect(state(db, "p1").reading_state).toBe("unread");
  });

  it("checks the body", async () => {
    const bad = [
      {},
      { all: true },
      { all: true, reading_state: "finished" },
      { all: true, important: "yes" },
      { item_ids: [], reading_state: "read" },
      { item_ids: ["p1"], all: true, reading_state: "read" },
      { item_ids: Array.from({ length: 501 }, (_, i) => `p${i}`), reading_state: "read" },
      { item_ids: [42], reading_state: "read" },
    ];
    for (const body of bad) {
      const res = await handleUpdateItemStates(world(), as("alex"), CTX, "v1", ev(body));
      expect(res.statusCode, JSON.stringify(body).slice(0, 80)).toBe(400);
    }
  });
});

describe("routing", () => {
  it("sends /items/state to the bulk route, not to a paper called 'state'", async () => {
    const { API_KEY_ROUTES, matchRoute } = await import("../src/router.js");
    expect(matchRoute(API_KEY_ROUTES, "PATCH", ["vaults", "v1", "items", "state"]).route.path).toBe("/vaults/:vaultId/items/state");
    expect(matchRoute(API_KEY_ROUTES, "PATCH", ["vaults", "v1", "items", "p1"]).route.path).toBe("/vaults/:vaultId/items/:itemId");
  });
});
