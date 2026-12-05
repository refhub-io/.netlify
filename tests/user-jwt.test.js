import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";

// What the database answers to the self-test query.
let selfTest = { error: null, status: 200 };
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn((url, key, options) => ({
    kind: "user-scoped", key, options,
    from: () => ({ select: () => ({ limit: async () => selfTest }) }),
  })),
}));

import { createClient } from "@supabase/supabase-js";
import { getUserSupabase, mintUserJwt, resetUserQueryMode, userQueryMode, userScopedQueriesAvailable } from "../src/userJwt.js";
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
  selfTest = { error: null, status: 200 };
  resetUserQueryMode();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.mocked(console.error).mockRestore?.();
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
    expect(decode(payload)).toEqual({ sub: "user-1", role: "authenticated", aud: "authenticated", iat: 1000, exp: 1120, refhub_api_key_id: "key-1" });
    expect(crypto.verify("sha256", Buffer.from(`${header}.${payload}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true);
  });

  it("accepts the key wrapped in an array, as `supabase gen signing-key` can print it", () => {
    process.env.SUPABASE_JWT_SIGNING_KEY = JSON.stringify([JWK]);
    expect(decode(mintUserJwt("user-1").split(".")[0]).kid).toBe("test-kid");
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

  it("is unavailable until both variables are set", () => {
    delete process.env.SUPABASE_JWT_SIGNING_KEY;
    expect(userScopedQueriesAvailable()).toBe(false);
    expect(getUserSupabase({ userId: "user-1" })).toBeNull();
  });
});

describe("userQueryMode", () => {
  it("is rls once a token for a made-up user passes the database, and asks only once", async () => {
    expect(await userQueryMode()).toEqual({ mode: "rls" });
    expect(await userQueryMode()).toEqual({ mode: "rls" });
    expect(createClient).toHaveBeenCalledTimes(1);
  });

  it("stays on the service role when the key can't be read, without logging the value", async () => {
    process.env.SUPABASE_JWT_SIGNING_KEY = "****************xyzr";
    expect(await userQueryMode()).toEqual({ mode: "service_role", reason: "key_unreadable" });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("xyzr");
  });

  it("stays on the service role when the database refuses our token", async () => {
    selfTest = { error: { code: "PGRST301", message: "None of the keys was able to decode the JWT" }, status: 401 };
    expect(await userQueryMode()).toEqual({ mode: "service_role", reason: "token_rejected" });
  });

  it("says when it isn't configured", async () => {
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
    expect(await userQueryMode()).toEqual({ mode: "service_role", reason: "not_configured" });
  });
});

describe("runRoute", () => {
  const principal = { userId: "user-1", keyId: "key-1", scopes: new Set(["vaults:read"]) };
  const context = { requestId: "r" };
  const serviceRole = { kind: "service-role" };
  const route = (rls) => ({ route: { method: "GET", path: "/x", scope: "vaults:read", rls, run: vi.fn(async ({ supabase }) => ({ statusCode: 200, headers: { a: "b" }, body: supabase.kind })) }, params: {} });

  it("gives routes marked rls the user-scoped client, and every other route the service role", async () => {
    const rls = await runRoute(route(true), { supabase: serviceRole, principal, context });
    expect(rls.body).toBe("user-scoped");
    expect(rls.headers).toEqual({ a: "b", "X-RefHub-Query-Mode": "rls" });
    const plain = await runRoute(route(false), { supabase: serviceRole, principal, context });
    expect(plain.body).toBe("service-role");
    expect(plain.headers).toEqual({ a: "b" });
  });

  it("keeps the service role, and says why, when the database refuses our token", async () => {
    selfTest = { error: { code: "PGRST301", message: "nope" }, status: 401 };
    const res = await runRoute(route(true), { supabase: serviceRole, principal, context });
    expect(res.body).toBe("service-role");
    expect(res.headers["X-RefHub-Query-Mode"]).toBe("service_role; reason=token_rejected");
  });

  it("keeps the service role when the server isn't set up for user-scoped queries", async () => {
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
    const res = await runRoute(route(true), { supabase: serviceRole, principal, context });
    expect(res.body).toBe("service-role");
    expect(res.headers["X-RefHub-Query-Mode"]).toBe("service_role; reason=not_configured");
  });
});
