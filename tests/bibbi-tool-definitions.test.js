// What bibbi's model sees, pinned before its tools move into the shared registry (refhub-io/.netlify#102):
// the definitions sent to the model and each tool's wiring (kind, routes, proposal kind) must not change.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const { TOOLS, toolDefinitions } = await import("../src/bibbi/tools.js");
const fixture = JSON.parse(readFileSync(new URL("./fixtures/bibbi-tool-definitions.json", import.meta.url), "utf8"));

describe("bibbi's tools, as the model sees them", () => {
  it("the definitions sent to the model are unchanged", () => {
    expect(toolDefinitions()).toEqual(fixture.definitions);
  });

  it("each tool's kind, routes and proposal kind are unchanged", () => {
    expect(TOOLS.map((t) => [t.name, t.kind, t.route ?? t.routes, t.proposalKind ?? null])).toEqual(fixture.wiring);
  });
});
