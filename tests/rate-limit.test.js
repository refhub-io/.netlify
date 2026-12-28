// Per-key and per-user rate limits (#70): cost classes, buckets, the three modes, and failing open.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("../src/auth.js", async (importOriginal) => ({ ...(await importOriginal()), getSupabaseAdmin: () => ({ rpc: db.rpc }) }));

const { checkRateLimit, checkIpRateLimit, costClass } = await import("../src/rateLimit.js");
const { getConfig } = await import("../src/config.js");

const KEY = { authType: "api_key", userId: "u1", keyId: "k1", scopes: [], restrictedVaultIds: null };
const USER = { authType: "management_user", userId: "u2", email: null };
const saved = {};
const setEnv = (vars) => { for (const [k, v] of Object.entries(vars)) { if (!(k in saved)) saved[k] = process.env[k]; process.env[k] = v; } };

beforeEach(() => {
  db.rpc.mockReset();
  // vitest.config.js turns the limits off for every other test.
  setEnv({ REFHUB_API_RATE_LIMIT_MODE: "log" });
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; delete saved[k]; }
  vi.restoreAllMocks();
});

describe("costClass", () => {
  it.each([
    ["GET", "vaults/v1/items", "read"],
    ["GET", "vaults/v1", "read"],
    ["POST", "vaults/v1/items", "write"],
    ["PATCH", "vaults/v1/items/i1", "write"],
    ["DELETE", "inbox/x", "write"],
    ["POST", "vaults/v1/items/import-preview", "write"],
    ["POST", "vaults/v1/import/bibtex", "heavy"],
    ["GET", "vaults/v1/export", "heavy"],
    ["POST", "vaults/v1/items/upsert", "heavy"],
    ["GET", "vaults/v1/items/i1/pdf/content", "heavy"],
    ["POST", "vaults/v1/items/i1/pdf/session", "heavy"],
    ["POST", "publications/p1/pdf/complete", "heavy"],
    ["POST", "pdf-metadata", "heavy"],
    ["POST", "vaults/v1/expand", "heavy"], // several outside calls per request
  ])("%s /%s is %s", (method, path, cls) => {
    expect(costClass(method, path.split("/"))).toBe(cls);
  });
});

describe("checkRateLimit", () => {
  it("counts an API key's request in its key's bucket for the cost class, with the configured limit", async () => {
    db.rpc.mockResolvedValue({ data: [{ allowed: true, retry_after_seconds: 0, request_count: 1 }], error: null });
    expect(await checkRateLimit(KEY, "POST", ["vaults", "v1", "import", "doi"], "r1")).toBeNull();
    expect(db.rpc).toHaveBeenCalledWith("take_api_rate_limit", { p_bucket_key: "key:k1:heavy", p_max_requests: 20, p_window_ms: 60000 });
  });

  it("counts a signed-in user's request in the user's bucket", async () => {
    db.rpc.mockResolvedValue({ data: [{ allowed: true, retry_after_seconds: 0, request_count: 1 }], error: null });
    await checkRateLimit(USER, "GET", ["keys"], "r1");
    expect(db.rpc.mock.calls[0][1]).toMatchObject({ p_bucket_key: "user:u2:read", p_max_requests: 600 });
  });

  it("only logs a request over the limit in log mode", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    db.rpc.mockResolvedValue({ data: [{ allowed: false, retry_after_seconds: 12, request_count: 121 }], error: null });
    expect(await checkRateLimit(KEY, "PATCH", ["vaults", "v1"], "r1")).toBeNull();
    expect(warn).toHaveBeenCalledWith("API rate limit would refuse this request", expect.objectContaining({ bucket: "key:k1:write", count: 121, limit: 120 }));
  });

  it("refuses a request over the limit with 429, Retry-After and the details, in enforce mode", async () => {
    setEnv({ REFHUB_API_RATE_LIMIT_MODE: "enforce", REFHUB_API_RATE_LIMIT_WRITE: "5" });
    db.rpc.mockResolvedValue({ data: [{ allowed: false, retry_after_seconds: 12, request_count: 6 }], error: null });
    const res = await checkRateLimit(KEY, "POST", ["vaults", "v1", "items"], "r1");
    expect(res?.statusCode).toBe(429);
    expect(res?.headers?.["retry-after"]).toBe("12");
    expect(JSON.parse(res?.body ?? "{}").error).toMatchObject({
      code: "rate_limit_exceeded",
      details: { retry_after_seconds: 12, limit: 5, window_seconds: 60, cost_class: "write" },
    });
  });

  it("lets a request within the limit through in enforce mode", async () => {
    setEnv({ REFHUB_API_RATE_LIMIT_MODE: "enforce" });
    db.rpc.mockResolvedValue({ data: [{ allowed: true, retry_after_seconds: 0, request_count: 3 }], error: null });
    expect(await checkRateLimit(KEY, "GET", ["vaults"], "r1")).toBeNull();
  });

  it("doesn't touch the database in off mode", async () => {
    setEnv({ REFHUB_API_RATE_LIMIT_MODE: "off" });
    expect(await checkRateLimit(KEY, "GET", ["vaults"], "r1")).toBeNull();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("lets the request through when the check fails, returned or thrown", async () => {
    setEnv({ REFHUB_API_RATE_LIMIT_MODE: "enforce" });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    db.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "function not found" } });
    expect(await checkRateLimit(KEY, "GET", ["vaults"], "r1")).toBeNull();
    db.rpc.mockRejectedValueOnce(new Error("network down"));
    expect(await checkRateLimit(KEY, "GET", ["vaults"], "r1")).toBeNull();
    db.rpc.mockResolvedValueOnce({ data: [], error: null });
    expect(await checkRateLimit(KEY, "GET", ["vaults"], "r1")).toBeNull();
    expect(log).toHaveBeenCalledTimes(3);
  });

  it("defaults to log mode, and refuses a mode it doesn't know", () => {
    delete process.env.REFHUB_API_RATE_LIMIT_MODE;
    expect(getConfig().apiRateLimitMode).toBe("log");
    setEnv({ REFHUB_API_RATE_LIMIT_MODE: "enforced" });
    expect(() => getConfig()).toThrow("REFHUB_API_RATE_LIMIT_MODE must be log, enforce or off");
  });
});

describe("checkIpRateLimit (the OAuth server's unauthenticated endpoints)", () => {
  it("refuses over the limit even in log mode: nothing else protects these", async () => {
    db.rpc.mockResolvedValue({ data: [{ allowed: false, retry_after_seconds: 12, request_count: 11 }], error: null });
    const res = await checkIpRateLimit("203.0.113.9", "oauth_register", 10);
    expect(res?.statusCode).toBe(429);
    expect(db.rpc).toHaveBeenCalledWith("take_api_rate_limit", expect.objectContaining({ p_bucket_key: "ip:203.0.113.9:oauth_register", p_max_requests: 10 }));
  });

  it("lets requests through when limits are off, or the check fails", async () => {
    db.rpc.mockResolvedValue({ data: [{ allowed: false, retry_after_seconds: 12, request_count: 11 }], error: null });
    setEnv({ REFHUB_API_RATE_LIMIT_MODE: "off" });
    expect(await checkIpRateLimit("203.0.113.9", "oauth_register", 10)).toBeNull();
    setEnv({ REFHUB_API_RATE_LIMIT_MODE: "log" });
    db.rpc.mockRejectedValue(new Error("down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await checkIpRateLimit("203.0.113.9", "oauth_register", 10)).toBeNull();
  });
});
