// Schemas for cascading citation expansion (POST /vaults/:vaultId/expand).
import { body, envelope, vaultIdParams } from "./common.js";

const candidate = {
  type: "object",
  properties: {
    paper: { type: "object" },
    links: { type: "array", items: { type: "object", properties: { seed_id: { type: "string" }, how: { type: "string", enum: ["cites", "cited_by", "similar"] } }, required: ["seed_id", "how"] } },
    in_vault: { type: ["string", "null"], description: "the vault paper this candidate already is" },
    near_copy_of: { type: ["string", "null"], description: "a vault paper whose title this one mostly holds: probably the same paper (still addable)" },
    relatedness: { type: ["number", "null"], description: "0–1: the average of topic overlap and shared references with the seeds (OpenAlex); null when neither is known" },
  },
  required: ["paper", "links", "in_vault", "near_copy_of", "relatedness"],
};

/** POST /vaults/:vaultId/expand */
export const expand = {
  summary: "One source of one cascading-expansion round: papers the seeds cite (references), papers citing them (citing) or similar papers, each with the seeds that led to it; or a topic search for an empty vault. Each candidate scores its relatedness to the seeds. Owners only; at most 50 seeds",
  input: {
    params: vaultIdParams,
    body: body({
      source: { type: "string", enum: ["references", "citing", "similar"], "x-error-code": "invalid_source" },
      seeds: { type: "array", items: { type: "string" }, "x-error-code": "invalid_seeds", description: "paper ids to expand from, at most 50; left out, the vault's papers (if 50 or fewer)" },
      topic: { type: "string", "x-error-code": "invalid_topic", description: "instead of seeds: a topic search (an empty vault's first round)" },
    }, ["source"]),
  },
  output: { 200: envelope({ type: "array", items: candidate }) },
};
