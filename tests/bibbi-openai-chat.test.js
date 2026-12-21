import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { streamChat, LlmError } = await import("../src/bibbi/openaiChat.js");

/** An SSE response whose text arrives in the given pieces (split anywhere, even mid-line). */
function sse(pieces, status = 200) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const piece of pieces) controller.enqueue(encoder.encode(piece));
      controller.close();
    },
  });
  return new Response(stream, { status, headers: { "content-type": "text/event-stream" } });
}
const data = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const chunk = (delta, finish = null) => data({ choices: [{ index: 0, delta, finish_reason: finish }] });

async function collect(gen) {
  const out = [];
  for await (const event of gen) out.push(event);
  return out;
}
const base = { provider: "openai", key: "sk-test-1234", model: "gpt-x", reasoningEffort: null, messages: [{ role: "user", content: "hi" }], tools: [] };

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role");
  vi.stubEnv("REFHUB_API_KEY_PEPPER", "pepper");
  vi.stubEnv("BIBBI_LLM_BASE_URL_OVERRIDE", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("streamChat request", () => {
  it("posts a streaming chat request to the preset, with tools and reasoning_effort only when set", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sse(["data: [DONE]\n\n"]));
    vi.stubGlobal("fetch", fetchMock);
    await collect(streamChat(base));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer sk-test-1234");
    const body = JSON.parse(init.body);
    expect(body).toEqual({ model: "gpt-x", messages: base.messages, stream: true, stream_options: { include_usage: true } });

    fetchMock.mockResolvedValue(sse(["data: [DONE]\n\n"]));
    const tools = [{ type: "function", function: { name: "list_vaults", description: "x", parameters: { type: "object", properties: {} } } }];
    await collect(streamChat({ ...base, provider: "deepseek", reasoningEffort: "high", tools }));
    const second = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(fetchMock.mock.calls[1][0]).toBe("https://api.deepseek.com/chat/completions");
    expect(second.reasoning_effort).toBe("high");
    expect(second.tools).toEqual(tools);
  });
});

