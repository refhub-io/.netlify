// Every route is described (refhub-io/.netlify#101): a summary, an output schema, a schema for each
// path parameter, and the rules for unknown fields: a write body rejects them (unknown_field), a
// query ignores them. Read-only fields an update may send back are marked readOnly, not unknown.
import { describe, expect, it } from "vitest";
import { API_KEY_ROUTES, SESSION_ROUTES } from "../src/router.js";

const ALL = [...SESSION_ROUTES.map((r) => ["session", r]), ...API_KEY_ROUTES.map((r) => ["api key", r])];
const where = (auth, route) => `${auth} ${route.method} ${route.path}`;
const pathParams = (path) => [...path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]);

describe("route schemas", () => {
  it("give every route a one-line summary", () => {
    for (const [auth, route] of ALL) {
      expect(typeof route.summary === "string" && route.summary.length > 5 && !route.summary.includes("\n"), `${where(auth, route)} has no summary`).toBe(true);
    }
  });

  it("describe what every route returns on success", () => {
    for (const [auth, route] of ALL) {
      const statuses = Object.keys(route.output ?? {});
      expect(statuses.some((s) => /^2\d\d$/.test(s)), `${where(auth, route)} declares no success output`).toBe(true);
    }
  });

  it("describe every path parameter", () => {
    for (const [auth, route] of ALL) {
      const declared = Object.keys(route.input?.params?.properties ?? {});
      for (const name of pathParams(route.path)) expect(declared, `${where(auth, route)} doesn't describe :${name}`).toContain(name);
    }
  });

  it("make write bodies reject unknown fields, and leave queries open", () => {
    for (const [auth, route] of ALL) {
      if (route.input?.body) expect(route.input.body.additionalProperties, `${where(auth, route)} body must set additionalProperties: false`).toBe(false);
      if (route.input?.query) expect(route.input.query.additionalProperties, `${where(auth, route)} query must not reject unknown parameters`).not.toBe(false);
    }
  });

  it("give every route with a JSON body a body schema", () => {
    for (const [auth, route] of ALL) {
      if (["POST", "PUT", "PATCH"].includes(route.method) && route.input?.body === undefined) {
        expect(route.noBody, `${where(auth, route)} has no body schema and doesn't say it takes none (noBody)`).toBeTruthy();
      }
    }
  });
});

describe("schema copies kept in step", () => {
  it("lists the relation types the relations routes accept", async () => {
    const { RELATION_TYPES } = await import("../src/routes/relations.js");
    const { RELATION_TYPE_NAMES } = await import("../src/schemas/relations.js");
    expect(RELATION_TYPE_NAMES).toEqual(RELATION_TYPES);
  });
});

describe("paper fields kept in step", () => {
  it("describes every field a paper can be written with", async () => {
    const { PUBLICATION_FIELDS } = await import("../src/routes/utils.js");
    const { paperFields } = await import("../src/schemas/papers.js");
    expect(Object.keys(paperFields).sort()).toEqual([...PUBLICATION_FIELDS].sort());
  });
});

describe("schemas compile", () => {
  it("compiles every route's input and output schemas, as the router and the tests will", async () => {
    const { bodyAjv, paramAjv } = await import("../src/schemas/ajv.js");
    for (const [auth, route] of ALL) {
      const at = where(auth, route);
      for (const [part, schema] of Object.entries(route.input ?? {})) {
        expect(() => (part === "body" ? bodyAjv : paramAjv).compile(schema), `${at} input.${part}`).not.toThrow();
      }
      for (const [status, schema] of Object.entries(route.output ?? {})) {
        if (!schema.content) expect(() => bodyAjv.compile(schema), `${at} output ${status}`).not.toThrow();
      }
    }
  });
});
