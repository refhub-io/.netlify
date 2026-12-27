// The agent tool set MCP serves (refhub-io/.netlify#102): exactly the spec's 34 tools (their names are a
// public contract), every route covered or deliberately not a tool, inputs a model can use, and a
// confirm on every permanent action.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const { agentTools, NOT_TOOLS } = await import("../src/tools/registry.js");
const { API_KEY_ROUTES } = await import("../src/router.js");
const names = JSON.parse(readFileSync(new URL("./fixtures/agent-tools.json", import.meta.url), "utf8"));
const key = (/** @type {{ method: string; path: string }} */ r) => `${r.method} ${r.path}`;
const nodes = (/** @type {any} */ s) => (s && typeof s === "object" ? [s, ...Object.values(s).flatMap(nodes)] : []);

describe("the agent tool set", () => {
  it("is the spec's 34 tools, in order", () => {
    expect(agentTools().map((t) => t.name)).toEqual(names);
  });

  it("names only routes the API has", () => {
    const routes = new Set(API_KEY_ROUTES.map(key));
    for (const t of agentTools()) for (const r of t.routes) expect(routes.has(key(r)), `${t.name}: ${key(r)}`).toBe(true);
  });

  it("covers every API-key route, or says why a route isn't a tool", () => {
    const used = new Set(agentTools().flatMap((t) => t.routes.map(key)));
    for (const r of API_KEY_ROUTES) expect(used.has(key(r)) || key(r) in NOT_TOOLS, `${key(r)} has no tool and no reason`).toBe(true);
    for (const [route, reason] of Object.entries(NOT_TOOLS)) {
      expect(typeof reason === "string" && reason.length > 10, route).toBe(true);
      expect(used.has(route), `${route} is both a tool's and not a tool`).toBe(false);
    }
    for (const never of ["DELETE /vaults/:vaultId", "POST /vaults/:vaultId/archive", "GET /extension/google-drive-status"]) expect(NOT_TOOLS).toHaveProperty([never]);
  });

  it("gives inputs a model can use: no read-only fields, error codes, type lists or top-level conditions", () => {
    for (const t of agentTools()) {
      expect(t.input.type, t.name).toBe("object");
      for (const k of ["anyOf", "oneOf", "allOf", "if", "then", "else"]) expect(t.input, `${t.name}.${k}`).not.toHaveProperty(k);
      expect(nodes(t.input).some((n) => "x-error-code" in n || n.readOnly || Array.isArray(n.type)), t.name).toBe(false);
      expect(t.description.length, t.name).toBeGreaterThan(30);
    }
  });

  it("asks for confirm on every permanent action", () => {
    for (const name of ["remove_papers", "triage_inbox", "manage_tags", "arrange_sections", "relate_papers", "manage_sharing"]) {
      expect(agentTools().find((t) => t.name === name)?.input.properties, name).toHaveProperty("confirm");
    }
    expect(agentTools().find((t) => t.name === "remove_papers")?.kind).toBe("destructive");
  });
});
