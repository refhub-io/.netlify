import { afterEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { assertPublicUrl, isBlockedAddress, readBodyCapped, redactUrl, safeFetch } from "../src/safeFetch.js";
import { entryErrorMessage } from "../src/routes/utils.js";

const resolvesTo = (...addresses) => vi.fn(async () => addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));

describe("isBlockedAddress", () => {
  it("blocks private, loopback, link-local and reserved addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
      "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::a9fe:a9fe", "not-an-ip"]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
  });

  it("lets public addresses through", () => {
    for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
      expect(isBlockedAddress(ip), ip).toBe(false);
    }
  });
});

describe("assertPublicUrl", () => {
  it("checks where the name resolves, not just how it reads", async () => {
    await expect(assertPublicUrl("https://looks-public.example/paper.pdf", { lookup: resolvesTo("10.0.0.5") })).rejects.toMatchObject({ code: "ssrf_blocked" });
    await expect(assertPublicUrl("https://mixed.example/x", { lookup: resolvesTo("93.184.216.34", "127.0.0.1") })).rejects.toMatchObject({ code: "ssrf_blocked" });
    await expect(assertPublicUrl("https://ok.example/x", { lookup: resolvesTo("93.184.216.34") })).resolves.toBeInstanceOf(URL);
  });

  it("refuses literal internal addresses, localhost names and other schemes", async () => {
    const lookup = vi.fn();
    for (const url of ["http://127.0.0.1/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://2130706433/", "http://localhost/", "http://a.localhost/"]) {
      await expect(assertPublicUrl(url, { lookup }), url).rejects.toMatchObject({ code: "ssrf_blocked" });
    }
    await expect(assertPublicUrl("file:///etc/passwd", { lookup })).rejects.toMatchObject({ code: "invalid_source_url" });
    await expect(assertPublicUrl("not a url", { lookup })).rejects.toMatchObject({ code: "invalid_source_url" });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("refuses a host that doesn't resolve", async () => {
    await expect(assertPublicUrl("https://nx.example/", { lookup: vi.fn().mockRejectedValue(new Error("ENOTFOUND")) })).rejects.toMatchObject({ code: "invalid_source_url" });
  });
});

describe("safeFetch", () => {
  const redirect = (location) => new Response(null, { status: 302, headers: { location } });

  it("checks every redirect hop", async () => {
    const lookup = vi.fn(async (host) => [{ address: host === "internal.example" ? "10.0.0.1" : "93.184.216.34", family: 4 }]);
    const fetchImpl = vi.fn().mockResolvedValueOnce(redirect("http://internal.example/secret"));
    await expect(safeFetch("https://public.example/paper", {}, { lookup, fetchImpl })).rejects.toMatchObject({ code: "ssrf_blocked" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].redirect).toBe("manual");
  });

  it("follows public redirects, and drops the cookie when the origin changes", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(redirect("/same-origin"))
      .mockResolvedValueOnce(redirect("https://cdn.example/file.pdf"))
      .mockResolvedValueOnce(new Response("%PDF", { status: 200 }));
    const res = await safeFetch("https://publisher.example/paper", { headers: { cookie: "session=1", referer: "r" } }, { lookup: resolvesTo("93.184.216.34"), fetchImpl });

    expect(res.finalUrl).toBe("https://cdn.example/file.pdf");
    expect(fetchImpl.mock.calls.map(([url, init]) => [url, init.headers.cookie ?? null])).toEqual([
      ["https://publisher.example/paper", "session=1"],
      ["https://publisher.example/same-origin", "session=1"],
      ["https://cdn.example/file.pdf", null],
    ]);
  });

  it("gives up after 5 redirects", async () => {
    const fetchImpl = vi.fn(async () => redirect("https://loop.example/again"));
    await expect(safeFetch("https://loop.example/", {}, { lookup: resolvesTo("93.184.216.34"), fetchImpl })).rejects.toMatchObject({ code: "ssrf_blocked" });
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });
});

describe("readBodyCapped", () => {
  it("reads up to the limit, and fails past it whatever Content-Length says", async () => {
    expect((await readBodyCapped(new Response("12345"), 5)).toString()).toBe("12345");
    await expect(readBodyCapped(new Response("123456"), 5)).rejects.toThrow(/exceeds upload limit/);
  });
});

describe("redactUrl", () => {
  it("keeps origin and path, never the query or fragment", () => {
    expect(redactUrl("https://s3.example/b/paper.pdf?X-Amz-Signature=abc&token=t#frag")).toBe("https://s3.example/b/paper.pdf?…");
    expect(redactUrl("https://a.example/p")).toBe("https://a.example/p");
    expect(redactUrl("nope")).toBe("(invalid url)");
  });
});

describe("entryErrorMessage", () => {
  it("says what a known code means, and nothing from the database otherwise", () => {
    expect(entryErrorMessage({ code: "42501", message: "permission denied for table vault_publications" })).toBe("You can't add papers to this vault");
    expect(entryErrorMessage({ code: "23505", message: 'duplicate key value violates unique constraint "x"' })).toBe("Already in this vault");
    expect(entryErrorMessage({ code: "XX000", message: "internal detail" })).toBe("Could not save this entry");
  });
});

describe("authenticateApiKey", () => {
  afterEach(() => vi.resetModules());

  it("says nothing about a key's status until its secret matches", async () => {
    const pepper = "pepper";
    process.env.REFHUB_API_KEY_PEPPER = pepper;
    const raw = "rhk_abcd1234_" + "s".repeat(32);
    const prefix = raw.split("_").slice(0, 2).join("_");
    const row = { id: "k1", owner_user_id: "u1", label: "x", key_hash: crypto.createHash("sha256").update(`${pepper}:${raw}`).digest("hex"), scopes: ["vaults:read"], expires_at: null, revoked_at: "2026-01-01", api_key_vaults: [] };
    vi.doMock("@supabase/supabase-js", () => ({
      createClient: () => ({ from: () => { const b = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: row, error: null }), update: () => b, then: (r) => Promise.resolve({ error: null }).then(r) }; return b; } }),
    }));
    const { authenticateApiKey } = await import("../src/auth.js");
    const wrongSecret = await authenticateApiKey({ headers: { authorization: `Bearer ${prefix}_${"x".repeat(32)}` } });
    const rightSecret = await authenticateApiKey({ headers: { authorization: `Bearer ${raw}` } });
    expect(wrongSecret.error).toBe("invalid_api_key");
    expect(wrongSecret.keyId).toBeUndefined();
    expect(rightSecret.error).toBe("revoked_api_key");
  });
});

describe("Google Drive configuration errors", () => {
  it("don't tell API clients which variables are missing", async () => {
    const saved = process.env.GOOGLE_DRIVE_CLIENT_ID;
    delete process.env.GOOGLE_DRIVE_CLIENT_ID;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { createGoogleDriveAuthorizationUrl } = await import("../src/google-drive.js");
    let error;
    try { createGoogleDriveAuthorizationUrl({ userId: "u1" }); } catch (e) { error = e; }
    expect(error?.code).toBe("google_drive_not_configured");
    expect(error?.details).toBeUndefined();
    expect(log).toHaveBeenCalledWith("Google Drive integration is not configured", expect.objectContaining({ missing_env: expect.arrayContaining(["GOOGLE_DRIVE_CLIENT_ID"]) }));
    if (saved !== undefined) process.env.GOOGLE_DRIVE_CLIENT_ID = saved;
    log.mockRestore();
  });
});
