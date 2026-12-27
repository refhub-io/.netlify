// The composite tools (refhub-io/.netlify#102): a change checked first (plan, src/bibbi/proposals.js
// planProposal) and then applied through the API's routes (applyPlan). bibbi stores the plan as a
// proposal the user approves; MCP will run plan then apply. Each is one of bibbi's propose tools: its bibbi
// block is exactly what bibbi's model sees (pinned). For now the agents' description and input are
// bibbi's; the agent set (PR 2) gives them their own.
import { RELATION_TYPES } from "../routes/relations.js";
import { vaultParam } from "./shared.js";

const PROPOSES = "This only proposes the change: the user approves or rejects it in the chat. Never say it's done until it's approved.";
const paperParam = { type: "string", description: "The paper's id, from search_papers or get_paper." };

/** @type {import("../bibbi/tools.js").ProposeTool[]} */
const BIBBI_PROPOSE = [
  {
    name: "propose_tags",
    description: `Propose adding tags to, or removing tags from, one paper (item_id) or several at once (item_ids, up to 50, all getting the same tags): several papers make one card the user approves once. Use tag names; names the vault doesn't have yet are created on approval. ${PROPOSES}`,
    parameters: {
      type: "object",
      properties: {
        vault_id: vaultParam, item_id: paperParam,
        item_ids: { type: "array", items: { type: "string" }, description: "Several papers' ids (up to 50), instead of item_id, to tag them the same way in one proposal." },
        add: { type: "array", items: { type: "string" }, description: "Tag names to add, at most 10." },
        remove: { type: "array", items: { type: "string" }, description: "Tag names to remove, at most 10." },
      },
      required: ["vault_id"],
      additionalProperties: false,
    },
    kind: "propose",
    proposalKind: "tags",
    routes: [
      { method: "GET", path: "/vaults/:vaultId/tags" },
      { method: "POST", path: "/vaults/:vaultId/tags/apply" },
    ],
  },
  {
    name: "propose_relation",
    description: `Propose a relation between two papers in the same vault, e.g. one extends or contradicts the other. ${PROPOSES}`,
    parameters: {
      type: "object",
      properties: {
        vault_id: vaultParam,
        publication_id: { type: "string", description: "The first paper's id." },
        related_publication_id: { type: "string", description: "The second paper's id." },
        relation_type: { type: "string", enum: RELATION_TYPES, description: "How the first paper relates to the second." },
      },
      required: ["vault_id", "publication_id", "related_publication_id", "relation_type"],
      additionalProperties: false,
    },
    kind: "propose",
    proposalKind: "relation",
    routes: [{ method: "POST", path: "/vaults/:vaultId/relations" }],
  },
  {
    name: "propose_inbox_capture",
    description: `Propose adding a paper to the user's inbox, from exactly one of a DOI, a BibTeX entry or a title. Good for papers found with find_papers. ${PROPOSES}`,
    parameters: {
      type: "object",
      properties: {
        doi: { type: "string", description: "The paper's DOI." },
        bibtex: { type: "string", description: "One BibTeX entry." },
        title: { type: "string", description: "The paper's title, when there's no DOI." },
      },
      additionalProperties: false,
    },
    kind: "propose",
    proposalKind: "inbox",
    routes: [{ method: "POST", path: "/inbox" }],
  },
  {
    name: "propose_note",
    description: `Propose adding a research note to a paper. It's added under the heading "bibbi's research notes" at the end of the paper's notes; nothing the user wrote is changed. Markdown, at most 2000 characters. ${PROPOSES}`,
    parameters: {
      type: "object",
      properties: { vault_id: vaultParam, item_id: paperParam, text: { type: "string", description: "The note to add." } },
      required: ["vault_id", "item_id", "text"],
      additionalProperties: false,
    },
    kind: "propose",
    proposalKind: "note",
    routes: [{ method: "GET", path: "/vaults/:vaultId/items/:itemId" }, { method: "PATCH", path: "/vaults/:vaultId/items/:itemId" }],
  },
  {
    name: "propose_paper_state",
    description: `Propose starring or unstarring papers, or setting their reading status, for chosen papers or every paper in a vault (all: true), e.g. "mark all the papers in this vault as read". In a shared vault this changes it for everyone in the vault. ${PROPOSES}`,
    parameters: {
      type: "object",
      properties: {
        vault_id: vaultParam,
        item_ids: { type: "array", items: { type: "string" }, description: "The papers' ids, at most 500. Leave out when all is true." },
        all: { type: "boolean", description: "Every paper in the vault." },
        reading_state: { type: "string", enum: ["unread", "skimmed", "read"], description: "The reading status to set." },
        important: { type: "boolean", description: "true to star, false to unstar." },
      },
      required: ["vault_id"],
      additionalProperties: false,
    },
    kind: "propose",
    proposalKind: "paper_state",
    routes: [{ method: "PATCH", path: "/vaults/:vaultId/items/state" }],
  },
  {
    name: "propose_sections",
    description: `Propose a vault's curated sections: the ordered groups of papers visitors see on a public vault page. Give the whole layout, in order. Each section is either new (no section_id) or one the vault has (its section_id from list_sections, renamed or kept), with its papers in order; a section's papers become exactly the ones listed. Build it from the vault's tags and themes. remove_others: true removes the vault's sections you left out (a layout from scratch); otherwise they stay. Only the vault's owner can change sections. ${PROPOSES}`,
    parameters: {
      type: "object",
      properties: {
        vault_id: vaultParam,
        sections: {
          type: "array",
          description: "The sections in order, at most 12, with at most 300 papers across them.",
          items: {
            type: "object",
            properties: {
              section_id: { type: "string", description: "An existing section's id, to keep or rename it. Leave out for a new section." },
              name: { type: "string", description: "The section's name, at most 80 characters." },
              description: { type: "string", description: "A line about the section, at most 300 characters." },
              item_ids: { type: "array", items: { type: "string" }, description: "The section's papers in order (ids from search_papers). Each paper in one section at most." },
            },
            required: ["name", "item_ids"],
            additionalProperties: false,
          },
        },
        remove_others: { type: "boolean", description: "Remove the vault's sections that aren't in this layout." },
      },
      required: ["vault_id", "sections"],
      additionalProperties: false,
    },
    kind: "propose",
    proposalKind: "sections",
    routes: [
      { method: "POST", path: "/vaults/:vaultId/sections/arrange" },
    ],
  },
  {
    name: "propose_visibility",
    description: `Propose who can see a vault: private (only the owner), protected (shared with specific people) or public (anyone can find and read it in the codex). Only when the user asks; only the vault's owner can change it. ${PROPOSES}`,
    parameters: {
      type: "object",
      properties: {
        vault_id: vaultParam,
        visibility: { type: "string", enum: ["private", "protected", "public"], description: "Who can see the vault." },
      },
      required: ["vault_id", "visibility"],
      additionalProperties: false,
    },
    kind: "propose",
    proposalKind: "visibility",
    routes: [{ method: "PATCH", path: "/vaults/:vaultId/visibility" }],
  },
];

/** The agents' name for each of bibbi's propose tools. */
const AGENT_NAME = /** @type {Record<string, string>} */ ({
  propose_tags: "tag_papers",
  propose_relation: "relate_papers",
  propose_inbox_capture: "capture_to_inbox",
  propose_note: "update_paper",
  propose_paper_state: "set_paper_state",
  propose_sections: "arrange_sections",
  propose_visibility: "update_vault",
});

/**
 * A bibbi propose tool as a registry entry.
 * @param {import("../bibbi/tools.js").ProposeTool} t
 * @returns {import("./registry.js").Tool}
 */
const toEntry = (t) => ({
  name: AGENT_NAME[t.name],
  description: t.description,
  kind: "write",
  routes: t.routes,
  input: t.parameters,
  plan: t.proposalKind,
  bibbi: { name: t.name, description: t.description, parameters: t.parameters, mode: "propose", routes: t.routes },
});

export const COMPOSITE_ENTRIES = BIBBI_PROPOSE.map(toEntry);
