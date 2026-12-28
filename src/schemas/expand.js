// Schemas for cascading citation expansion (POST /vaults/:vaultId/expand).
import { body, envelope, vaultIdParams } from "./common.js";

const candidate = {
  type: "object",
  properties: {
    paper: { type: "object" },
    links: { type: "array", items: { type: "object", properties: { seed_id: { type: "string" }, how: { type: "string", enum: ["cites", "cited_by", "similar"] } }, required: ["seed_id", "how"] } },
    similarity: { type: ["number", "null"] },
    in_vault: { type: ["string", "null"], description: "the vault paper this candidate already is" },
  },
  required: ["paper", "links", "similarity", "in_vault"],
};

/** POST /vaults/:vaultId/expand */
export const expand = {
  summary: "One source of one cascading-expansion round: papers the seeds cite (references), papers citing them (citing) or similar papers, each with the seeds that led to it; or a topic search for an empty vault. Then similarity scores the round's papers against the seeds. Owners only; at most 50 seeds",
  input: {
    params: vaultIdParams,
    body: body({
      source: { type: "string", enum: ["references", "citing", "similar", "similarity"], "x-error-code": "invalid_source", description: "similarity: the round's last call, scoring the papers sent against the seeds" },
      seeds: { type: "array", items: { type: "string" }, "x-error-code": "invalid_seeds", description: "paper ids to expand from, at most 50; left out, the vault's papers (if 50 or fewer)" },
      topic: { type: "string", "x-error-code": "invalid_topic", description: "instead of seeds: a topic search (an empty vault's first round)" },
      papers: { type: "array", maxItems: 450, items: { type: "object", properties: { doi: { type: "string" }, s2: { type: "string" } } }, "x-error-code": "invalid_papers", description: "source similarity only: the papers to score, each by doi or Semantic Scholar id, at most 450" },
    }, ["source"]),
  },
  output: { 200: envelope({ type: "array", items: { anyOf: [candidate, { type: "object", properties: { similarity: { type: ["number", "null"] } }, required: ["similarity"], description: "source similarity: one score per paper sent, in order" }] } }) },
};
