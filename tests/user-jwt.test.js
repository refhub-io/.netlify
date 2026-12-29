import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn((url, key, options) => ({ kind: "user-scoped", key, options })),
}));

import { createClient } from "@supabase/supabase-js";
import { getUserSupabase, mintUserJwt, userScopedQueriesAvailable } from "../src/userJwt.js";
import { runRoute } from "../src/router.js";

const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const JWK = { ...privateKey.export({ format: "jwk" }), kid: "test-kid", alg: "ES256" };
const decode = (part) => JSON.parse(Buffer.from(part, "base64url").toString());
const saved = {};

beforeEach(() => {
  for (const name of ["SUPABASE_PUBLISHABLE_KEY", "SUPABASE_JWT_SIGNING_KEY"]) saved[name] = process.env[name];
  process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
  process.env.SUPABASE_JWT_SIGNING_KEY = JSON.stringify(JWK);
  vi.mocked(createClient).mockClear();
});

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("mintUserJwt", () => {
  it("signs a short-lived ES256 token for the user that the public key verifies", () => {
    const token = mintUserJwt("user-1", { apiKeyId: "key-1", now: 1000 });
    const [header, payload, signature] = token.split(".");

    expect(decode(header)).toEqual({ alg: "ES256", typ: "JWT", kid: "test-kid" });
    // Issued 30 s back: a database clock a moment behind the API's would refuse "issued at future".
    // The expiry stays two minutes from now, so the token lives no longer.
    expect(decode(payload)).toEqual({ sub: "user-1", role: "authenticated", aud: "authenticated", iat: 970, exp: 1120, refhub_api_key_id: "key-1" });
    expect(crypto.verify("sha256", Buffer.from(`${header}.${payload}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true);
  });

  it("accepts the key wrapped in an array, as `supabase gen signing-key` can print it", () => {
    process.env.SUPABASE_JWT_SIGNING_KEY = JSON.stringify([JWK]);
    expect(decode(mintUserJwt("user-1").split(".")[0]).kid).toBe("test-kid");
  });

  it("says a value isn't JSON without quoting any of it", () => {
    process.env.SUPABASE_JWT_SIGNING_KEY = "k44Ipxe/nIsecret-looking-value";
    let error;
    try { mintUserJwt("user-1"); } catch (e) { error = e; }
    expect(error.message).toBe("SUPABASE_JWT_SIGNING_KEY is not valid JSON");
    expect(error.message).not.toContain("k44");
  });

  it("refuses a key that isn't a private P-256 JWK with a kid", () => {
    const { d, ...publicOnly } = JWK;
    process.env.SUPABASE_JWT_SIGNING_KEY = JSON.stringify(publicOnly);
    expect(() => mintUserJwt("user-1")).toThrow(/private EC P-256 JWK/);
    expect(d).toBeTruthy();
  });
});

describe("getUserSupabase", () => {
  it("queries with the publishable key and a token for the principal's user", async () => {
    const client = getUserSupabase({ userId: "user-1", keyId: "key-1" });
    expect(client.key).toBe("sb_publishable_test");
    expect(decode((await client.options.accessToken()).split(".")[1]).sub).toBe("user-1");
  });

  // A signed-in request already has the user's own Supabase token (checked by Supabase Auth):
  // it queries with that, instead of a token minted here.
  it("a signed-in user's own token is used as it is, nothing minted", async () => {
    const client = getUserSupabase({ authType: "management_user", userId: "user-1", email: null, accessToken: "the-users-own-token" });
    expect(await client.options.accessToken()).toBe("the-users-own-token");
    expect(client.actsAsUser).toBe(true);
  });

  it("is unavailable until both variables are set", () => {
    delete process.env.SUPABASE_JWT_SIGNING_KEY;
    expect(userScopedQueriesAvailable()).toBe(false);
    expect(getUserSupabase({ userId: "user-1" })).toBeNull();
  });
});

describe("runRoute", () => {
  const principal = { userId: "user-1", keyId: "key-1", scopes: new Set(["vaults:read"]) };
  const context = { requestId: "r" };
  const serviceRole = { kind: "service-role" };
  const route = (rls) => ({ route: { method: "GET", path: "/x", scope: "vaults:read", rls, run: vi.fn(async ({ supabase }) => supabase.kind) }, params: {} });

  it("gives routes marked rls the user-scoped client, and every other route the service role", async () => {
    expect(await runRoute(route(true), { supabase: serviceRole, principal, context })).toBe("user-scoped");
    expect(await runRoute(route(false), { supabase: serviceRole, principal, context })).toBe("service-role");
    expect(createClient).toHaveBeenCalledTimes(1);
  });

  it("keeps the service role when the server isn't set up for user-scoped queries", async () => {
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
    expect(await runRoute(route(true), { supabase: serviceRole, principal, context })).toBe("service-role");
  });
});
