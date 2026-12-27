// The consent page's routes (refhub-io/.netlify#102): a signed-in user sees a chat app's sign-in request,
// then approves it with scopes and vaults, or denies it. Through the real handler and route table.
import { beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { fakeDb } from "./bibbi-fake-db.js";

vi.mock("../src/auth.js", async (importOriginal) => ({ ...(await importOriginal()), authenticateManagementUser: vi.fn() }));
const { authenticateManagementUser } = await import("../src/auth.js");
const { handler } = await import("../src/handler.js");
const { startAuthorization } = await import("../src/oauth/server.js");

const USER = "00000000-0000-4000-8000-0000000000a1";
const V1 = "00000001-0000-4000-8000-000000000001";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
let db;
let requestId;

const call = (method, path, body) => handler({ httpMethod: method, path: `/api/v1${path}`, headers: { authorization: "Bearer session-jwt", "content-type": "application/json" }, queryStringParameters: null, body: body === undefined ? null : JSON.stringify(body), isBase64Encoded: false });
const parsed = async (p) => { const r = await p; return { status: r.statusCode, body: JSON.parse(r.body) }; };

beforeEach(async () => {
  db = fakeDb({ oauth_clients: [{ client_id: "rhc_claude", client_name: "Claude", redirect_uris: [REDIRECT] }], oauth_requests: [], vaults: [{ id: V1, user_id: USER }], vault_shares: [] });
  db.rpc = async () => ({ data: [{ allowed: true, retry_after_seconds: 0, request_count: 1 }], error: null });
  vi.mocked(authenticateManagementUser).mockResolvedValue({ supabase: db, principal: { authType: "management_user", userId: USER, email: "a@b.c" } });
  const challenge = crypto.createHash("sha256").update("v".repeat(50)).digest("base64url");
  const out = await startAuthorization(db, { response_type: "code", client_id: "rhc_claude", redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s" }, { appBaseUrl: "https://refhub.test" });
  requestId = new URL(out.location).searchParams.get("request");
});

describe("the consent page's routes", () => {
  it("GET shows the app and where it returns to", async () => {
    const { status, body } = await parsed(call("GET", `/oauth/requests/${requestId}`));
    expect(status).toBe(200);
    expect(body.data).toMatchObject({ client_name: "Claude", redirect_host: "claude.ai", status: "pending" });
    expect(body.meta.request_id).toBeTruthy();
  });

  it("approve answers the address to send the browser back to, with the code", async () => {
    const { status, body } = await parsed(call("POST", `/oauth/requests/${requestId}/approve`, { scopes: ["vaults:read", "vaults:write"], vault_ids: [V1] }));
    expect(status).toBe(200);
    expect(new URL(body.data.redirect_url).searchParams.get("code")).toBeTruthy();
  });

  it("approve checks its body: unknown fields and bad vault ids are refused before anything is written", async () => {
    expect((await parsed(call("POST", `/oauth/requests/${requestId}/approve`, { scopes: ["vaults:read"], extra: 1 }))).body.error.code).toBe("unknown_field");
    expect((await parsed(call("POST", `/oauth/requests/${requestId}/approve`, { scopes: ["vaults:read"], vault_ids: ["nope"] }))).status).toBe(400);
    expect(db.tables.oauth_requests[0].status).toBe("pending");
  });

  it("deny answers access_denied", async () => {
    const { body } = await parsed(call("POST", `/oauth/requests/${requestId}/deny`));
    expect(new URL(body.data.redirect_url).searchParams.get("error")).toBe("access_denied");
  });

  it("a malformed request id is a 400, an unknown one a 404", async () => {
    expect((await parsed(call("GET", "/oauth/requests/nope"))).status).toBe(400);
    expect((await parsed(call("GET", "/oauth/requests/00000000-0000-4000-8000-00000000ffff"))).status).toBe(404);
  });
});
