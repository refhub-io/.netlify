import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "./bibbi-fake-db.js";

const convo = await import("../src/bibbi/conversations.js");
const { conversationToMarkdown } = await import("../src/bibbi/exportConversation.js");
const routes = await import("../src/routes/bibbi-conversations.js");
const { makeContext, parseBody } = await import("./helpers.js");

const CTX = makeContext();
const principal = { authType: "management_user", userId: "user-1", email: null };
const ev = (method, body = null, query = null) => ({ httpMethod: method, headers: {}, body: body === null ? null : JSON.stringify(body), isBase64Encoded: false, queryStringParameters: query });
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();

const world = () => fakeDb({
  vaults: [
    { id: "vault-own", user_id: "user-1", name: "maps vs charts" },
    { id: "vault-other", user_id: "user-2", name: "someone else's" },
  ],
  vault_publications: [
    { id: "item-1", vault_id: "vault-own", title: "Maps beat charts?" },
    { id: "item-2", vault_id: "vault-other", title: "Not yours" },
  ],
  bibbi_conversations: [
    { id: "c-live", user_id: "user-1", title: "live", vault_id: "vault-own", created_at: daysAgo(2), last_message_at: daysAgo(1) },
    { id: "c-old", user_id: "user-1", title: "old", vault_id: null, created_at: daysAgo(9), last_message_at: daysAgo(8) },
    { id: "c-theirs", user_id: "user-2", title: "theirs", vault_id: null, created_at: daysAgo(1), last_message_at: daysAgo(1) },
  ],
  bibbi_messages: [],
});

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-21T12:00:00Z")); });
afterEach(() => { vi.useRealTimers(); });

describe("conversations", () => {
  it("creates a chat about a vault the user owns, or about none, and refuses anyone else's vault", async () => {
    const db = world();
    const scoped = await routes.handleCreateConversation(db, principal, CTX, ev("POST", { vault_id: "vault-own" }));
    expect(scoped.statusCode).toBe(201);
    expect(parseBody(scoped).data).toMatchObject({ vault_id: "vault-own", title: "" });
    expect(parseBody(scoped).data).not.toHaveProperty("user_id");
    expect((await routes.handleCreateConversation(db, principal, CTX, ev("POST", {}))).statusCode).toBe(201);
    const theirs = await routes.handleCreateConversation(db, principal, CTX, ev("POST", { vault_id: "vault-other" }));
    expect(theirs.statusCode).toBe(404);
    expect(parseBody(theirs).error.code).toBe("vault_not_found");
    expect((await routes.handleCreateConversation(db, principal, CTX, ev("POST", { vault_id: 42 }))).statusCode).toBe(400);
  });

  it("takes a title when starting a chat, by rename's rules (refhub-io/.netlify#101)", async () => {
    const db = world();
    const named = await routes.handleCreateConversation(db, principal, CTX, ev("POST", { vault_id: "vault-own", title: "  attention   kernels " }));
    expect(named.statusCode).toBe(201);
    expect(parseBody(named).data.title).toBe("attention kernels");
    const tooLong = await routes.handleCreateConversation(db, principal, CTX, ev("POST", { title: "x".repeat(121) }));
    expect(tooLong.statusCode).toBe(400);
    expect(parseBody(tooLong).error.code).toBe("invalid_title");
  });

  it("lists only the user's live chats, newest first, with when each will be deleted", async () => {
    const db = world();
    db.tables.bibbi_conversations.push({ id: "c-newer", user_id: "user-1", title: "newer", vault_id: null, created_at: daysAgo(0), last_message_at: daysAgo(0) });
    const list = parseBody(await routes.handleListConversations(db, principal, CTX)).data;
    expect(list.map((c) => c.id)).toEqual(["c-newer", "c-live"]);
    const live = list.find((c) => c.id === "c-live");
    expect(new Date(live.expires_at).getTime() - new Date(live.last_message_at).getTime()).toBe(7 * 86400000);
  });

  it("treats an expired chat and another user's chat as not found everywhere", async () => {
    const db = world();
    for (const id of ["c-old", "c-theirs", "nope"]) {
      expect((await routes.handleGetConversation(db, principal, CTX, id)).statusCode, id).toBe(404);
      expect((await routes.handleDeleteConversation(db, principal, CTX, id)).statusCode, id).toBe(404);
      const exported = await routes.handleExportConversation(db, principal, CTX, id, ev("GET", null, { format: "json" }));
      expect(exported.statusCode, id).toBe(404);
      expect(parseBody(exported).error.code).toBe("conversation_not_found");
    }
    expect(db.tables.bibbi_conversations.map((c) => c.id)).toContain("c-theirs");
  });

  it("renames the user's own chat, trimmed, and a name stays after the next message", async () => {
    const db = world();
    const res = await routes.handleRenameConversation(db, principal, CTX, "c-live", ev("PATCH", { title: "  maps vs charts  " }));
    expect(res.statusCode).toBe(200);
    expect(parseBody(res).data.title).toBe("maps vs charts");
    expect(db.tables.bibbi_conversations.find((c) => c.id === "c-live").title).toBe("maps vs charts");
    await convo.appendMessage(db, "c-live", { role: "user", content: "a new question" });
    expect(db.tables.bibbi_conversations.find((c) => c.id === "c-live").title).toBe("maps vs charts");
  });

  it("refuses an empty, too long or non-text name, and another user's or an expired chat", async () => {
    const db = world();
    for (const title of ["", "   ", "x".repeat(121), 42, null]) {
      const res = await routes.handleRenameConversation(db, principal, CTX, "c-live", ev("PATCH", { title }));
      expect(res.statusCode, String(title)).toBe(400);
      expect(parseBody(res).error.code).toBe("invalid_title");
    }
    for (const id of ["c-old", "c-theirs"]) {
      expect((await routes.handleRenameConversation(db, principal, CTX, id, ev("PATCH", { title: "mine now" }))).statusCode, id).toBe(404);
    }
    expect(db.tables.bibbi_conversations.find((c) => c.id === "c-theirs").title).not.toBe("mine now");
  });

  it("deletes the user's own chat", async () => {
    const db = world();
    expect((await routes.handleDeleteConversation(db, principal, CTX, "c-live")).statusCode).toBe(200);
    expect(db.tables.bibbi_conversations.map((c) => c.id)).not.toContain("c-live");
  });
});

