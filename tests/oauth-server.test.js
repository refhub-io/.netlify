// refhub's own OAuth server for chat apps (refhub-io/.netlify#102): discovery, registration, authorize,
// the consent page's approve / deny, and the token exchange, whose access token is an API key made
// with the scopes and vaults the user chose. PKCE S256, exact redirects, single-use hashed codes.
import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { fakeDb } from "./bibbi-fake-db.js";

const oauth = await import("../src/oauth/server.js");
const API = "https://api.test";
const APP = "https://refhub.test";
const USER = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const V1 = "00000001-0000-4000-8000-000000000001";
const V2 = "00000002-0000-4000-8000-000000000002";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const principal = (userId = USER) => ({ authType: "management_user", userId });
const verifier = "a-long-random-pkce-verifier-0123456789-abcdefghijklmnop";
const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");

function world() {
  return fakeDb({
    oauth_clients: [{ client_id: "rhc_claude", client_name: "Claude", redirect_uris: [REDIRECT], created_at: "2026-12-27T00:00:00Z" }],
    oauth_requests: [],
    api_keys: [],
    api_key_vaults: [],
    vaults: [{ id: V1, user_id: USER }, { id: V2, user_id: OTHER }],
    vault_shares: [],
  });
}
const startQuery = (over = {}) => ({ response_type: "code", client_id: "rhc_claude", redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "st-1", ...over });
/** Start a sign-in and return its request id. */
async function start(db, over = {}) {
  const out = await oauth.startAuthorization(db, startQuery(over), { appBaseUrl: APP });
  return new URL(out.location).searchParams.get("request");
}
/** Start, approve with this choice, and return the code. */
async function approved(db, choice = { scopes: ["vaults:read"], vault_ids: [] }) {
  const id = await start(db);
  const out = await oauth.approveRequest(db, principal(), id, choice);
  return { id, code: new URL(out.body.data.redirect_url).searchParams.get("code") };
}
const exchange = (db, code, over = {}) => oauth.exchangeCode(db, { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: "rhc_claude", code_verifier: verifier, ...over });

describe("discovery", () => {
  it("the protected resource names refhub's API as its sign-in server", () => {
    expect(oauth.protectedResourceMetadata(API)).toEqual({ resource: `${API}/mcp`, authorization_servers: [API], bearer_methods_supported: ["header"], resource_name: "refhub" });
  });

  it("the authorization server lists its endpoints: code flow, PKCE S256, public clients", () => {
    expect(oauth.authServerMetadata(API)).toEqual({
      issuer: API, authorization_endpoint: `${API}/oauth/authorize`, token_endpoint: `${API}/oauth/token`, registration_endpoint: `${API}/oauth/register`,
      response_types_supported: ["code"], grant_types_supported: ["authorization_code"], code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"], scopes_supported: ["vaults:read", "vaults:write", "vaults:export", "vaults:admin"],
    });
  });
});

describe("redirect addresses", () => {
  it("take https, or http only for this machine, and never a fragment", () => {
    for (const ok of [REDIRECT, "https://chatgpt.com/connector_platform_oauth_redirect", "http://localhost:6274/cb", "http://127.0.0.1/cb"]) expect(oauth.validRedirectUri(ok), ok).toBe(true);
    for (const bad of ["http://evil.example/cb", "https://x.example/cb#frag", "javascript:alert(1)", "ftp://x/y", "not a url", "", `https://a.example/${"x".repeat(2050)}`]) expect(oauth.validRedirectUri(bad).toString(), bad.slice(0, 40)).toBe("false");
  });
});

