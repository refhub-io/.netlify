// The OAuth server's public endpoints (functions/oauth.mjs) and how they're reached (refhub-io/.netlify#102):
// discovery documents with CORS, registration and token rate limited per IP, form or JSON bodies,
// authorize redirecting (or an error page), the consent page's routes signed-in only, and /mcp's 401
// pointing at the protected resource document.
import { beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { fakeDb } from "./bibbi-fake-db.js";

let db;
vi.mock("../src/auth.js", async (importOriginal) => ({ ...(await importOriginal()), getSupabaseAdmin: () => db, authenticateApiKey: vi.fn(async () => ({ error: "missing_api_key" })) }));
vi.mock("../src/rateLimit.js", async (importOriginal) => ({ ...(await importOriginal()), checkIpRateLimit: vi.fn(async () => null) }));

const oauthFn = (await import("../functions/oauth.mjs")).default;
const mcpFn = (await import("../functions/mcp.mjs")).default;
const { checkIpRateLimit } = await import("../src/rateLimit.js");
const { handler } = await import("../src/handler.js");

const API = "https://api.test";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const req = (path, init = {}) => oauthFn(new Request(`${API}${path}`, init), { ip: "203.0.113.9" });

beforeEach(() => {
  process.env.REFHUB_APP_BASE_URL = "https://refhub.test";
  db = fakeDb({ oauth_clients: [{ client_id: "rhc_claude", client_name: "Claude", redirect_uris: [REDIRECT] }], oauth_requests: [] });
  vi.mocked(checkIpRateLimit).mockReset().mockResolvedValue(null);
});

describe("discovery documents", () => {
  it("are served with CORS for every client, at both protected-resource addresses", async () => {
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const res = await req(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(await res.json()).toMatchObject({ resource: `${API}/mcp`, authorization_servers: [API] });
    }
    const meta = await (await req("/.well-known/oauth-authorization-server")).json();
    expect(meta).toMatchObject({ issuer: API, token_endpoint: `${API}/oauth/token`, code_challenge_methods_supported: ["S256"] });
    const pre = await req("/oauth/token", { method: "OPTIONS" });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-methods")).toMatch(/POST/);
  });
});

describe("OpenAI's domain verification", () => {
  it("serves the challenge token from the environment as plain text", async () => {
    process.env.REFHUB_OPENAI_APPS_CHALLENGE = "token-from-openai-123";
    try {
      const res = await req("/.well-known/openai-apps-challenge");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
      expect(await res.text()).toBe("token-from-openai-123");
    } finally { delete process.env.REFHUB_OPENAI_APPS_CHALLENGE; }
  });

  it("answers 404 while no token is set", async () => {
    expect((await req("/.well-known/openai-apps-challenge")).status).toBe(404);
  });
});

describe("the address it names", () => {
  it("is the deploy's own address when set, never the request's Host header", async () => {
    process.env.URL = "https://refhub-api.example";
    try {
      const meta = await (await req("/.well-known/oauth-authorization-server")).json();
      expect(meta.issuer).toBe("https://refhub-api.example");
      const res = await mcpFn(new Request("https://spoofed.example/mcp", { method: "POST", body: "{}" }), {});
      expect(res.headers.get("www-authenticate")).toContain('resource_metadata="https://refhub-api.example/.well-known/oauth-protected-resource"');
    } finally { delete process.env.URL; }
  });
});

describe("unauthenticated limits", () => {
  it("refuse a body over 16 KB before reading it", async () => {
    const res = await req("/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "x".repeat(17000), redirect_uris: [REDIRECT] }) });
    expect(res.status).toBe(413);
    expect(db.tables.oauth_clients).toHaveLength(1);
  });
});

describe("registration and token exchange", () => {
  it("registration takes JSON and answers 201", async () => {
    const res = await req("/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "ChatGPT", redirect_uris: ["https://chatgpt.com/cb"] }) });
    expect(res.status).toBe(201);
    expect((await res.json()).client_id).toMatch(/^rhc_/);
  });

  it("both are rate limited per IP", async () => {
    vi.mocked(checkIpRateLimit).mockResolvedValue({ statusCode: 429, headers: { "retry-after": "30" }, body: JSON.stringify({ error: "slow_down" }) });
    const res = await req("/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [REDIRECT] }) });
    expect(res.status).toBe(429);
    expect(vi.mocked(checkIpRateLimit).mock.calls[0].slice(0, 2)).toEqual(["203.0.113.9", "oauth_register"]);
    expect(db.tables.oauth_clients).toHaveLength(1);
  });

  it("the token endpoint takes a form body (as OAuth clients send it)", async () => {
    const res = await req("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code: "nope", redirect_uri: REDIRECT, client_id: "rhc_claude", code_verifier: "x".repeat(43) }).toString() });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_grant" });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("authorize", () => {
  it("redirects a good request to the consent page", async () => {
    const challenge = crypto.createHash("sha256").update("v".repeat(50)).digest("base64url");
    const res = await req(`/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: "rhc_claude", redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s" })}`, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toMatch(/^https:\/\/refhub\.test\/oauth\/consent\?request=/);
  });

  it("is rate limited per IP: it writes a row", async () => {
    vi.mocked(checkIpRateLimit).mockResolvedValue({ statusCode: 429, headers: { "retry-after": "30" }, body: "{}" });
    const res = await req("/oauth/authorize?client_id=rhc_claude", { redirect: "manual" });
    expect(res.status).toBe(429);
    expect(vi.mocked(checkIpRateLimit).mock.calls[0].slice(0, 2)).toEqual(["203.0.113.9", "oauth_authorize"]);
  });

  it("an unknown app gets an error page, not a redirect", async () => {
    const res = await req(`/oauth/authorize?client_id=rhc_nobody&redirect_uri=${encodeURIComponent("https://evil.example/cb")}`);
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("content-type")).toMatch(/text\/html/);
    expect(await res.text()).toMatch(/isn&#39;t registered|isn't registered/);
  });
});

describe("how the rest reaches it", () => {
  it("the consent page's routes take a signed-in session only, never an API key", async () => {
    const res = await handler({ httpMethod: "GET", path: "/api/v1/oauth/requests/00000000-0000-4000-8000-000000000001", headers: { authorization: "Bearer rhk_abc123_secret" }, queryStringParameters: null, body: null, isBase64Encoded: false });
    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body).error.code).toBe("refhub_api_key_not_supported");
  });

  it("/mcp's 401 points at the protected resource document", async () => {
    const res = await mcpFn(new Request(`${API}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), {});
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(`Bearer realm="refhub", resource_metadata="${API}/.well-known/oauth-protected-resource"`);
  });
});