describe("appendMessage", () => {
  it("numbers messages, names the chat after its first user message once, and bumps last_message_at", async () => {
    const db = world();
    db.tables.bibbi_conversations.find((c) => c.id === "c-live").title = "";
    const long = "which papers in this vault compare maps and charts for spotting patterns quickly?";
    const m1 = await convo.appendMessage(db, "c-live", { role: "user", content: long });
    const m2 = await convo.appendMessage(db, "c-live", { role: "assistant", content: "let me look", reasoning: "hmm", tool_calls: [{ id: "call_1", name: "list_vaults", arguments: "{}" }] });
    const m3 = await convo.appendMessage(db, "c-live", { role: "user", content: "another question" });
    expect([m1.seq, m2.seq, m3.seq]).toEqual([1, 2, 3]);
    const row = db.tables.bibbi_conversations.find((c) => c.id === "c-live");
    expect(row.title).toBe(long.slice(0, 60));
    expect(row.last_message_at).toBe("2026-12-21T12:00:00.000Z");
    expect(m2).toMatchObject({ reasoning: "hmm", tool_calls: [{ id: "call_1" }] });
  });

  it("names a chat with a mention after the mentioned paper's title, not its marker", async () => {
    const db = world();
    db.tables.bibbi_conversations.find((c) => c.id === "c-live").title = "";
    await convo.appendMessage(db, "c-live", { role: "user", content: "future work in [[item:item-1]] and [[item:gone]]?" });
    expect(db.tables.bibbi_conversations.find((c) => c.id === "c-live").title).toBe("future work in @Maps beat charts? and @paper?");
  });

  it("never names a chat after a paper in a vault bibbi can't read for its owner", async () => {
    const db = world();
    db.tables.bibbi_conversations.find((c) => c.id === "c-live").title = "";
    await convo.appendMessage(db, "c-live", { role: "user", content: "what about [[item:item-2]]" });
    expect(db.tables.bibbi_conversations.find((c) => c.id === "c-live").title).toBe("what about @paper");
  });

  it("retries a clash on seq a few times when several writes land at once", async () => {
    const db = world();
    const realFrom = db.from;
    let clashes = 3;
    db.from = (table) => {
      const builder = realFrom(table);
      if (table !== "bibbi_messages") return builder;
      const realInsert = builder.insert;
      builder.insert = (payload) => {
        if (clashes > 0) { clashes -= 1; return { select: () => ({ single: async () => ({ data: null, error: { code: "23505", message: "duplicate key value violates unique constraint \"bibbi_messages_conversation_id_seq_key\"" } }) }) }; }
        return realInsert(payload);
      };
      return builder;
    };
    const m = await convo.appendMessage(db, "c-live", { role: "user", content: "hi" });
    expect(m.seq).toBe(1);
    expect(clashes).toBe(0);
  });

  it("stores a tool result cut to 12 000 characters", async () => {
    const db = world();
    const m = await convo.appendMessage(db, "c-live", { role: "tool", content: "x".repeat(20000), tool_call_id: "call_1", tool_name: "search_papers" });
    expect(m.content.length).toBeLessThanOrEqual(12000 + 20);
    expect(m.content.endsWith("…[truncated]")).toBe(true);
  });

  it("stores a long JSON tool result as valid JSON that fits", async () => {
    const db = world();
    const papers = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, title: `paper ${i}`, abstract: "a".repeat(900) }));
    const m = await convo.appendMessage(db, "c-live", { role: "tool", content: JSON.stringify({ papers, total: 20 }), tool_call_id: "call_2", tool_name: "search_papers" });
    expect(m.content.length).toBeLessThanOrEqual(12000);
    expect(JSON.parse(m.content).papers).toHaveLength(20);
  });
});