describe("registration", () => {
  it("registers a public client and answers RFC 7591 fields", async () => {
    const db = world();
    const out = await oauth.registerClient(db, { client_name: "ChatGPT", redirect_uris: ["https://chatgpt.com/cb"] });
    expect(out.status).toBe(201);
    expect(out.body).toMatchObject({ client_name: "ChatGPT", redirect_uris: ["https://chatgpt.com/cb"], token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"] });
    expect(out.body.client_id).toMatch(/^rhc_[A-Za-z0-9_-]{20,}$/);
    expect(db.tables.oauth_clients.find((c) => c.client_id === out.body.client_id)).toMatchObject({ client_name: "ChatGPT" });
  });

  it("refuses bad redirect addresses and missing metadata, in RFC 7591's error shape", async () => {
    const db = world();
    expect((await oauth.registerClient(db, { client_name: "x", redirect_uris: ["http://evil.example/cb"] })).body.error).toBe("invalid_redirect_uri");
    expect((await oauth.registerClient(db, { client_name: "x", redirect_uris: Array(11).fill(REDIRECT) })).body.error).toBe("invalid_redirect_uri");
    expect((await oauth.registerClient(db, { client_name: "x" })).body.error).toBe("invalid_client_metadata");
    expect((await oauth.registerClient(db, null)).status).toBe(400);
    expect(db.tables.oauth_clients).toHaveLength(1);
  });

  it("names an unnamed app plainly", async () => {
    const out = await oauth.registerClient(world(), { redirect_uris: [REDIRECT] });
    expect(out.body.client_name).toBe("an unnamed app");
  });
});

describe("authorize", () => {
  it("an unknown app or a redirect it didn't register gets an error page, never a redirect", async () => {
    const db = world();
    for (const over of [{ client_id: "rhc_nobody" }, { redirect_uri: "https://evil.example/cb" }]) {
      const out = await oauth.startAuthorization(db, startQuery(over), { appBaseUrl: APP });
      expect(out.type, JSON.stringify(over)).toBe("error");
      expect(out.location).toBeUndefined();
    }
    expect(db.tables.oauth_requests).toHaveLength(0);
  });

  it("other mistakes get the error page too, never a redirect (registration is open: no open redirect)", async () => {
    const db = world();
    for (const over of [{ response_type: "token" }, { code_challenge: undefined }, { code_challenge_method: "plain" }, { code_challenge: "short" }]) {
      const out = await oauth.startAuthorization(db, startQuery(over), { appBaseUrl: APP });
      expect(out.type, JSON.stringify(over)).toBe("error");
      expect(out.location).toBeUndefined();
    }
    expect(db.tables.oauth_requests).toHaveLength(0);
  });

  it("starting one clears sign-ins that expired over a day ago", async () => {
    const db = world();
    db.tables.oauth_requests.push({ id: "old", client_id: "rhc_claude", status: "pending", expires_at: new Date(Date.now() - 2 * 86400_000).toISOString() });
    db.tables.oauth_requests.push({ id: "recent", client_id: "rhc_claude", status: "denied", expires_at: new Date(Date.now() - 3600_000).toISOString() });
    await start(db);
    expect(db.tables.oauth_requests.map((r) => r.id)).toEqual(expect.arrayContaining(["recent"]));
    expect(db.tables.oauth_requests.find((r) => r.id === "old")).toBeUndefined();
  });

  it("a good request is stored pending and sent to the consent page", async () => {
    const db = world();
    const out = await oauth.startAuthorization(db, startQuery(), { appBaseUrl: APP });
    const url = new URL(out.location);
    expect(`${url.origin}${url.pathname}`).toBe(`${APP}/oauth/consent`);
    const row = db.tables.oauth_requests.find((r) => r.id === url.searchParams.get("request"));
    expect(row).toMatchObject({ client_id: "rhc_claude", redirect_uri: REDIRECT, code_challenge: challenge, state: "st-1", status: "pending" });
  });
});

describe("the consent page's routes", () => {
  it("shows the app's name and where it returns to", async () => {
    const db = world();
    const id = await start(db);
    const out = await oauth.consentRequest(db, id);
    expect(out.body.data).toMatchObject({ id, client_name: "Claude", redirect_host: "claude.ai", verified: true, status: "pending" });
  });

  it("an app is verified only by a known return host, never by its name", async () => {
    const db = world();
    db.tables.oauth_clients.push({ client_id: "rhc_fake", client_name: "Claude", redirect_uris: ["https://claude-ai.attacker.net/cb"] });
    const out = await oauth.startAuthorization(db, startQuery({ client_id: "rhc_fake", redirect_uri: "https://claude-ai.attacker.net/cb" }), { appBaseUrl: APP });
    const id = new URL(out.location).searchParams.get("request");
    expect((await oauth.consentRequest(db, id)).body.data).toMatchObject({ client_name: "Claude", redirect_host: "claude-ai.attacker.net", verified: false });
    for (const host of ["claude.ai", "chatgpt.com", "chat.openai.com"]) expect(oauth.isVerifiedHost(host), host).toBe(true);
    for (const host of ["claude.ai.evil.net", "evilclaude.ai", "localhost:6274"]) expect(oauth.isVerifiedHost(host), host).toBe(false);
  });

  it("approving stores the choice and a hashed code, and sends the browser back with code and state", async () => {
    const db = world();
    const id = await start(db);
    const out = await oauth.approveRequest(db, principal(), id, { scopes: ["vaults:read", "vaults:write"], vault_ids: [V1] });
    const url = new URL(out.body.data.redirect_url);
    expect(url.searchParams.get("state")).toBe("st-1");
    const code = url.searchParams.get("code");
    const row = db.tables.oauth_requests.find((r) => r.id === id);
    expect(row).toMatchObject({ status: "approved", user_id: USER, scopes: ["vaults:read", "vaults:write"], vault_ids: [V1], code_hash: oauth.hashOAuthCode(code) });
    expect(JSON.stringify(row)).not.toContain(code);
  });

  it("refuses a vault the user can't reach, bad scopes, an expired or already-decided request", async () => {
    const db = world();
    const id = await start(db);
    expect((await oauth.approveRequest(db, principal(), id, { scopes: ["vaults:read"], vault_ids: [V2] })).body.error.code).toBe("invalid_vault_ids");
    expect((await oauth.approveRequest(db, principal(), id, { scopes: ["vaults:write"], vault_ids: [] })).body.error.code).toBe("invalid_scopes");
    await oauth.approveRequest(db, principal(), id, { scopes: ["vaults:read"], vault_ids: [] });
    expect((await oauth.approveRequest(db, principal(), id, { scopes: ["vaults:read"], vault_ids: [] })).status).toBe(409);
    const late = await start(db);
    db.tables.oauth_requests.find((r) => r.id === late).expires_at = new Date(Date.now() - 1000).toISOString();
    expect((await oauth.approveRequest(db, principal(), late, { scopes: ["vaults:read"], vault_ids: [] })).status).toBe(410);
  });

  it("denying sends the browser back with access_denied and state", async () => {
    const db = world();
    const id = await start(db);
    const out = await oauth.denyRequest(db, principal(), id);
    const url = new URL(out.body.data.redirect_url);
    expect([url.searchParams.get("error"), url.searchParams.get("state")]).toEqual(["access_denied", "st-1"]);
    expect(db.tables.oauth_requests.find((r) => r.id === id).status).toBe("denied");
  });
});

describe("the token exchange", () => {
  it("swaps the code and PKCE verifier for an API key made with the user's choice", async () => {
    const db = world();
    const { id, code } = await approved(db, { scopes: ["vaults:read", "vaults:write"], vault_ids: [V1] });
    const out = await exchange(db, code);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ token_type: "Bearer", scope: "vaults:read vaults:write" });
    expect(out.body.access_token).toMatch(/^rhk_/);
    const key = db.tables.api_keys[0];
    expect(key).toMatchObject({ owner_user_id: USER, oauth_client_id: "rhc_claude", scopes: ["vaults:read", "vaults:write"], label: "Claude via claude.ai (connected app)" });
    expect(db.tables.api_key_vaults).toEqual([expect.objectContaining({ api_key_id: key.id, vault_id: V1 })]);
    expect(db.tables.oauth_requests.find((r) => r.id === id)).toMatchObject({ status: "exchanged", api_key_id: key.id });
  });

  it("a code works once", async () => {
    const db = world();
    const { code } = await approved(db);
    expect((await exchange(db, code)).status).toBe(200);
    expect((await exchange(db, code)).body.error).toBe("invalid_grant");
    expect(db.tables.api_keys).toHaveLength(1);
  });

  it("the wrong verifier, redirect, app, an expired or unknown code: invalid_grant, and no key", async () => {
    const db = world();
    const { id, code } = await approved(db);
    for (const over of [{ code_verifier: "wrong-verifier-wrong-verifier-wrong-verifier-123" }, { redirect_uri: "https://claude.ai/other" }, { client_id: "rhc_other" }, { code: "nope" }]) {
      expect((await exchange(db, code, over)).body.error, JSON.stringify(over)).toBe("invalid_grant");
    }
    db.tables.oauth_requests.find((r) => r.id === id).expires_at = new Date(Date.now() - 1000).toISOString();
    expect((await exchange(db, code)).body.error).toBe("invalid_grant");
    expect(db.tables.api_keys).toHaveLength(0);
  });

  it("only the authorization_code grant, with every field", async () => {
    const db = world();
    expect((await oauth.exchangeCode(db, { grant_type: "client_credentials" })).body.error).toBe("unsupported_grant_type");
    expect((await oauth.exchangeCode(db, { grant_type: "authorization_code", code: "x" })).body.error).toBe("invalid_request");
  });

  it("approving the same app again replaces its key (one active per user per app)", async () => {
    const db = world();
    const first = await approved(db);
    await exchange(db, first.code);
    const second = await approved(db);
    await exchange(db, second.code);
    const active = db.tables.api_keys.filter((k) => !k.revoked_at);
    expect(db.tables.api_keys).toHaveLength(2);
    expect(active).toHaveLength(1);
  });
});
