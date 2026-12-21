// The route drift check (refhub-io/refhub.io#447, #445): every bibbi tool names a route the API
// has, with the same method, and a read tool only ever reaches a read-scope route. A tool whose
// route is renamed, removed or widened fails CI here, before it can be deployed.
import { describe, expect, it } from "vitest";

const { TOOLS } = await import("../src/bibbi/tools.js");
const { API_KEY_ROUTES } = await import("../src/router.js");
const { API_SCOPES } = await import("../src/auth.js");

describe("bibbi tools match the API's routes", () => {
  it.each(TOOLS.map((tool) => [tool.name, tool]))("%s maps to an existing route with the right scope", (_name, tool) => {
    const route = API_KEY_ROUTES.find((r) => r.method === tool.route.method && r.path === tool.route.path);
    expect(route, `${tool.route.method} ${tool.route.path} is not in API_KEY_ROUTES`).toBeDefined();
    if (tool.kind === "read") expect(route?.scope).toBe(API_SCOPES.READ);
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
