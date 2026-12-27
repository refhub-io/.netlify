// The tool registry (refhub-io/.netlify#102): each tool defined once, bibbi's tools a view of it, and
// tool inputs built from the route schemas, cleaned of what models and MCP clients can't use.
import { describe, expect, it } from "vitest";

const { sanitize, pick } = await import("../src/tools/fields.js");
const { REGISTRY, agentTools, bibbiTools } = await import("../src/tools/registry.js");
const { TOOLS } = await import("../src/bibbi/tools.js");
const { updateVault } = await import("../src/schemas/vaults.js");
const { paperFields } = await import("../src/schemas/papers.js");

/** Every schema node, depth first. */
const nodes = (/** @type {any} */ s) => (s && typeof s === "object" ? [s, ...Object.values(s).flatMap(nodes)] : []);

describe("sanitize", () => {
  it("keeps one type, and drops the API's error codes", () => {
    expect(sanitize({ type: ["string", "null"], "x-error-code": "x" })).toEqual({ type: "string" });
  });

  it("turns a nullable id (anyOf uuid or null) into the id", () => {
    expect(sanitize({ anyOf: [{ type: "string", format: "uuid" }, { type: "null" }], description: "d" })).toEqual({ type: "string", format: "uuid", description: "d" });
  });

  it("cleans a route's body: no read-only fields, no error codes, no top-level conditions", () => {
    const clean = sanitize(updateVault.input.body);
    expect(Object.keys(clean.properties)).not.toContain("id");
    expect(Object.keys(clean.properties)).not.toContain("created_at");
    for (const key of ["anyOf", "oneOf", "allOf", "if", "then", "else"]) expect(clean).not.toHaveProperty(key);
    expect(nodes(clean).some((n) => "x-error-code" in n || Array.isArray(n.type) || n.readOnly)).toBe(false);
    expect(clean.properties.name).toMatchObject({ type: "string" });
  });

  it("pick takes named fields from a schema's properties, never retyping them", () => {
    expect(pick(paperFields, ["title", "year"])).toEqual({ title: paperFields.title, year: paperFields.year });
    expect(() => pick(paperFields, ["no_such_field"])).toThrow(/no_such_field/);
  });
});

describe("the registry", () => {
  it("defines bibbi's read tools: bibbi's list is built from it, in the same order", () => {
    expect(bibbiTools()).toEqual(TOOLS.filter((t) => t.kind === "read"));
  });

  it("each entry has a unique name, a kind, routes and an object input", () => {
    const names = agentTools().map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of REGISTRY) {
      expect(["read", "write", "destructive"]).toContain(tool.kind);
      expect(tool.routes.length).toBeGreaterThan(0);
      expect(tool.input.type).toBe("object");
    }
  });
});