describe("streamChat parsing", () => {
  it("joins text deltas even when chunks split lines and JSON", async () => {
    const text = chunk({ content: "hel" }) + chunk({ content: "lo " }) + chunk({ content: "there" }, "stop") + "data: [DONE]\n\n";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sse([text.slice(0, 7), text.slice(7, 40), text.slice(40, 41), text.slice(41)])));
    const events = await collect(streamChat(base));
    expect(events.filter((e) => e.type === "text").map((e) => e.delta).join("")).toBe("hello there");
    expect(events.at(-1)).toEqual({ type: "done", finish_reason: "stop" });
  });

  it("assembles two tool calls whose arguments arrive in pieces into one event", async () => {
    const body = [
      chunk({ tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "search_papers", arguments: "" } }] }),
      chunk({ tool_calls: [{ index: 0, function: { arguments: "{\"vault_id\":" } }] }),
      chunk({ tool_calls: [{ index: 1, id: "call_b", type: "function", function: { name: "list_tags", arguments: "{\"vault" } }] }),
      chunk({ tool_calls: [{ index: 0, function: { arguments: "\"v1\",\"q\":\"maps\"}" } }] }),
      chunk({ tool_calls: [{ index: 1, function: { arguments: "_id\":\"v1\"}" } }] }),
      chunk({}, "tool_calls"),
      "data: [DONE]\n\n",
    ].join("");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sse([body.slice(0, 100), body.slice(100)])));
    const events = await collect(streamChat(base));
    const calls = events.filter((e) => e.type === "tool_calls");
    expect(calls).toHaveLength(1);
    expect(calls[0].calls).toEqual([
      { id: "call_a", name: "search_papers", arguments: "{\"vault_id\":\"v1\",\"q\":\"maps\"}" },
      { id: "call_b", name: "list_tags", arguments: "{\"vault_id\":\"v1\"}" },
    ]);
    for (const call of calls[0].calls) expect(() => JSON.parse(call.arguments)).not.toThrow();
  });

  it("gives a tool call without an id one of its own, so its result can be matched", async () => {
    const body = chunk({ tool_calls: [{ index: 0, function: { name: "list_vaults", arguments: "{}" } }] }) + chunk({}, "tool_calls") + "data: [DONE]\n\n";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sse([body])));
    const [event] = (await collect(streamChat({ ...base, provider: "gemini" }))).filter((e) => e.type === "tool_calls");
    expect(event.calls[0].id).toMatch(/^call_[a-z0-9]{8,}$/);
  });

  it("keeps a tool call's extra_content (Gemini's thought signature), which must be sent back", async () => {
    const extra = { google: { thought_signature: "sig-abc" } };
    const body = chunk({ tool_calls: [{ index: 0, id: "call_g", type: "function", function: { name: "list_vaults", arguments: "{}" }, extra_content: extra }] }) + chunk({}, "tool_calls") + "data: [DONE]\n\n";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sse([body])));
    const [event] = (await collect(streamChat({ ...base, provider: "gemini" }))).filter((e) => e.type === "tool_calls");
    expect(event.calls[0]).toEqual({ id: "call_g", name: "list_vaults", arguments: "{}", extra_content: extra });
  });

  it("emits usage from the final chunk that has no choices", async () => {
    const body = chunk({ content: "ok" }, "stop") + data({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } }) + "data: [DONE]\n\n";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sse([body])));
    const events = await collect(streamChat(base));
    expect(events).toContainEqual({ type: "usage", prompt_tokens: 12, completion_tokens: 3 });
  });

  it("turns DeepSeek's reasoning_content and other reasoning fields into reasoning events", async () => {
    const body = chunk({ reasoning_content: "let me " }) + chunk({ reasoning_content: "think" }) + chunk({ reasoning: "!" }) + chunk({ content: "answer" }, "stop") + "data: [DONE]\n\n";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sse([body])));
    const events = await collect(streamChat({ ...base, provider: "deepseek" }));
    expect(events.filter((e) => e.type === "reasoning").map((e) => e.delta).join("")).toBe("let me think!");
    expect(events.filter((e) => e.type === "text").map((e) => e.delta).join("")).toBe("answer");
  });

  it("splits Mistral's content parts into reasoning and text", async () => {
    const body = chunk({ content: [{ type: "thinking", thinking: [{ type: "text", text: "pondering " }] }] })
      + chunk({ content: [{ type: "thinking", thinking: [{ type: "text", text: "maps" }] }, { type: "text", text: "maps win" }] }, "stop")
      + "data: [DONE]\n\n";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sse([body])));
    const events = await collect(streamChat({ ...base, provider: "mistral" }));
    expect(events.filter((e) => e.type === "reasoning").map((e) => e.delta).join("")).toBe("pondering maps");
    expect(events.filter((e) => e.type === "text").map((e) => e.delta).join("")).toBe("maps win");
  });

  it("refuses a stream line longer than 1 MB, so an endpoint can't fill memory", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sse(["data: ", "x".repeat(1024 * 1024 + 10)])));
    let error;
    try { await collect(streamChat(base)); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(LlmError);
    expect(error.code).toBe("llm_bad_request");
  });

  it("ignores keep-alive comments and blank events", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sse([": keep-alive\n\n", "\n", chunk({ content: "x" }, "stop"), "data: [DONE]\n\n"])));
    const events = await collect(streamChat(base));
    expect(events.filter((e) => e.type === "text")).toEqual([{ type: "text", delta: "x" }]);
  });
});

describe("streamChat errors", () => {
  const failWith = (status, body) => vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));
  const errorOf = async () => {
    try { await collect(streamChat(base)); } catch (e) { return e; }
    throw new Error("expected an error");
  };

  it.each([
    [401, { error: { message: "Incorrect API key provided: sk-abc123...xyz9" } }, "llm_key_rejected"],
    [403, { error: { message: "forbidden" } }, "llm_key_rejected"],
    [400, { error: { message: "API key not valid. Please pass a valid API key." } }, "llm_key_rejected"],
    [400, { error: { message: "Invalid value for 'tools'" } }, "llm_bad_request"],
    [429, { error: { message: "Rate limit reached" } }, "llm_rate_limited"],
    [500, { error: { message: "boom" } }, "llm_unreachable"],
  ])("maps a %i to %s", async (status, body, code) => {
    failWith(status, body);
    const error = await errorOf();
    expect(error).toBeInstanceOf(LlmError);
    expect(error.code).toBe(code);
    expect(error.status).toBe(status);
  });

  it("never carries a key-looking token in the provider's message", async () => {
    failWith(401, { error: { message: "Incorrect API key provided: sk-proj-abcdefghijklmnop1234. Find your key at platform" } });
    const error = await errorOf();
    expect(error.providerMessage).not.toMatch(/sk-/);
    expect(error.message).not.toMatch(/sk-/);
  });

  it("maps a network failure to llm_unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    expect((await errorOf()).code).toBe("llm_unreachable");
  });
});
