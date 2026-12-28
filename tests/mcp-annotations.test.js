// The labels MCP clients see on each tool (refhub-io/.netlify#102). Directories (Claude's, OpenAI's)
// check them, and OpenAI goes by the server's values: openWorldHint must be true for every tool that
// reaches outside refhub (Semantic Scholar, Crossref / OpenAlex, a web page or PDF, Google Drive).
import { describe, expect, it } from "vitest";
import { describeTool } from "../src/mcp/server.js";
import { agentTools } from "../src/tools/registry.js";

const OUTSIDE = [
  "create_vault", // imports papers by DOI
  "add_papers", // DOI and web-address imports
  "capture_to_inbox", // looks a DOI up (Crossref / OpenAlex)
  "find_papers", "lookup_paper", "paper_graph", "paper_references", // Semantic Scholar
  "pdf_outline", "read_pdf", // the user's Drive copy, else the paper's PDF link
  "attach_pdf", "pdf_link", // Google Drive
  "enrich_papers", "suggest_relations", // Semantic Scholar
  // Writes other people see count too (OpenAI's tool audit, 2026-12-28): publishing a vault, sharing,
  // the public page's sections, removing or rewriting papers collaborators and visitors read.
  "update_vault", "manage_sharing", "arrange_sections", "remove_papers", "update_paper",
];

describe("tool annotations", () => {
  const described = agentTools().map(describeTool);

  it("open world: exactly the tools that reach outside refhub", () => {
    expect(described.filter((t) => t.annotations.openWorldHint).map((t) => t.name).sort()).toEqual([...OUTSIDE].sort());
  });

  it("every hint is an explicit true or false", () => {
    for (const t of described) {
      for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
        expect(typeof t.annotations[hint], `${t.name}.${hint}`).toBe("boolean");
      }
    }
  });

  // OpenAI: destructiveHint false "only for additive writes" (plugin guidelines 6.3).
  it.each(["update_paper", "tag_papers", "set_paper_state"])("%s is destructive: it overwrites or removes, not only adds", (name) => {
    expect(described.find((t) => t.name === name).annotations.destructiveHint).toBe(true);
  });

  it("read tools are read-only and never destructive", () => {
    for (const t of described.filter((x) => x.annotations.readOnlyHint)) expect(t.annotations.destructiveHint, t.name).toBe(false);
  });
});
