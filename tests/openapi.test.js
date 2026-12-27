// The OpenAPI description (refhub-io/.netlify#101), built from the router's tables and served at
// GET /api/v1/openapi.json. api-openapi.json is the committed copy, so a changed route shows up in review.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildOpenApi, openApiSnapshot } from "../src/openapi.js";
import { API_KEY_ROUTES, SESSION_ROUTES } from "../src/router.js";
import { handler } from "../src/handler.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const doc = buildOpenApi();
const toOpenApiPath = (path) => path.replace(/:([A-Za-z]+)/g, "{$1}");

describe("the OpenAPI description", () => {
  it("is OpenAPI 3.1 for this API version", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.info.version).toBe(pkg.version);
    expect(doc.servers[0].url).toMatch(/\/api\/v1$/);
  });

  it("describes every router route once, with its scope and how it's signed in", () => {
    for (const route of [...SESSION_ROUTES, ...API_KEY_ROUTES]) {
      const op = doc.paths[toOpenApiPath(route.path)]?.[route.method.toLowerCase()];
      expect(op, `${route.method} ${route.path}`).toBeDefined();
      expect(op["x-refhub-scope"]).toBe(route.scope);
      expect(op.security.length).toBeGreaterThan(0);
    }
    expect(doc.paths["/semantic-scholar/search"].post.security).toEqual([{ apiKey: [] }, { session: [] }]);
    expect(doc.paths["/keys"].get.security).toEqual([{ session: [] }]);
  });

  it("names each path parameter", () => {
    const op = doc.paths["/vaults/{vaultId}/items/{itemId}"].patch;
    expect(op.parameters.filter((p) => p.in === "path").map((p) => p.name).sort()).toEqual(["itemId", "vaultId"]);
    for (const p of op.parameters.filter((x) => x.in === "path")) expect(p.required).toBe(true);
  });

  it("lists the public routes, itself among them, with no sign-in", () => {
    expect(doc.paths["/openapi.json"].get.security).toEqual([]);
    expect(doc.paths["/routes"].get.security).toEqual([]);
  });

  it("uses a route's declared schemas", () => {
    const route = API_KEY_ROUTES.find((r) => r.input?.body);
    expect(route, "at least one route declares a body schema").toBeDefined();
    const op = doc.paths[toOpenApiPath(route.path)][route.method.toLowerCase()];
    expect(op.requestBody.content["application/json"].schema).toEqual(route.input.body);
    const described = API_KEY_ROUTES.find((r) => r.output);
    const outOp = doc.paths[toOpenApiPath(described.path)][described.method.toLowerCase()];
    const [status, schema] = Object.entries(described.output)[0];
    expect(outOp.responses[status].content["application/json"].schema).toEqual(schema);
  });

  it("gives an operation its route's summary", () => {
    expect(doc.paths["/vaults/{vaultId}/tags"].post.summary).toBe("Create a tag in a vault");
  });

  it("says, for every API-key operation, which MCP tools use it, or why it isn't a tool", () => {
    const doc = buildOpenApi();
    for (const route of API_KEY_ROUTES) {
      const op = doc.paths[toOpenApiPath(route.path)][route.method.toLowerCase()];
      const tools = op["x-refhub-tools"];
      const notATool = op["x-refhub-not-a-tool"];
      expect((Array.isArray(tools) && tools.length > 0) || typeof notATool === "string", `${route.method} ${route.path}`).toBe(true);
    }
    const tags = doc.paths["/vaults/{vaultId}/tags/apply"].post["x-refhub-tools"];
    expect(tags).toEqual(expect.arrayContaining(["tag_papers"]));
    expect(doc.paths["/vaults/{vaultId}"].delete["x-refhub-not-a-tool"]).toMatch(/web app and the CLI/);
  });

  it("matches its committed copy (run npm run routes:snapshot)", () => {
    const committed = JSON.parse(readFileSync(new URL("../api-openapi.json", import.meta.url), "utf8"));
    expect(committed).toEqual(openApiSnapshot());
  });
});

describe("GET /api/v1/openapi.json", () => {
  it("serves it without signing in", async () => {
    const response = await handler({ httpMethod: "GET", path: "/api/v1/openapi.json", headers: {}, queryStringParameters: {} }, {});
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).openapi).toBe("3.1.0");
  });
});
