// The tool registry (refhub-io/.netlify#102): every tool refhub offers to models, defined once. bibbi's tools
// are the entries with a bibbi block, in bibbi's own words (byte-identical to before, pinned by
// tests/bibbi-tool-definitions.test.js); MCP serves the agent set.
import { READ_ENTRIES } from "./read.js";
import { COMPOSITE_ENTRIES } from "./composite.js";

/**
 * @typedef {{
 *   name: string; description: string; kind: "read" | "write" | "destructive";
 *   routes: { method: string; path: string }[];
 *   input: { type: "object"; properties: Record<string, any>; required?: string[]; additionalProperties?: boolean };
 *   toRequest?: (args: Record<string, any>) => { params: Record<string, string>; query?: Record<string, string>; body?: unknown };
 *   shape?: (data: any, meta: any) => unknown;
 *   plan?: string;
 *   bibbi?: { name: string; description: string; parameters: any; mode: "read" | "propose"; summary?: (args: Record<string, any>, ctx: { vaultName: string | null }) => string };
 * }} Tool
 */

/** @type {Tool[]} */
export const REGISTRY = [...READ_ENTRIES, ...COMPOSITE_ENTRIES];

/** The tools agents get (over MCP). */
export const agentTools = () => REGISTRY;

/**
 * bibbi's read tools, in the shape bibbi's runner takes (src/bibbi/tools.js ReadTool).
 * @returns {import("../bibbi/tools.js").ReadTool[]}
 */
export const bibbiReadTools = () => REGISTRY
  .filter((t) => t.bibbi?.mode === "read")
  .map((t) => ({
    name: /** @type {NonNullable<Tool["bibbi"]>} */ (t.bibbi).name,
    description: /** @type {NonNullable<Tool["bibbi"]>} */ (t.bibbi).description,
    parameters: /** @type {NonNullable<Tool["bibbi"]>} */ (t.bibbi).parameters,
    kind: "read",
    route: t.routes[0],
    toRequest: /** @type {NonNullable<Tool["toRequest"]>} */ (t.toRequest),
    shape: /** @type {NonNullable<Tool["shape"]>} */ (t.shape),
    summary: /** @type {any} */ (t.bibbi).summary,
  }));

/**
 * bibbi's propose tools, in the shape bibbi's runner takes (src/bibbi/tools.js ProposeTool).
 * @returns {import("../bibbi/tools.js").ProposeTool[]}
 */
export const bibbiProposeTools = () => REGISTRY
  .filter((t) => t.bibbi?.mode === "propose")
  .map((t) => ({
    name: /** @type {NonNullable<Tool["bibbi"]>} */ (t.bibbi).name,
    description: /** @type {NonNullable<Tool["bibbi"]>} */ (t.bibbi).description,
    parameters: /** @type {NonNullable<Tool["bibbi"]>} */ (t.bibbi).parameters,
    kind: "propose",
    proposalKind: /** @type {import("../bibbi/proposals.js").ProposalKind} */ (t.plan),
    routes: t.routes,
  }));

/**
 * All of bibbi's tools: its read tools, then its propose tools, as before.
 * @returns {import("../bibbi/tools.js").BibbiTool[]}
 */
export const bibbiTools = () => [...bibbiReadTools(), ...bibbiProposeTools()];
