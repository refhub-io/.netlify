// The tool registry (refhub-io/.netlify#102): every tool refhub offers to models, defined once. bibbi's tools
// are the entries with a bibbi block, in bibbi's own words (byte-identical to before, pinned by
// tests/bibbi-tool-definitions.test.js); MCP serves the agent set.
import { READ_ENTRIES } from "./read.js";
import { COMPOSITE_ENTRIES } from "./composite.js";
import { agentParts, NOT_TOOLS } from "./agent.js";
import { workflowParts } from "./workflows.js";

export { NOT_TOOLS };

/**
 * @typedef {{
 *   name: string; description: string; kind: "read" | "write" | "destructive";
 *   routes: { method: string; path: string }[];
 *   input: { type: "object"; properties: Record<string, any>; required?: string[]; additionalProperties?: boolean };
 *   toRequest?: (args: Record<string, any>) => { params: Record<string, string>; query?: Record<string, string>; body?: unknown };
 *   shape?: (data: any, meta: any) => unknown;
 *   plan?: string;
 *   run?: (args: Record<string, any>, call: import("./agent.js").Call) => Promise<unknown>;
 *   confirmFor?: (args: Record<string, any>) => string | null;
 *   bibbi?: { name: string; description: string; parameters: any; mode: "read" | "propose"; routes: { method: string; path: string }[]; summary?: (args: Record<string, any>, ctx: { vaultName: string | null }) => string };
 * }} Tool
 */

/** The agent set, in the spec's order (refhub.io docs/superpowers/specs/2026-12-26-mcp-server-design.md). */
const AGENT_ORDER = [
  "list_vaults", "get_vault", "create_vault", "update_vault", "manage_sharing", "search_papers", "get_paper", "add_papers",
  "update_paper", "set_paper_state", "remove_papers", "vault_changes", "export_vault", "list_tags", "tag_papers", "manage_tags",
  "list_sections", "arrange_sections", "list_relations", "relate_papers", "list_inbox", "capture_to_inbox", "triage_inbox",
  "find_papers", "lookup_paper", "paper_graph", "paper_references", "pdf_outline", "read_pdf", "attach_pdf", "pdf_link",
  "vault_activity", "enrich_papers", "suggest_relations",
];

/** @param {{ method: string; path: string }[]} routes */
const readsOnly = (routes) => routes.every((r) => r.method === "GET" || r.path.startsWith("/semantic-scholar/"));

const BIBBI_ENTRIES = [...READ_ENTRIES, ...COMPOSITE_ENTRIES];
const PARTS = { ...agentParts(), ...workflowParts() };

/** @type {Tool[]} */
export const REGISTRY = AGENT_ORDER.map((name) => {
  const base = BIBBI_ENTRIES.find((t) => t.name === name);
  const part = PARTS[name];
  if (!part) throw new Error(`no agent definition for ${name}`);
  const routes = part.routes ?? base?.routes ?? [];
  return {
    ...(base ?? {}),
    name,
    description: part.description,
    kind: part.kind ?? (base?.kind === "write" ? "write" : readsOnly(routes) ? "read" : "write"),
    routes,
    input: part.input,
    run: part.run,
    ...(part.confirmFor ? { confirmFor: part.confirmFor } : {}),
  };
});

/** The tools agents get (over MCP). */
export const agentTools = () => REGISTRY;

/**
 * bibbi's read tools, in the shape bibbi's runner takes (src/bibbi/tools.js ReadTool).
 * @returns {import("../bibbi/tools.js").ReadTool[]}
 */
export const bibbiReadTools = () => READ_ENTRIES
  .filter((t) => t.bibbi?.mode === "read")
  .map((t) => ({
    name: /** @type {NonNullable<Tool["bibbi"]>} */ (t.bibbi).name,
    description: /** @type {NonNullable<Tool["bibbi"]>} */ (t.bibbi).description,
    parameters: /** @type {NonNullable<Tool["bibbi"]>} */ (t.bibbi).parameters,
    kind: "read",
    route: /** @type {NonNullable<Tool["bibbi"]>} */ (t.bibbi).routes[0],
    toRequest: /** @type {NonNullable<Tool["toRequest"]>} */ (t.toRequest),
    shape: /** @type {NonNullable<Tool["shape"]>} */ (t.shape),
    summary: /** @type {any} */ (t.bibbi).summary,
  }));

/**
 * bibbi's propose tools, in the shape bibbi's runner takes (src/bibbi/tools.js ProposeTool).
 * @returns {import("../bibbi/tools.js").ProposeTool[]}
 */
export const bibbiProposeTools = () => COMPOSITE_ENTRIES
  .filter((t) => t.bibbi?.mode === "propose")
  .map((t) => ({
    name: /** @type {NonNullable<Tool["bibbi"]>} */ (t.bibbi).name,
    description: /** @type {NonNullable<Tool["bibbi"]>} */ (t.bibbi).description,
    parameters: /** @type {NonNullable<Tool["bibbi"]>} */ (t.bibbi).parameters,
    kind: "propose",
    proposalKind: /** @type {import("../bibbi/proposals.js").ProposalKind} */ (t.plan),
    routes: /** @type {NonNullable<Tool["bibbi"]>} */ (t.bibbi).routes,
  }));

/**
 * All of bibbi's tools: its read tools, then its propose tools, as before.
 * @returns {import("../bibbi/tools.js").BibbiTool[]}
 */
export const bibbiTools = () => [...bibbiReadTools(), ...bibbiProposeTools()];