describe("export", () => {
  const messages = [
    { seq: 1, role: "user", content: "which paper?" },
    { seq: 2, role: "assistant", content: "", tool_calls: [{ id: "call_1", name: "search_papers", arguments: "{\"q\":\"maps\"}" }] },
    { seq: 3, role: "tool", content: "{}", tool_call_id: "call_1", tool_name: "search_papers" },
    { seq: 4, role: "assistant", content: "this one [[item:item-1|p.4]], not [[item:item-2]].", reasoning: "thinking hard" },
  ];

  it("writes markdown turns with tool calls and citations resolved to titles the user can see", () => {
    const md = conversationToMarkdown({ title: "which paper?", created_at: "2026-12-20T10:00:00Z" }, messages, new Map([["item-1", "Maps beat charts?"]]));
    expect(md).toContain("**you:** which paper?");
    expect(md).toContain("> // search_papers {\"q\":\"maps\"}");
    expect(md).toContain("**bibbi:** this one *Maps beat charts?* (p.4), not [[item:item-2]].");
    expect(md).not.toContain("thinking hard");
  });

  it("downloads markdown or json, and refuses another format", async () => {
    const db = world();
    db.tables.bibbi_messages.push(...messages.map((m) => ({ ...m, conversation_id: "c-live", id: `m${m.seq}` })));
    const md = await routes.handleExportConversation(db, principal, CTX, "c-live", ev("GET", null, { format: "markdown" }));
    expect(md.statusCode).toBe(200);
    expect(md.headers["content-type"]).toMatch(/^text\/markdown/);
    expect(md.headers["content-disposition"]).toBe('attachment; filename="bibbi-live-2026-12-21.md"');
    expect(md.body).toContain("*Maps beat charts?*");
    expect(md.body).not.toContain("Not yours");
    const json = await routes.handleExportConversation(db, principal, CTX, "c-live", ev("GET", null, { format: "json" }));
    expect(json.headers["content-disposition"]).toBe('attachment; filename="bibbi-live-2026-12-21.json"');
    expect(JSON.parse(json.body).messages).toHaveLength(4);
    expect((await routes.handleExportConversation(db, principal, CTX, "c-live", ev("GET", null, { format: "pdf" }))).statusCode).toBe(400);
  });
});

describe("daily cleanup", () => {
  it("deletes only chats whose last message is more than 7 days old", async () => {
    const db = world();
    const deleted = await convo.deleteExpiredConversations(db);
    expect(db.tables.bibbi_conversations.map((c) => c.id).sort()).toEqual(["c-live", "c-theirs"]);
    expect(deleted).toBe(1);
  });

  it("is a scheduled function that runs daily", async () => {
    const mod = await import("../functions/bibbi-cleanup.mjs");
    expect(mod.config).toEqual({ schedule: "@daily" });
  });
});

