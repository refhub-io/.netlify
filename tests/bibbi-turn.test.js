import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "./bibbi-fake-db.js";

const { encryptProviderKey } = await import("../src/providerKeys.js");
const { prepareTurn, streamTurn, buildHistory } = await import("../src/bibbi/turn.js");
const { LlmError } = await import("../src/bibbi/openaiChat.js");

const principal = { authType: "management_user", userId: "user-1", email: null };
const now = () => new Date().toISOString();

function world({ provider = "openai", effort = null, keyStatus = "ok", messages = [] } = {}) {
  return fakeDb({
    vaults: [{ id: "v-own", user_id: "user-1", name: "maps vs charts", archived_at: null }],
    user_provider_keys: [{ user_id: "user-1", provider, encrypted_key: encryptProviderKey("sk-good-key-1234"), key_hint: "1234", status: keyStatus, last_error: keyStatus === "ok" ? null : "rejected" }],
    bibbi_settings: [{ user_id: "user-1", provider, model: "fake-model", reasoning_effort: effort }],
    bibbi_conversations: [{ id: "c1", user_id: "user-1", title: "", vault_id: "v-own", created_at: now(), last_message_at: now() }],
    bibbi_messages: messages.map((m, i) => ({ id: `m${i + 1}`, conversation_id: "c1", seq: i + 1, content: "", ...m })),
  });
}

/** A streamChat stand-in that records what it was asked and yields the given events. */
function fakeStream(...scripts) {
  const calls = [];
  const fn = vi.fn(async function* (options) {
    calls.push(options);
    const script = scripts[Math.min(calls.length - 1, scripts.length - 1)];
    if (script instanceof Error) throw script;
    for (const event of script) {
      if (event === "ABORT") { options.signal?.dispatchEvent?.(new Event("abort")); throw Object.assign(new Error("aborted"), { name: "AbortError" }); }
      yield event;
    }
  });
  return { fn, calls };
}

async function run(db, body, stream, signal) {
  const prepared = await prepareTurn({ admin: db, principal, body });
  if (!prepared.ok) return { prepared, events: [] };
  const events = [];
  for await (const event of streamTurn(prepared, { signal, deps: { streamChat: stream.fn } })) events.push(event);
  return { prepared, events };
}

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role");
  vi.stubEnv("REFHUB_API_KEY_PEPPER", "pepper");
  vi.stubEnv("PROVIDER_KEY_SECRET", "bibbi-test-secret");
});
afterEach(() => vi.unstubAllEnvs());

