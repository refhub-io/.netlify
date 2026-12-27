// refhub's own OAuth server for chat apps (refhub-io/.netlify#102). claude.ai and ChatGPT sign in here, so
// they never hold a Supabase token: the access token is an API key made with the scopes and vaults
// the user chose on refhub.io's consent page, and it works only with refhub's API.
//
// The authorization code flow with PKCE (S256 only), public clients (no secret), dynamic client
// registration, exact redirect matches, and one-time codes stored only as a hash, for 10 minutes.
// Every function takes the service-role client: the tables are the API's alone.
import crypto from "node:crypto";
import { API_SCOPES } from "../auth.js";
import { createManagedKey, normalizeRequestedScopes, resolveManagedVaultIds } from "../routes/keys.js";

const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_REDIRECTS = 10;
const MAX_REDIRECT_LENGTH = 2048;
// Chat apps known by where they send the browser back: only these show as verified on the consent
// page. A name is whatever an app registered with, so it never verifies anything.
const VERIFIED_HOSTS = ["claude.ai", "chatgpt.com", "chat.openai.com"];

/** Whether a return host belongs to a known chat app (exact host, no subdomains). @param {string} host */
export const isVerifiedHost = (host) => VERIFIED_HOSTS.includes(host);

/** RFC 9728: what /mcp is, and who signs people in to it. @param {string} origin */
export const protectedResourceMetadata = (origin) => ({
  resource: `${origin}/mcp`,
  authorization_servers: [origin],
  bearer_methods_supported: ["header"],
  resource_name: "refhub",
});

