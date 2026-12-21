// The transport for the user's custom endpoint: connects only to addresses it checked (no gap for
// DNS rebinding) and caps what the endpoint may send.
import { describe, expect, it } from "vitest";

const { checkedLookup, capBody, ENDPOINT_MAX_BYTES } = await import("../src/bibbi/endpointFetch.js");

const lookupWith = (addresses) => (_host, _opts, cb) => cb(null, addresses);
const run = (lookup, options) => new Promise((resolve) => checkedLookup(lookup)("llm.example.org", options, (err, address, family) => resolve({ err, address, family })));

describe("checkedLookup", () => {
  it("hands the connection the addresses it checked", async () => {
    const one = await run(lookupWith([{ address: "93.184.215.14", family: 4 }]), {});
    expect(one).toEqual({ err: null, address: "93.184.215.14", family: 4 });
    const all = await run(lookupWith([{ address: "93.184.215.14", family: 4 }, { address: "2606:2800:21f:cb07:6820:80da:af6b:8b2c", family: 6 }]), { all: true });
    expect(all.err).toBeNull();
    expect(all.address).toHaveLength(2);
  });

  it.each([
    [[{ address: "10.0.0.5", family: 4 }]],
    [[{ address: "93.184.215.14", family: 4 }, { address: "127.0.0.1", family: 4 }]],
    [[{ address: "169.254.169.254", family: 4 }]],
    [[{ address: "::1", family: 6 }]],
    [[]],
  ])("refuses to connect when the host resolves to %j", async (addresses) => {
    const { err } = await run(lookupWith(addresses), { all: true });
    expect(err?.code).toBe("endpoint_not_allowed");
  });
});

describe("capBody", () => {
  const streamOf = (chunks) => new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); } });

  it("passes a body under the cap through unchanged", async () => {
    const text = await new Response(capBody(streamOf(["ab", "cd"]), 10)).text();
    expect(text).toBe("abcd");
  });

  it("errors once the endpoint sends more than the cap", async () => {
    await expect(new Response(capBody(streamOf(["abcdef", "ghijkl"]), 8)).text()).rejects.toMatchObject({ code: "endpoint_too_large" });
  });

  it("caps a whole chat at 8 MB", () => {
    expect(ENDPOINT_MAX_BYTES).toBe(8 * 1024 * 1024);
  });
});

describe("responseFrom (what the endpoint answered)", async () => {
  const { Readable } = await import("node:stream");
  const { responseFrom } = await import("../src/bibbi/endpointFetch.js");
  const fakeRes = (statusCode, headers = {}, body = ["x"]) => Object.assign(Readable.from(body.map((b) => Buffer.from(b))), { statusCode, headers });

  it("refuses a status outside 200-599 instead of throwing where nothing catches it", () => {
    for (const status of [99, 101, 600, 999, undefined]) {
      const res = fakeRes(status);
      expect(() => responseFrom(res), String(status)).toThrow(expect.objectContaining({ code: "endpoint_bad_response" }));
      expect(res.destroyed).toBe(true);
    }
  });

  it("drops the connection for a redirect or a no-body status instead of reading it", () => {
    for (const status of [204, 205, 301, 302, 304]) {
      const res = fakeRes(status, { location: "https://elsewhere.example" });
      const response = responseFrom(res);
      expect(response.status).toBe(status);
      expect(response.body).toBeNull();
      expect(res.destroyed).toBe(true);
    }
  });

  it("refuses headers the platform can't carry", () => {
    const res = fakeRes(200, { "x-bad": "line\nbreak" });
    expect(() => responseFrom(res)).toThrow(expect.objectContaining({ code: "endpoint_bad_response" }));
    expect(res.destroyed).toBe(true);
  });

  it("passes an ordinary answer through, capped", async () => {
    const response = responseFrom(fakeRes(200, { "content-type": "application/json" }, ["{\"ok\":true}"]));
    expect(await response.json()).toEqual({ ok: true });
  });
});
