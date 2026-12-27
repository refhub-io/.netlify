// bibbi's tools (refhub-io/refhub.io#447). A read tool is one of the API's own read routes, run as
// the user (runTool.js), with what the model needs kept from the answer. A propose tool never writes:
// it stores a proposal the user approves in the chat (proposals.js), which then runs its routes. The route each names is
// checked against the route table in CI (tests/bibbi-tool-routes.test.js). Descriptions carry the
// refhub-skill guardrails that apply (ids are never guessed from names).
//
// bibbi reads the user's own vaults and shared ones whose owner allowed it; it proposes changes only
// to those the user can edit.

/** @typedef {{ type: "object"; properties: Record<string, { type: string; description: string; enum?: string[]; items?: { type: string; properties?: Record<string, unknown>; required?: string[]; additionalProperties?: boolean } }>; required?: string[]; additionalProperties?: boolean }} Schema */
/**
 * @typedef {{
 *   name: string; description: string; parameters: Schema; kind: "read";
 *   route: { method: string; path: string };
 *   toRequest: (args: Record<string, any>) => { params: Record<string, string>; query?: Record<string, string>; body?: unknown };
 *   shape: (data: any, meta: any) => unknown;
 *   summary: (args: Record<string, any>, ctx: { vaultName: string | null }) => string;
 * }} ReadTool
 */
/**
 * @typedef {{
 *   name: string; description: string; parameters: Schema; kind: "propose";
 *   proposalKind: import('./proposals.js').ProposalKind;
 *   routes: { method: string; path: string }[];
 * }} ProposeTool
 * @typedef {ReadTool | ProposeTool} BibbiTool
 */

import { bibbiTools } from "../tools/registry.js";

/** @type {BibbiTool[]} */
export const TOOLS = bibbiTools();

/** The tools as the chat completions API takes them. */
export const toolDefinitions = () => TOOLS.map((tool) => ({
  type: "function",
  function: { name: tool.name, description: tool.description, parameters: tool.parameters },
}));