/** RFC 8414: this authorization server's endpoints and what it supports. @param {string} origin */
export const authServerMetadata = (origin) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/oauth/authorize`,
  token_endpoint: `${origin}/oauth/token`,
  registration_endpoint: `${origin}/oauth/register`,
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"],
  scopes_supported: Object.values(API_SCOPES),
});

/** A redirect address an app may register: https, or http on this machine only; no fragment. @param {unknown} uri */
export function validRedirectUri(uri) {
  if (typeof uri !== "string" || !uri || uri.length > MAX_REDIRECT_LENGTH) return false;
  let url;
  try { url = new URL(uri); } catch { return false; }
  if (url.hash) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
}

/** @param {string} value */
export const hashOAuthCode = (value) => crypto.createHash("sha256").update(value).digest("hex");
/** @param {string} verifier */
const s256 = (verifier) => crypto.createHash("sha256").update(verifier).digest("base64url");
/** Constant-time comparison of two strings. @param {string} a @param {string} b */
const sameText = (a, b) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
/** @param {string} uri @param {Record<string, string | null | undefined>} params */
const withParams = (uri, params) => {
  const url = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, v);
  return url.toString();
};
/** @param {number} status @param {string} code @param {string} message */
const apiError = (status, code, message) => ({ status, body: { error: { code, message } } });

/**
 * POST /oauth/register (RFC 7591): a public client.
 * @param {import('../types.js').Supabase} db
 * @param {any} body
 */
export async function registerClient(db, body) {
  const meta = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (!meta || !Array.isArray(meta.redirect_uris) || meta.redirect_uris.length === 0) {
    return { status: 400, body: { error: "invalid_client_metadata", error_description: "redirect_uris (1 to 10 addresses) is required" } };
  }
  if (meta.redirect_uris.length > MAX_REDIRECTS || !meta.redirect_uris.every(validRedirectUri)) {
    return { status: 400, body: { error: "invalid_redirect_uri", error_description: `1 to ${MAX_REDIRECTS} redirect addresses, each https (or http on localhost), without a fragment` } };
  }
  const name = typeof meta.client_name === "string" && meta.client_name.trim() ? meta.client_name.trim().slice(0, 200) : "an unnamed app";
  const clientId = `rhc_${crypto.randomBytes(18).toString("base64url")}`;
  const redirectUris = [...new Set(/** @type {string[]} */ (meta.redirect_uris))];
  const { error } = await db.from("oauth_clients").insert({ client_id: clientId, client_name: name, redirect_uris: redirectUris });
  if (error) throw error;
  return {
    status: 201,
    body: {
      client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: redirectUris,
      token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"],
    },
  };
}

/**
 * GET /oauth/authorize: check the request, store it, and send the browser to refhub.io's consent page.
 * Any mistake gets an error page, never a redirect.
 * @param {import('../types.js').Supabase} db
 * @param {Record<string, string | undefined>} q
 * @param {{ appBaseUrl: string }} options
 * @returns {Promise<{ type: "redirect"; location: string } | { type: "error"; status: number; message: string }>}
 */
export async function startAuthorization(db, q, { appBaseUrl }) {
  const clientId = String(q.client_id ?? "");
  const redirectUri = String(q.redirect_uri ?? "");
  const { data: client, error } = clientId ? await db.from("oauth_clients").select("client_id, redirect_uris").eq("client_id", clientId).maybeSingle() : { data: null, error: null };
  if (error) throw error;
  if (!client) return { type: "error", status: 400, message: "This app isn't registered with refhub." };
  if (!(client.redirect_uris ?? []).includes(redirectUri)) return { type: "error", status: 400, message: "This app's return address doesn't match the one it registered." };
  // Registration is open, so the app's redirect is unverified: errors show refhub's page rather than
  // redirecting there (RFC 9700 §4.11.2), or the authorize link would be an open redirect.
  const fail = (/** @type {string} */ message) => ({ type: /** @type {const} */ ("error"), status: 400, message });
  if (q.response_type !== "code") return fail("This app asked for a kind of sign-in refhub doesn't offer (response_type must be code).");
  if (q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(String(q.code_challenge ?? ""))) return fail("This app didn't send a valid PKCE challenge (S256), which refhub requires.");
  // Sign-ins that ended over a day ago are no use to anyone: clear them as new ones start.
  const { error: cleanupError } = await db.from("oauth_requests").delete().lt("expires_at", new Date(Date.now() - 86400_000).toISOString());
  if (cleanupError) console.error("oauth: clearing old sign-ins failed", { code: cleanupError.code });
  const { data: row, error: insertError } = await db.from("oauth_requests")
    .insert({ client_id: clientId, redirect_uri: redirectUri, state: q.state ?? null, code_challenge: String(q.code_challenge), status: "pending", expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString() })
    .select("id").single();
  if (insertError) throw insertError;
  return { type: "redirect", location: withParams(`${appBaseUrl.replace(/\/$/, "")}/oauth/consent`, { request: /** @type {any} */ (row).id }) };
}

/**
 * The request a consent page shows, if it's still waiting.
 * @param {import('../types.js').Supabase} db
 * @param {string} id
 */
async function pendingRequest(db, id) {
  const { data, error } = await db.from("oauth_requests").select("id, client_id, redirect_uri, state, status, expires_at").eq("id", id).maybeSingle();
  if (error) {
    if (error.code === "22P02") return { problem: apiError(404, "request_not_found", "No such sign-in request") };
    throw error;
  }
  if (!data) return { problem: apiError(404, "request_not_found", "No such sign-in request") };
  if (data.status !== "pending") return { problem: apiError(409, "request_decided", "This sign-in request was already answered") };
  if (new Date(data.expires_at).getTime() <= Date.now()) return { problem: apiError(410, "request_expired", "This sign-in request has expired: start again from the app") };
  return { request: data };
}

/**
 * GET /oauth/requests/:id (signed in): what the consent page shows.
 * @param {import('../types.js').Supabase} db
 * @param {string} id
 */
export async function consentRequest(db, id) {
  const { data, error } = await db.from("oauth_requests").select("id, client_id, redirect_uri, status, expires_at").eq("id", id).maybeSingle();
  if (error && error.code !== "22P02") throw error;
  if (!data) return apiError(404, "request_not_found", "No such sign-in request");
  const { data: client, error: clientError } = await db.from("oauth_clients").select("client_name").eq("client_id", data.client_id).maybeSingle();
  if (clientError) throw clientError;
  const expired = new Date(data.expires_at).getTime() <= Date.now();
  return {
    status: 200,
    body: { data: { id: data.id, client_name: client?.client_name ?? "an unnamed app", redirect_host: new URL(data.redirect_uri).host, verified: isVerifiedHost(new URL(data.redirect_uri).host), status: expired && data.status === "pending" ? "expired" : data.status, expires_at: data.expires_at } },
  };
}

/**
 * POST /oauth/requests/:id/approve (signed in): the user's choice of scopes and vaults; a one-time
 * code (its hash stored) for the app, valid 10 minutes.
 * @param {import('../types.js').Supabase} db
 * @param {{ userId: string }} principal
 * @param {string} id
 * @param {any} body { scopes, vault_ids }
 */
export async function approveRequest(db, principal, id, body) {
  const { request, problem } = await pendingRequest(db, id);
  if (problem) return problem;
  const scopes = normalizeRequestedScopes(body?.scopes);
  if (scopes.error) return apiError(400, scopes.error, scopes.message);
  const vaults = await resolveManagedVaultIds(db, principal.userId, Array.isArray(body?.vault_ids) ? body.vault_ids : []);
  if (vaults.error) return { status: 403, body: { error: { code: vaults.error, message: vaults.message, details: { vault_ids: vaults.details } } } };
  const code = crypto.randomBytes(32).toString("base64url");
  const { data: updated, error } = await db.from("oauth_requests")
    .update({ status: "approved", user_id: principal.userId, scopes: scopes.value, vault_ids: vaults.value, code_hash: hashOAuthCode(code), expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString() })
    .eq("id", id).eq("status", "pending").select("id");
  if (error) throw error;
  if (!updated?.length) return apiError(409, "request_decided", "This sign-in request was already answered");
  return { status: 200, body: { data: { redirect_url: withParams(request.redirect_uri, { code, state: request.state }) } } };
}

/**
 * POST /oauth/requests/:id/deny (signed in): back to the app with access_denied.
 * @param {import('../types.js').Supabase} db
 * @param {{ userId: string }} principal
 * @param {string} id
 */
export async function denyRequest(db, principal, id) {
  const { request, problem } = await pendingRequest(db, id);
  if (problem) return problem;
  const { error } = await db.from("oauth_requests").update({ status: "denied", user_id: principal.userId }).eq("id", id).eq("status", "pending");
  if (error) throw error;
  return { status: 200, body: { data: { redirect_url: withParams(request.redirect_uri, { error: "access_denied", error_description: "The user said no", state: request.state }) } } };
}

/** RFC 6749 §5.2 error. @param {string} error @param {string} description */
const tokenError = (error, description) => ({ status: 400, body: { error, error_description: description } });

/**
 * POST /oauth/token: the code and PKCE verifier for the access token, which is an API key made now
 * with the approved scopes and vaults (the app's previous key, if any, revoked). A code works once.
 * @param {import('../types.js').Supabase} db
 * @param {Record<string, unknown>} body
 */
export async function exchangeCode(db, body) {
  if (body?.grant_type !== "authorization_code") return tokenError("unsupported_grant_type", "only grant_type=authorization_code");
  const code = String(body.code ?? ""), redirectUri = String(body.redirect_uri ?? ""), clientId = String(body.client_id ?? ""), verifier = String(body.code_verifier ?? "");
  if (!code || !redirectUri || !clientId || !verifier) return tokenError("invalid_request", "code, redirect_uri, client_id and code_verifier are required");
  const invalid = tokenError("invalid_grant", "the code is invalid, expired, already used, or doesn't match this request");
  const { data: request, error } = await db.from("oauth_requests")
    .select("id, client_id, redirect_uri, code_challenge, status, user_id, scopes, vault_ids, expires_at")
    .eq("code_hash", hashOAuthCode(code)).maybeSingle();
  if (error) throw error;
  if (!request || request.status !== "approved" || new Date(request.expires_at).getTime() <= Date.now()) return invalid;
  if (request.client_id !== clientId || request.redirect_uri !== redirectUri || !sameText(s256(verifier), request.code_challenge)) return invalid;
  // Claim the code before making the key, so two exchanges at once can't both succeed.
  const { data: claimed, error: claimError } = await db.from("oauth_requests").update({ status: "exchanged" }).eq("id", request.id).eq("status", "approved").select("id");
  if (claimError) throw claimError;
  if (!claimed?.length) return invalid;
  const { data: client } = await db.from("oauth_clients").select("client_name").eq("client_id", clientId).maybeSingle();
  const made = await createManagedKey(db, {
    userId: /** @type {string} */ (request.user_id),
    // The return host too: an app can call itself anything, the host tells two "Claude"s apart.
    label: `${(client?.client_name ?? "an unnamed app").slice(0, 80)} via ${new URL(redirectUri).host} (connected app)`,
    scopes: /** @type {string[]} */ (request.scopes ?? []),
    vaultIds: /** @type {string[]} */ (request.vault_ids ?? []),
    oauthClientId: clientId,
  });
  if (!made.ok) return { status: 500, body: { error: "server_error", error_description: made.message } };
  const { error: linkError } = await db.from("oauth_requests").update({ api_key_id: made.id }).eq("id", request.id);
  if (linkError) console.error("oauth: linking the request to its key failed", { code: linkError.code });
  return { status: 200, body: { access_token: made.rawKey, token_type: "Bearer", scope: (request.scopes ?? []).join(" ") } };
}
