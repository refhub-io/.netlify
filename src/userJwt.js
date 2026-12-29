// Querying as the API key's owner (#49): the API signs a short-lived access token for the user with
// the project's ES256 signing key (SUPABASE_JWT_SIGNING_KEY, the private JWK imported into Supabase
// as its current key), and queries with it and the publishable key, so the database's RLS policies
// decide what the request may read, exactly as for the web app. The API's own checks shrink to what
// RLS can't know: the key's scopes and its vault restriction.
//
// The token carries no `email` claim, so SQL that reads auth.email() (get_library) wouldn't see
// email-only invitations; no route that queries this way calls such a function.
//
// Without SUPABASE_JWT_SIGNING_KEY and SUPABASE_PUBLISHABLE_KEY, getUserSupabase returns null and
// callers keep the service role.
import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { getConfig } from "./config.js";

const TOKEN_TTL_SECONDS = 120; // a function runs for at most 60 s
/** How far back a minted token's issued-at goes, for clock differences between the API and the database. */
const ISSUED_AT_LEEWAY_SECONDS = 30;

/** @type {{ kid: string; privateKey: crypto.KeyObject } | null} */
let cachedKey = null;
/** @type {string | null} */
let cachedKeySource = null;

/** The signing key from SUPABASE_JWT_SIGNING_KEY: a private EC P-256 JWK, or a one-element array of one. */
function signingKey() {
  const source = getConfig().supabaseJwtSigningKey;
  if (!source) return null;
  if (cachedKeySource === source) return cachedKey;
  let jwk;
  try {
    jwk = JSON.parse(source);
  } catch {
    // JSON.parse's own message quotes the start of the value: never let it reach the logs.
    throw new Error("SUPABASE_JWT_SIGNING_KEY is not valid JSON");
  }
  if (Array.isArray(jwk)) jwk = jwk[0];
  if (jwk?.kty !== "EC" || jwk?.crv !== "P-256" || !jwk?.d || !jwk?.kid) {
    throw new Error("SUPABASE_JWT_SIGNING_KEY must be a private EC P-256 JWK with a kid");
  }
  cachedKey = { kid: jwk.kid, privateKey: crypto.createPrivateKey({ key: jwk, format: "jwk" }) };
  cachedKeySource = source;
  return cachedKey;
}

const b64url = (/** @type {unknown} */ value) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** An ES256 access token for `userId`, valid for two minutes, marked as made for an API key. */
/**
 * @param {string} userId
 * @param {{ apiKeyId?: string | null; now?: number }} [options]
 */
export function mintUserJwt(userId, { apiKeyId = null, now = Math.floor(Date.now() / 1000) } = {}) {
  const key = signingKey();
  if (!key) throw new Error("SUPABASE_JWT_SIGNING_KEY is not set");
  const header = b64url({ alg: "ES256", typ: "JWT", kid: key.kid });
  const payload = b64url({
    sub: userId,
    role: "authenticated",
    aud: "authenticated",
    // Issued a little in the past: a database clock a moment behind ours would otherwise refuse a
    // fresh token as "issued at future". The expiry below is still from now: no longer-lived token.
    iat: now - ISSUED_AT_LEEWAY_SECONDS,
    exp: now + TOKEN_TTL_SECONDS,
    // Lets the database and the logs tell an API-key request from a browser session.
    refhub_api_key_id: apiKeyId,
  });
  const signature = crypto
    .sign("sha256", Buffer.from(`${header}.${payload}`), { key: key.privateKey, dsaEncoding: "ieee-p1363" })
    .toString("base64url");
  return `${header}.${payload}.${signature}`;
}

export function userScopedQueriesAvailable() {
  const config = getConfig();
  return Boolean(config.supabasePublishableKey && config.supabaseJwtSigningKey);
}

/**
 * A Supabase client that queries as the principal's user, under RLS, or null when the server
 * isn't set up for it (callers then keep the service role).
 */
/**
 * @param {import('./types.js').Principal | null | undefined} principal
 * @returns {import('./types.js').Supabase | null}
 */
export function getUserSupabase(principal) {
  if (!principal?.userId || !userScopedQueriesAvailable()) return null;
  const config = getConfig();
  // A signed-in request brings the user's own Supabase token (already checked by Supabase Auth): query
  // with it as it is. Only an API key's request needs a token minted here.
  const token = principal.authType === "management_user" && principal.accessToken
    ? principal.accessToken
    : mintUserJwt(principal.userId, { apiKeyId: principal.keyId ?? null });
  // userScopedQueriesAvailable() checked the publishable key is set.
  const client = createClient(config.supabaseUrl, /** @type {string} */ (config.supabasePublishableKey), {
    accessToken: async () => token,
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // Lets helpers pick the RPCs that take the user from the session (createVaultPublicationAs).
  Object.defineProperty(client, "actsAsUser", { value: true });
  return client;
}
