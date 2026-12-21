// functions/bibbi-turn.mjs: CORS, session-only auth, then a streamed NDJSON turn.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "./bibbi-fake-db.js";

const state = vi.hoisted(() => ({ db: null }));
vi.mock("../src/auth.js", async (importOriginal) => ({
  ...(await importOriginal()),
  authenticateManagementUser: vi.fn(async (event) => (event.headers.authorization === "Bearer good-session"
    ? { supabase: state.db, principal: { authType: "management_user", userId: "user-1", email: null } }
    : { error: "invalid_bearer_token" })),
}));
vi.mock("../src/rateLimit.js", () => ({ checkRateLimit: vi.fn(async () => null) }));
vi.mock("../src/bibbi/openaiChat.js", async (importOriginal) => ({
  ...(await importOriginal()),
  streamChat: vi.fn(async function* () {
    yield { type: "text", delta: "hi " };
    yield { type: "text", delta: "there" };
    yield { type: "done", finish_reason: "stop" };
  }),
}));

const { default: bibbiTurn, config } = await import("../functions/bibbi-turn.mjs");
const { encryptProviderKey } = await import("../src/providerKeys.js");

const ORIGIN = "http://localhost:5173";
const post = (body, auth = "Bearer good-session") => new Request("https://refhub-api.netlify.app/bibbi/turn", {
  method: "POST",
  headers: { origin: ORIGIN, "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
  body: JSON.stringify(body),
});

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role");
  vi.stubEnv("REFHUB_API_KEY_PEPPER", "pepper");
  vi.stubEnv("PROVIDER_KEY_SECRET", "bibbi-test-secret");
  state.db = fakeDb({
    vaults: [],
    user_provider_keys: [{ user_id: "user-1", provider: "openai", encrypted_key: encryptProviderKey("sk-good-key-1234"), key_hint: "1234", status: "ok" }],
    bibbi_settings: [{ user_id: "user-1", provider: "openai", model: "fake-model", reasoning_effort: null }],
    bibbi_conversations: [{ id: "c1", user_id: "user-1", title: "", vault_id: null, created_at: new Date().toISOString(), last_message_at: new Date().toISOString() }],
    bibbi_messages: [],
  });
});

describe("functions/bibbi-turn.mjs", () => {
  it("is served at /bibbi/turn", () => {
    expect(config).toEqual({ path: "/bibbi/turn" });
  });

  it("answers the browser's preflight with CORS headers", async () => {
    const res = await bibbiTurn(new Request("https://x/bibbi/turn", { method: "OPTIONS", headers: { origin: ORIGIN, "access-control-request-method": "POST" } }));
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  });

  it("needs a signed-in session, and refuses an API key", async () => {
    const none = await bibbiTurn(post({ conversation_id: "c1", message: "hi" }, null));
    expect(none.status).toBe(401);
    const key = await bibbiTurn(post({ conversation_id: "c1", message: "hi" }, "Bearer rhk_live_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
    expect(key.status).toBe(401);
    expect((await key.json()).error.code).toBe("refhub_api_key_not_supported");
    expect(key.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  });

  it("refuses a bad request as JSON before streaming", async () => {
    const res = await bibbiTurn(post({ conversation_id: "nope", message: "hi" }));
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("conversation_not_found");
  });

  it("streams the turn as NDJSON", async () => {
    const res = await bibbiTurn(post({ conversation_id: "c1", message: "hello" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
    expect(lines[0]).toEqual({ type: "start", conversation_id: "c1" });
    expect(lines.filter((l) => l.type === "text").map((l) => l.delta).join("")).toBe("hi there");
    expect(lines.at(-1).type).toBe("done");
    expect(state.db.tables.bibbi_messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  });
});
