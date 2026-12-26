// Schemas for discovery through Semantic Scholar, OpenAlex and CrossRef (refhub-io/.netlify#101).
// One set for both route tables: the same routes serve API keys and signed-in sessions.
import { body, envelope } from "./common.js";

const limit = { type: "integer", minimum: 1, maximum: 25, "x-error-code": "invalid_limit", description: "1 to 25; 10 when left out" };
const paperId = { type: "string", pattern: "\\S", "x-error-code": "invalid_paper_id", description: "a Semantic Scholar paper id (or DOI:…)" };
const papers = envelope({ type: "array", items: { type: "object" } });
const listBody = body({ paper_id: paperId, limit }, ["paper_id"]);
const recommendations = {
  summary: "Papers Semantic Scholar recommends for one or more papers",
  input: {
    body: {
      ...body({ paper_ids: { type: "array", items: paperId, minItems: 1, maxItems: 20, "x-error-code": "invalid_paper_id", description: "up to 20 papers" }, paper_id: paperId, limit }),
      "x-error-code": "invalid_paper_id",
      anyOf: [{ required: ["paper_ids"] }, { required: ["paper_id"] }],
    },
  },
  output: { 200: papers },
};
const citations = { summary: "Papers that cite a paper", input: { body: listBody }, output: { 200: papers } };

/** By route name under /semantic-scholar/. */
export const DISCOVERY_SCHEMAS = {
  recommendations,
  related: { ...recommendations, summary: "Same as recommendations" },
  references: { summary: "The papers a paper cites", input: { body: listBody }, output: { 200: papers } },
  citations,
  "cited-by": { ...citations, summary: "Same as citations" },
  lookup: {
    summary: "Find a paper's Semantic Scholar id by DOI or title",
    input: {
      body: {
        ...body({ doi: { type: "string", "x-error-code": "invalid_lookup_request" }, title: { type: "string", "x-error-code": "invalid_lookup_request" } }),
        "x-error-code": "invalid_lookup_request",
        anyOf: [{ required: ["doi"] }, { required: ["title"] }],
      },
    },
    output: { 200: envelope({ type: ["object", "null"] }) },
  },
  "doi-metadata": {
    summary: "A paper's details from its DOI: CrossRef, DataCite, OpenAlex, then Semantic Scholar",
    input: { body: body({ doi: { type: "string", pattern: "\\S", "x-error-code": "invalid_doi", description: "a DOI, or a doi.org link" } }, ["doi"]) },
    output: { 200: envelope({ type: ["object", "null"] }) },
  },
  search: {
    summary: "Search papers by topic or keywords",
    input: { body: body({ query: { type: "string", pattern: "\\S", "x-error-code": "invalid_query" }, limit }, ["query"]) },
    output: { 200: papers },
  },
};
