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

let cachedKey = null;
let cachedKeySource = null;

/**
 * The signing key from SUPABASE_JWT_SIGNING_KEY: a private EC P-256 JWK, or a one-element array of
 * one. Throws when the value can't be used; never includes the value in the error.
 */
function signingKey() {
  const source = getConfig().supabaseJwtSigningKey;
  if (!source) return null;
  if (cachedKeySource === source) return cachedKey;
  let jwk;
  try {
    jwk = JSON.parse(source);
  } catch {
    throw new Error(`SUPABASE_JWT_SIGNING_KEY is not valid JSON (length ${source.length})`);
  }
  if (Array.isArray(jwk)) jwk = jwk[0];
  if (jwk?.kty !== "EC" || jwk?.crv !== "P-256" || !jwk?.d || !jwk?.kid) {
    throw new Error("SUPABASE_JWT_SIGNING_KEY must be a private EC P-256 JWK with a kid");
  }
  cachedKey = { kid: jwk.kid, privateKey: crypto.createPrivateKey({ key: jwk, format: "jwk" }) };
  cachedKeySource = source;
  return cachedKey;
}

const b64url = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** An ES256 access token for `userId`, valid for two minutes, marked as made for an API key. */
export function mintUserJwt(userId, { apiKeyId = null, now = Math.floor(Date.now() / 1000) } = {}) {
  const key = signingKey();
  if (!key) throw new Error("SUPABASE_JWT_SIGNING_KEY is not set");
  const header = b64url({ alg: "ES256", typ: "JWT", kid: key.kid });
  const payload = b64url({
    sub: userId,
    role: "authenticated",
    aud: "authenticated",
    iat: now,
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

function userClient(userId, apiKeyId) {
  const config = getConfig();
  const token = mintUserJwt(userId, { apiKeyId });
  return createClient(config.supabaseUrl, config.supabasePublishableKey, {
    accessToken: async () => token,
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

let modeCheck = null;
let modeCheckSource = null;

/**
 * Whether this instance queries as the user: `{ mode: "rls" }`, or `{ mode: "service_role", reason }`
 * with reason `not_configured`, `key_unreadable` (the key can't be read), `token_rejected` (the
 * database refused a token we signed, e.g. the key isn't the project's) or `self_test_failed`
 * (the check itself couldn't run; tried again on the next request). The first call on an instance
 * signs a token for a made-up user and runs one harmless query; the answer is kept per key.
 */
export async function userQueryMode() {
  const config = getConfig();
  if (!userScopedQueriesAvailable()) return { mode: "service_role", reason: "not_configured" };
  const source = `${config.supabaseUrl}|${config.supabasePublishableKey}|${config.supabaseJwtSigningKey}`;
  if (modeCheck && modeCheckSource === source) return modeCheck;
  modeCheckSource = source;
  modeCheck = (async () => {
    let client;
    try {
      client = userClient(crypto.randomUUID(), null);
    } catch (error) {
      console.error("User-scoped queries off: the signing key can't be used", { message: error.message });
      return { mode: "service_role", reason: "key_unreadable" };
    }
    try {
      const { error, status } = await client.from("vaults").select("id").limit(1);
      if (!error) return { mode: "rls" };
      console.error("User-scoped queries off: the database refused a token signed with SUPABASE_JWT_SIGNING_KEY", { status, code: error.code, message: error.message });
      return { mode: "service_role", reason: "token_rejected" };
    } catch (error) {
      console.error("User-scoped query self-test failed", { message: error?.message });
      modeCheck = null;
      return { mode: "service_role", reason: "self_test_failed" };
    }
  })();
  return modeCheck;
}

/**
 * A Supabase client that queries as the principal's user, under RLS, or null when the server
 * isn't set up for it (callers then keep the service role). Callers check userQueryMode() first.
 */
export function getUserSupabase(principal) {
  if (!principal?.userId || !userScopedQueriesAvailable()) return null;
  try {
    return userClient(principal.userId, principal.keyId ?? null);
  } catch (error) {
    console.error("User-scoped client unavailable", { message: error.message });
    return null;
  }
}

/** For tests: forget the cached self-test result. */
export function resetUserQueryMode() {
  modeCheck = null;
  modeCheckSource = null;
}
