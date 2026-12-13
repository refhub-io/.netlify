// functions/api-v1.js in Netlify's current format (refhub-io/.netlify#68): a web Request becomes the
// Lambda-style event src/handler.js reads, and its result becomes a Response.
import { beforeEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ event: null, result: { statusCode: 200, headers: { "content-type": "application/json" }, body: "{}" } }));
vi.mock("../src/handler.js", () => ({
  handler: vi.fn(async (event) => { seen.event = event; return seen.result; }),
}));

const { default: apiV1, config } = await import("../functions/api-v1.js");
const { toEvent, toResponse } = await import("../src/netlify-adapter.js");

beforeEach(() => {
  seen.event = null;
  seen.result = { statusCode: 200, headers: { "content-type": "application/json" }, body: "{}" };
});

describe("toEvent", () => {
  it("passes method, path, query and lowercase headers, and a JSON body as text", async () => {
    const req = new Request("https://refhub-api.netlify.app/api/v1/vaults/v1/items?page=2&q=deep%20learning", {
      method: "POST",
      headers: { Authorization: "Bearer rhk_x", "Content-Type": "application/json" },
      body: JSON.stringify({ items: [{ title: "Ü" }] }),
    });
    const event = await toEvent(req, { ip: "203.0.113.7" });
    expect(event).toMatchObject({
      httpMethod: "POST",
      path: "/api/v1/vaults/v1/items",
      queryStringParameters: { page: "2", q: "deep learning" },
      body: JSON.stringify({ items: [{ title: "Ü" }] }),
      isBase64Encoded: false,
    });
    expect(event.headers).toMatchObject({ authorization: "Bearer rhk_x", "content-type": "application/json", "x-nf-client-connection-ip": "203.0.113.7" });
  });

  it("base64-encodes a binary body, as Lambda compatibility mode did", async () => {
    const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);
    const event = await toEvent(new Request("https://x/api/v1/vaults/v/items/i/pdf", { method: "POST", headers: { "content-type": "application/pdf" }, body: bytes }));
    expect(event.isBase64Encoded).toBe(true);
    expect(Buffer.from(event.body, "base64")).toEqual(bytes);
  });

  it("has a null body for a request without one, and keeps a Netlify-set client IP", async () => {
    const event = await toEvent(new Request("https://x/api/v1/vaults", { headers: { "x-nf-client-connection-ip": "198.51.100.1" } }), { ip: "203.0.113.7" });
    expect(event.body).toBeNull();
    expect(event.isBase64Encoded).toBe(false);
    expect(event.headers["x-nf-client-connection-ip"]).toBe("198.51.100.1");
  });
});

describe("toResponse", () => {
  it("keeps status, headers and body", async () => {
    const res = toResponse({ statusCode: 201, headers: { "content-type": "application/json", "x-request-id": "r1" }, body: '{"ok":true}' });
    expect(res.status).toBe(201);
    expect(res.headers.get("x-request-id")).toBe("r1");
    expect(await res.json()).toEqual({ ok: true });
  });

  it("decodes a base64 body, and sends none for 204 or a missing body", async () => {
    const res = toResponse({ statusCode: 200, body: Buffer.from("bytes").toString("base64"), isBase64Encoded: true });
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("bytes");
    expect(await toResponse({ statusCode: 204, headers: { allow: "GET" } }).text()).toBe("");
    expect(toResponse({ statusCode: 204, body: "" }).body).toBeNull();
  });

  it("keeps a redirect's location", () => {
    const res = toResponse({ statusCode: 302, headers: { location: "/pdf-content/t" }, body: "{}" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/pdf-content/t");
  });
});

describe("the function", () => {
  it("runs the handler on the converted request and returns its result", async () => {
    seen.result = { statusCode: 404, headers: { "content-type": "application/json" }, body: '{"error":{"code":"route_not_found"}}' };
    const res = await apiV1(new Request("https://x/api/v1/nope", { headers: { authorization: "Bearer t" } }), { ip: "203.0.113.7" });
    expect(seen.event).toMatchObject({ httpMethod: "GET", path: "/api/v1/nope" });
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("route_not_found");
  });

  it("is served at /api/v1 and everything under it, and exports only what Netlify reads", async () => {
    expect(config.path).toEqual(["/api/v1", "/api/v1/*"]);
    // A `handler` export is what marks a function as Lambda compatibility mode.
    expect(Object.keys(await import("../functions/api-v1.js")).sort()).toEqual(["config", "default"]);
  });
});