describe("prepareTurn", () => {
  it("refuses an empty or too long message, a missing chat, and a user who hasn't set bibbi up", async () => {
    const db = world();
    expect((await prepareTurn({ admin: db, principal, body: { conversation_id: "c1", message: "   " } })).code).toBe("invalid_body");
    expect((await prepareTurn({ admin: db, principal, body: { conversation_id: "c1", message: "x".repeat(8001) } })).code).toBe("invalid_body");
    expect((await prepareTurn({ admin: db, principal, body: { conversation_id: 7 } })).code).toBe("invalid_body");
    const missing = await prepareTurn({ admin: db, principal, body: { conversation_id: "nope", message: "hi" } });
    expect(missing).toMatchObject({ ok: false, status: 404, code: "conversation_not_found" });
    const noKey = world();
    noKey.tables.user_provider_keys = [];
    expect(await prepareTurn({ admin: noKey, principal, body: { conversation_id: "c1", message: "hi" } })).toMatchObject({ status: 409, code: "bibbi_not_set_up" });
    const noSettings = world();
    noSettings.tables.bibbi_settings = [];
    expect((await prepareTurn({ admin: noSettings, principal, body: { conversation_id: "c1", message: "hi" } })).code).toBe("bibbi_not_set_up");
  });

  it("closes pending tool calls as cancelled when the user sends a new message (after a stop or a reload)", async () => {
    const db = world({ messages: [
      { role: "user", content: "hi" },
      { role: "assistant", tool_calls: [{ id: "call_1", name: "list_vaults", arguments: "{}" }, { id: "call_2", name: "list_tags", arguments: "{}" }] },
      { role: "tool", content: "{}", tool_call_id: "call_1", tool_name: "list_vaults" },
    ] });
    const result = await prepareTurn({ admin: db, principal, body: { conversation_id: "c1", message: "never mind, something else" } });
    expect(result.ok).toBe(true);
    const stored = db.tables.bibbi_messages;
    expect(stored.map((m) => [m.role, m.tool_call_id ?? null])).toEqual([["user", null], ["assistant", null], ["tool", "call_1"], ["tool", "call_2"], ["user", null]]);
    expect(JSON.parse(stored[3].content)).toEqual({ error: "cancelled", message: "the user stopped this before it ran" });
    expect(stored[4].content).toBe("never mind, something else");
    expect(buildHistory(result.messages, "openai").filter((m) => m.role === "tool").map((m) => m.tool_call_id)).toEqual(["call_1", "call_2"]);
  });

  it("won't continue (no message) while tool calls are unanswered, or when there's nothing to continue", async () => {
    const pending = world({ messages: [
      { role: "user", content: "hi" },
      { role: "assistant", tool_calls: [{ id: "call_1", name: "list_vaults", arguments: "{}" }, { id: "call_2", name: "list_tags", arguments: "{}" }] },
      { role: "tool", content: "{}", tool_call_id: "call_1", tool_name: "list_vaults" },
    ] });
    const result = await prepareTurn({ admin: pending, principal, body: { conversation_id: "c1" } });
    expect(result).toMatchObject({ ok: false, status: 409, code: "tool_calls_pending", details: { tool_call_ids: ["call_2"] } });
    const answered = world({ messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello!" }] });
    expect((await prepareTurn({ admin: answered, principal, body: { conversation_id: "c1" } })).code).toBe("nothing_to_continue");
    expect((await prepareTurn({ admin: world(), principal, body: { conversation_id: "c1" } })).code).toBe("nothing_to_continue");
  });
});

describe("streamTurn", () => {
  it("streams a plain answer and stores the user message, the answer and its usage", async () => {
    const db = world({ effort: "high" });
    const stream = fakeStream([{ type: "text", delta: "hel" }, { type: "text", delta: "lo" }, { type: "usage", prompt_tokens: 10, completion_tokens: 2 }, { type: "done", finish_reason: "stop" }]);
    const { events } = await run(db, { conversation_id: "c1", message: "hello bibbi" }, stream);
    expect(events[0]).toEqual({ type: "start", conversation_id: "c1" });
    expect(events.filter((e) => e.type === "text").map((e) => e.delta).join("")).toBe("hello");
    expect(events.at(-1)).toMatchObject({ type: "done", usage: { prompt_tokens: 10, completion_tokens: 2 } });
    const stored = db.tables.bibbi_messages;
    expect(stored.map((m) => [m.role, m.content])).toEqual([["user", "hello bibbi"], ["assistant", "hello"]]);
    expect(stored[1].usage).toEqual({ prompt_tokens: 10, completion_tokens: 2 });
    expect(db.tables.bibbi_conversations[0].title).toBe("hello bibbi");
    const asked = stream.calls[0];
    expect(asked).toMatchObject({ provider: "openai", key: "sk-good-key-1234", model: "fake-model", reasoningEffort: "high" });
    expect(asked.messages[0].role).toBe("system");
    expect(asked.messages[0].content).toContain("maps vs charts (id: v-own)");
    expect(asked.messages.at(-1)).toEqual({ role: "user", content: "hello bibbi" });
    expect(asked.tools.map((t) => t.function.name)).toContain("search_papers");
  });

  it("stores tool calls and hands them to the browser", async () => {
    const db = world();
    const calls = [{ id: "call_1", name: "search_papers", arguments: "{\"vault_id\":\"v-own\",\"q\":\"maps\"}" }];
    const stream = fakeStream([{ type: "tool_calls", calls }, { type: "done", finish_reason: "tool_calls" }]);
    const { events } = await run(db, { conversation_id: "c1", message: "find maps" }, stream);
    expect(events).toContainEqual({ type: "tool_calls", calls });
    expect(db.tables.bibbi_messages.at(-1)).toMatchObject({ role: "assistant", tool_calls: calls });
  });

  it("continues after the tool results, sending them back in order", async () => {
    const db = world({ messages: [
      { role: "user", content: "find maps" },
      { role: "assistant", tool_calls: [{ id: "call_1", name: "list_vaults", arguments: "{}" }] },
      { role: "tool", content: "{\"vaults\":[]}", tool_call_id: "call_1", tool_name: "list_vaults" },
    ] });
    const stream = fakeStream([{ type: "text", delta: "none yet" }, { type: "done", finish_reason: "stop" }]);
    const { events } = await run(db, { conversation_id: "c1" }, stream);
    expect(events.at(-1).type).toBe("done");
    const sent = stream.calls[0].messages.slice(1);
    expect(sent).toEqual([
      { role: "user", content: "find maps" },
      { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "list_vaults", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "call_1", content: "{\"vaults\":[]}" },
    ]);
  });

  it("offers no tools once the model has used tools 10 times since the user last spoke, and says to answer now", async () => {
    const messages = [{ role: "user", content: "loop" }];
    for (let i = 1; i <= 10; i += 1) {
      messages.push({ role: "assistant", tool_calls: [{ id: `call_${i}`, name: "list_vaults", arguments: "{}" }] });
      messages.push({ role: "tool", content: "{}", tool_call_id: `call_${i}`, tool_name: "list_vaults" });
    }
    const stream = fakeStream([{ type: "text", delta: "ok, enough" }, { type: "done", finish_reason: "stop" }]);
    await run(world({ messages }), { conversation_id: "c1" }, stream);
    expect(stream.calls[0].tools).toEqual([]);
    expect(stream.calls[0].messages.at(-1)).toMatchObject({ role: "system", content: expect.stringMatching(/no more tool steps[\s\S]*answer now/) });
  });

  it("still offers tools after 9 rounds (a drill-down: search, outlines, sections)", async () => {
    const messages = [{ role: "user", content: "loop" }];
    for (let i = 1; i <= 9; i += 1) {
      messages.push({ role: "assistant", tool_calls: [{ id: `call_${i}`, name: "list_vaults", arguments: "{}" }] });
      messages.push({ role: "tool", content: "{}", tool_call_id: `call_${i}`, tool_name: "list_vaults" });
    }
    const stream = fakeStream([{ type: "text", delta: "ok" }, { type: "done", finish_reason: "stop" }]);
    await run(world({ messages }), { conversation_id: "c1" }, stream);
    expect(stream.calls[0].tools.length).toBeGreaterThan(0);
  });

  it("keeps a tool call written out as text (as some models do) out of the saved answer", async () => {
    const db = world();
    const written = "let me read more:\n\n<tool_call>\n<function=read_pdf>\n<parameter=item_id>\nx\n</parameter>\n</function>\n</tool_call>";
    const stream = fakeStream([{ type: "text", delta: written }, { type: "done", finish_reason: "stop" }]);
    await run(db, { conversation_id: "c1", message: "go on" }, stream);
    const saved = String(db.tables.bibbi_messages.at(-1).content);
    expect(saved).not.toContain("<tool_call>");
    expect(saved).toContain("let me read more:");
    expect(saved).toMatch(/ran out of steps/);
  });

  it("forwards and stores the model's reasoning", async () => {
    const db = world({ provider: "deepseek" });
    const stream = fakeStream([{ type: "reasoning", delta: "hmm, " }, { type: "reasoning", delta: "maps" }, { type: "text", delta: "maps win" }, { type: "done", finish_reason: "stop" }]);
    const { events } = await run(db, { conversation_id: "c1", message: "think" }, stream);
    expect(events.filter((e) => e.type === "reasoning").map((e) => e.delta).join("")).toBe("hmm, maps");
    expect(db.tables.bibbi_messages.at(-1)).toMatchObject({ content: "maps win", reasoning: "hmm, maps" });
  });

  it("on a rejected key: an error event, the key marked failing, and no answer stored", async () => {
    const db = world();
    const stream = fakeStream(new LlmError("llm_key_rejected", 401, "Incorrect API key provided: [key]"));
    const { events } = await run(db, { conversation_id: "c1", message: "hi" }, stream);
    expect(events.at(-1)).toMatchObject({ type: "error", code: "llm_key_rejected" });
    expect(events.at(-1).message).toMatch(/key settings/);
    expect(db.tables.user_provider_keys[0]).toMatchObject({ status: "failing", last_error: "rejected" });
    expect(db.tables.bibbi_messages.map((m) => m.role)).toEqual(["user"]);
  });

  it("marks a rate-limited key, and a failing key that works again as ok", async () => {
    const limited = world();
    await run(limited, { conversation_id: "c1", message: "hi" }, fakeStream(new LlmError("llm_rate_limited", 429, "slow down")));
    expect(limited.tables.user_provider_keys[0]).toMatchObject({ status: "failing", last_error: "rate_limited" });
    const recovered = world({ keyStatus: "failing" });
    await run(recovered, { conversation_id: "c1", message: "hi" }, fakeStream([{ type: "text", delta: "back" }, { type: "done", finish_reason: "stop" }]));
    expect(recovered.tables.user_provider_keys[0]).toMatchObject({ status: "ok", last_error: null });
  });

  it("keeps what was streamed, marked stopped, when the browser goes away", async () => {
    const db = world();
    const controller = new AbortController();
    const stream = { calls: [], fn: async function* (options) {
      stream.calls.push(options);
      yield { type: "text", delta: "partial answer" };
      controller.abort();
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    } };
    const { events } = await run(db, { conversation_id: "c1", message: "hi" }, stream, controller.signal);
    expect(events.some((e) => e.type === "error")).toBe(false);
    expect(db.tables.bibbi_messages.at(-1)).toMatchObject({ role: "assistant", content: "partial answer\n\n_[stopped]_" });
  });
});

describe("the turn deadline", () => {
  it("cuts a turn that runs too long, keeps what arrived, and says why", async () => {
    const db = world();
    const stream = { calls: [], fn: async function* (options) {
      yield { type: "text", delta: "a long answ" };
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 2000);
        options.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(Object.assign(new Error("aborted"), { name: "AbortError" })); });
      });
      yield { type: "text", delta: "er" };
    } };
    const prepared = await prepareTurn({ admin: db, principal, body: { conversation_id: "c1", message: "hi" } });
    const events = [];
    for await (const e of streamTurn(prepared, { deadlineMs: 30, deps: { streamChat: stream.fn } })) events.push(e);
    expect(events.at(-1)).toMatchObject({ type: "error", code: "turn_too_long" });
    expect(events.at(-1).message).toMatch(/reasoning effort/);
    expect(db.tables.bibbi_messages.at(-1)).toMatchObject({ role: "assistant", content: "a long answ\n\n_[cut off: took too long]_" });
  });
});

