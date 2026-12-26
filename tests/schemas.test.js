// Route schemas (refhub-io/.netlify#101): each route can declare the input it accepts and the output it
// returns as JSON Schema. A route marked `enforce: true` has its input checked before its handler runs.
import { describe, expect, it, vi } from "vitest";
import { validateRequest } from "../src/schemas/validate.js";
import { runRoute } from "../src/router.js";

const context = { requestId: "req-1" };
const VAULT = "11111111-1111-4111-8111-111111111111";

/** A route like POST /vaults/:vaultId/tags, with its input schema. */
const createTag = {
  method: "POST",
  path: "/vaults/:vaultId/tags",
  scope: null,
  scopeExempt: "a test route, not served",
  input: {
    params: { type: "object", properties: { vaultId: { type: "string", format: "uuid", "x-error-code": "invalid_vault_id" } }, required: ["vaultId"] },
    body: {
      type: "object",
      properties: {
        name: { type: "string", minLength: 1, "x-error-code": "invalid_body" },
        color: { type: ["string", "null"] },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
};

/** A read route with a query schema. */
const listItems = {
  method: "GET",
  path: "/vaults/:vaultId/items",
  scope: null,
  scopeExempt: "a test route, not served",
  input: { query: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 200, "x-error-code": "invalid_limit" } } } },
};

const event = (body, query) => ({ httpMethod: "POST", body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body), queryStringParameters: query ?? {} });

describe("validateRequest", () => {
  it("accepts a request that matches", () => {
    expect(validateRequest(createTag, { params: { vaultId: VAULT }, event: event({ name: "rlhf" }) })).toBeNull();
  });

  it("answers a missing field with the field's own code and says which field", () => {
    const problem = validateRequest(createTag, { params: { vaultId: VAULT }, event: event({ color: "#fff" }) });
    expect(problem).toMatchObject({ status: 400, code: "invalid_body" });
    expect(problem.details.fields).toContainEqual(expect.objectContaining({ field: "body.name" }));
  });

  it("rejects an unknown field on a write, naming it", () => {
    const problem = validateRequest(createTag, { params: { vaultId: VAULT }, event: event({ name: "x", titel: "typo" }) });
    expect(problem).toMatchObject({ status: 400, code: "unknown_field" });
    expect(problem.details.fields).toContainEqual(expect.objectContaining({ field: "body.titel" }));
  });

  it("checks path parameters", () => {
    expect(validateRequest(createTag, { params: { vaultId: "not-a-uuid" }, event: event({ name: "x" }) })).toMatchObject({ code: "invalid_vault_id" });
  });

  it("reads query strings as their declared types, and ignores unknown query parameters", () => {
    expect(validateRequest(listItems, { params: {}, event: event(undefined, { limit: "20", extra: "1" }) })).toBeNull();
    expect(validateRequest(listItems, { params: {}, event: event(undefined, { limit: "0" }) })).toMatchObject({ code: "invalid_limit" });
    expect(validateRequest(listItems, { params: {}, event: event(undefined, { limit: "ten" }) })).toMatchObject({ code: "invalid_limit" });
  });

  it("falls back to invalid_request when a field has no code of its own", () => {
    const problem = validateRequest(createTag, { params: { vaultId: VAULT }, event: event({ name: "x", color: 3 }) });
    expect(problem).toMatchObject({ status: 400, code: "invalid_request" });
    expect(problem.details.fields).toContainEqual(expect.objectContaining({ field: "body.color" }));
  });

  it("keeps invalid_json for a body that isn't JSON", () => {
    expect(validateRequest(createTag, { params: { vaultId: VAULT }, event: event("{oops") })).toMatchObject({ status: 400, code: "invalid_json" });
  });

  it("treats a missing body as an empty object", () => {
    expect(validateRequest(createTag, { params: { vaultId: VAULT }, event: event(undefined) })).toMatchObject({ code: "invalid_body" });
  });

  it("does nothing for a route without input schemas", () => {
    expect(validateRequest({ method: "GET", path: "/x" }, { params: {}, event: event(undefined) })).toBeNull();
  });
});

describe("runRoute", () => {
  const principal = { authType: "session", userId: "u", scopes: new Set() };

  it("checks an enforced route's input before its handler runs", async () => {
    const run = vi.fn();
    const response = await runRoute({ route: { ...createTag, enforce: true, run }, params: { vaultId: VAULT } }, { supabase: {}, principal, context, event: event({ titel: "x" }) });
    expect(response.statusCode).toBe(400);
    const { error } = JSON.parse(response.body);
    expect(error.code).toBe("unknown_field");
    // an object, as on the API's other errors: the CLI keeps details only when it's one
    expect(error.details.fields).toContainEqual(expect.objectContaining({ field: "body.titel" }));
    expect(run).not.toHaveBeenCalled();
  });

  it("leaves a route that isn't enforced to its handler, as now", async () => {
    const run = vi.fn(async () => ({ statusCode: 201, body: "{}" }));
    const response = await runRoute({ route: { ...createTag, run }, params: { vaultId: VAULT } }, { supabase: {}, principal, context, event: event({ titel: "x" }) });
    expect(response.statusCode).toBe(201);
    expect(run).toHaveBeenCalled();
  });
});

describe("which problem leads", () => {
  it("names an unknown field first, since it's often why a required one is missing", () => {
    const problem = validateRequest(createTag, { params: { vaultId: VAULT }, event: event({ nmae: "x" }) });
    expect(problem.code).toBe("unknown_field");
    expect(problem.details.fields.map((d) => d.field).sort()).toEqual(["body.name", "body.nmae"]);
  });
});

describe("one of several fields", () => {
  const route = {
    method: "POST", path: "/x",
    input: { body: { type: "object", properties: { paper_id: { type: "string" }, paper_ids: { type: "array" } }, additionalProperties: false, "x-error-code": "invalid_paper_id", anyOf: [{ required: ["paper_id"] }, { required: ["paper_ids"] }] } },
  };
  it("answers with the schema's own code when none of them is given, not invalid_request", () => {
    expect(validateRequest(route, { params: {}, event: event({}) })).toMatchObject({ code: "invalid_paper_id" });
  });
});

describe("a problem inside a list or object without its own code", () => {
  it("answers with the nearest enclosing code (a bad id in tag_ids is invalid_body, not invalid_request)", () => {
    const route = { input: { body: { type: "object", properties: { tag_ids: { type: "array", items: { type: "string", format: "uuid" }, "x-error-code": "invalid_tag_ids" }, nested: { type: "object", "x-error-code": "invalid_nested", properties: { deep: { type: "array", items: { type: "integer" } } } } }, additionalProperties: false } } };
    const tagProblem = validateRequest(route, { params: {}, event: { body: JSON.stringify({ tag_ids: ["nope"] }), queryStringParameters: {} } });
    expect(tagProblem).toMatchObject({ code: "invalid_tag_ids", details: { fields: [{ field: "body.tag_ids.0" }] } });
    const deepProblem = validateRequest(route, { params: {}, event: { body: JSON.stringify({ nested: { deep: ["x"] } }), queryStringParameters: {} } });
    expect(deepProblem?.code).toBe("invalid_nested");
  });
});