describe("shared vaults (owner opt-in)", () => {
  // user-1 owns vault-own (switch off: owners don't need it). user-2 shares vault-open (bibbi on) with
  // user-1 as viewer and vault-closed (bibbi off) as editor; vault-public is public, not shared;
  // vault-email is on but shared only to an email that isn't linked to user-1.
  const shared = () => fakeDb({
    vaults: [
      { id: "vault-own", user_id: "user-1", name: "mine", bibbi_allowed: false, visibility: "private" },
      { id: "vault-open", user_id: "user-2", name: "open to bibbi", bibbi_allowed: true, visibility: "private" },
      { id: "vault-closed", user_id: "user-2", name: "closed to bibbi", bibbi_allowed: false, visibility: "private" },
      { id: "vault-public", user_id: "user-2", name: "public", bibbi_allowed: true, visibility: "public" },
      { id: "vault-email", user_id: "user-2", name: "email share", bibbi_allowed: true, visibility: "private" },
    ],
    vault_shares: [
      { vault_id: "vault-open", shared_with_user_id: "user-1", role: "viewer" },
      { vault_id: "vault-closed", shared_with_user_id: "user-1", role: "editor" },
      { vault_id: "vault-email", shared_with_user_id: null, shared_with_email: "one@example.org", role: "editor" },
    ],
    vault_publications: [
      { id: "item-open", vault_id: "vault-open", title: "Shared and allowed" },
      { id: "item-closed", vault_id: "vault-closed", title: "Shared, not allowed" },
    ],
    bibbi_conversations: [
      { id: "c-open", user_id: "user-1", title: "open", vault_id: "vault-open", created_at: daysAgo(1), last_message_at: daysAgo(0) },
    ],
    bibbi_messages: [],
  });

  it("reads the user's own vault whatever the switch says", async () => {
    expect(await convo.getReadableVault(shared(), "user-1", "vault-own")).toEqual({ id: "vault-own", name: "mine", owned: true });
  });

  it("reads a vault shared with the user when the owner allows bibbi", async () => {
    expect(await convo.getReadableVault(shared(), "user-1", "vault-open")).toEqual({ id: "vault-open", name: "open to bibbi", owned: false });
  });

  it("refuses a shared vault when bibbi isn't allowed, even for an editor", async () => {
    expect(await convo.getReadableVault(shared(), "user-1", "vault-closed")).toBeNull();
  });

  it("doesn't count a public vault the user isn't a member of", async () => {
    expect(await convo.getReadableVault(shared(), "user-1", "vault-public")).toBeNull();
  });

  it("refuses a share made by email that isn't linked to the user", async () => {
    expect(await convo.getReadableVault(shared(), "user-1", "vault-email")).toBeNull();
    expect(await convo.getReadableVault(shared(), "user-1", "vault-missing")).toBeNull();
  });

  it("lists the vaults bibbi may read: owned, and shared ones that allow it", async () => {
    expect((await convo.listReadableVaultIds(shared(), "user-1")).sort()).toEqual(["vault-open", "vault-own"]);
  });

  it("starts a chat about an allowed shared vault and refuses one that isn't allowed", async () => {
    const db = shared();
    expect((await routes.handleCreateConversation(db, principal, CTX, ev("POST", { vault_id: "vault-open" }))).statusCode).toBe(201);
    const closed = await routes.handleCreateConversation(db, principal, CTX, ev("POST", { vault_id: "vault-closed" }));
    expect(closed.statusCode).toBe(404);
    expect(parseBody(closed).error).toMatchObject({
      code: "vault_not_found",
      message: "bibbi can only be about a vault you own or one shared with you that allows bibbi",
    });
  });

  it("exports titles of papers cited from an allowed shared vault, not from one that isn't", async () => {
    const db = shared();
    db.tables.bibbi_messages.push(
      { id: "m1", conversation_id: "c-open", seq: 1, role: "user", content: "which?", created_at: daysAgo(0) },
      { id: "m2", conversation_id: "c-open", seq: 2, role: "assistant", content: "[[item:item-open]] and [[item:item-closed]]", created_at: daysAgo(0) },
    );
    const md = await routes.handleExportConversation(db, principal, CTX, "c-open", ev("GET", null, { format: "markdown" }));
    expect(md.body).toContain("*Shared and allowed*");
    expect(md.body).not.toContain("Shared, not allowed");
  });
});