describe("buildHistory", () => {
  const big = "x".repeat(40000);
  const msgs = [
    { seq: 1, role: "user", content: big },
    { seq: 2, role: "assistant", content: big, reasoning: "r1" },
    { seq: 3, role: "user", content: "second" },
    { seq: 4, role: "assistant", content: "", reasoning: "r2", tool_calls: [{ id: "call_1", name: "list_vaults", arguments: "{}" }] },
    { seq: 5, role: "tool", content: big, tool_call_id: "call_1", tool_name: "list_vaults" },
    { seq: 6, role: "assistant", content: "answer", reasoning: "r3" },
  ];

  it("keeps the newest messages within the budget, starting at a user message", () => {
    const history = buildHistory(msgs, "openai");
    expect(history[0]).toEqual({ role: "user", content: "second" });
    expect(history.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    for (const m of history) expect(m).not.toHaveProperty("reasoning_content");
  });

  it("sends DeepSeek its reasoning back on every assistant message", () => {
    const history = buildHistory(msgs, "deepseek");
    expect(history.filter((m) => m.role === "assistant").map((m) => m.reasoning_content)).toEqual(["r2", "r3"]);
  });

  it("always keeps the user's latest message, even when the tool results after it are over the budget", () => {
    const history = buildHistory([
      { seq: 1, role: "user", content: "old" },
      { seq: 2, role: "assistant", content: "old answer" },
      { seq: 3, role: "user", content: "latest question" },
      { seq: 4, role: "assistant", content: "", tool_calls: [{ id: "a", name: "get_paper", arguments: "{}" }] },
      { seq: 5, role: "tool", content: "y".repeat(120000), tool_call_id: "a", tool_name: "get_paper" },
    ], "openai");
    expect(history[0]).toEqual({ role: "user", content: "latest question" });
    expect(history.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
  });

  it("sends a tool call's extra_content back with it", () => {
    const extra = { google: { thought_signature: "sig-abc" } };
    const history = buildHistory([
      { seq: 1, role: "user", content: "hi" },
      { seq: 2, role: "assistant", content: "", tool_calls: [{ id: "a", name: "list_vaults", arguments: "{}", extra_content: extra }] },
      { seq: 3, role: "tool", content: "{}", tool_call_id: "a", tool_name: "list_vaults" },
    ], "gemini");
    expect(history[1].tool_calls[0]).toEqual({ id: "a", type: "function", function: { name: "list_vaults", arguments: "{}" }, extra_content: extra });
  });

  it("drops tool calls that never got a result, and results without their call", () => {
    const history = buildHistory([
      { seq: 1, role: "user", content: "hi" },
      { seq: 2, role: "assistant", content: "", tool_calls: [{ id: "a", name: "list_vaults", arguments: "{}" }, { id: "b", name: "list_tags", arguments: "{}" }] },
      { seq: 3, role: "tool", content: "{}", tool_call_id: "a", tool_name: "list_vaults" },
      { seq: 4, role: "tool", content: "{}", tool_call_id: "zzz", tool_name: "list_tags" },
      { seq: 5, role: "user", content: "next" },
    ], "openai");
    expect(history[1].tool_calls.map((c) => c.id)).toEqual(["a"]);
    expect(history.filter((m) => m.role === "tool").map((m) => m.tool_call_id)).toEqual(["a"]);
  });
});
