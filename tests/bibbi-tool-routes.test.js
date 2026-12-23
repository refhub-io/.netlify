// The route drift check (refhub-io/refhub.io#447, #445): every bibbi tool names a route the API
// has, with the same method; a read tool only ever reaches a read-scope route, and a propose tool's
// approval writes only through write-scope routes that run as the user. A tool whose
// route is renamed, removed or widened fails CI here, before it can be deployed.
import { describe, expect, it } from "vitest";

const { TOOLS } = await import("../src/bibbi/tools.js");
const { API_KEY_ROUTES } = await import("../src/router.js");
const { API_SCOPES } = await import("../src/auth.js");

describe("bibbi tools match the API's routes", () => {
  it.each(TOOLS.filter((t) => t.kind === "read").map((tool) => [tool.name, tool]))("%s maps to an existing read route", (_name, tool) => {
    const route = API_KEY_ROUTES.find((r) => r.method === tool.route.method && r.path === tool.route.path);
    expect(route, `${tool.route.method} ${tool.route.path} is not in API_KEY_ROUTES`).toBeDefined();
    expect(route?.scope).toBe(API_SCOPES.READ);
  });

  it.each(TOOLS.filter((t) => t.kind === "propose").map((tool) => [tool.name, tool]))("%s maps to existing routes, and writes only through write-scope ones", (_name, tool) => {
    expect(tool.routes.length).toBeGreaterThan(0);
    for (const { method, path } of tool.routes) {
      const route = API_KEY_ROUTES.find((r) => r.method === method && r.path === path);
      expect(route, `${method} ${path} is not in API_KEY_ROUTES`).toBeDefined();
      expect(route?.rls, `${method} ${path} must run as the user`).toBe(true);
      // Sections and visibility are the owner's: their section/visibility routes are admin scope (papers move at write scope). Everything else writes at write scope.
      const ownerOnly = tool.proposalKind === "sections" || tool.proposalKind === "visibility";
      if (method !== "GET") expect(ownerOnly ? [API_SCOPES.WRITE, API_SCOPES.ADMIN] : [API_SCOPES.WRITE]).toContain(route?.scope);
    }
  });

  it("has unique, well-formed names and object schemas", () => {
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const tool of TOOLS) {
      expect(tool.name).toMatch(/^[a-z_]{1,40}$/);
      expect(tool.parameters.type).toBe("object");
      expect(typeof tool.parameters.properties).toBe("object");
      for (const required of tool.parameters.required ?? []) expect(tool.parameters.properties).toHaveProperty(required);
    }
  });
});
