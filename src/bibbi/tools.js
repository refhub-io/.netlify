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

import { RELATION_TYPES } from "../routes/relations.js";
import { generateBibtexKey } from "../export.js";

const cut = (/** @type {unknown} */ text, /** @type {number} */ n) => {
  const s = typeof text === "string" ? text : "";
  return s.length > n ? `${s.slice(0, n)}…` : s;
};
const firstAuthors = (/** @type {unknown} */ authors) => (Array.isArray(authors) ? authors : [])
  .map((a) => (typeof a === "string" ? a : a?.name))
  .filter(Boolean)
  .slice(0, 5);
const vaultParam = { type: "string", description: "The vault's id, from list_vaults. Never guess it from a name." };
const IN_VAULT = (/** @type {{ vaultName: string | null }} */ ctx) => (ctx.vaultName ? ` in ${ctx.vaultName}` : "");

/** @type {ReadTool[]} */
const READ_TOOLS = [
  {
    name: "list_vaults",
    description: "List the vaults you can read for the user: their own, and vaults shared with them whose owner allowed bibbi (shared: true). Gives id, name, description, number of papers and visibility (private: only the owner; protected: shared with specific people; public: anyone, listed in the codex). Call this first to learn vault ids.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    kind: "read",
    route: { method: "GET", path: "/vaults" },
    toRequest: () => ({ params: {} }),
    shape: (data) => ({
      vaults: (Array.isArray(data) ? data : [])
        .filter((v) => (v.permission === "owner" || v.bibbi_allowed === true) && !v.archived_at)
        .map((v) => ({ id: v.id, name: v.name, description: v.description ?? null, item_count: v.item_count ?? 0, shared: v.permission !== "owner", visibility: v.visibility ?? null })),
    }),
    summary: () => "listing_vaults",
  },
  {
    name: "search_papers",
    description: "Search the papers in one of the user's vaults by words in the title, authors or abstract (q), or list them page by page (20 per page). Returns paper ids for get_paper and for citations.",
    parameters: {
      type: "object",
      properties: {
        vault_id: vaultParam,
        q: { type: "string", description: "Words to search for. Leave out to list papers." },
        tag_id: { type: "string", description: "Only papers with this tag id, from list_tags." },
        page: { type: "number", description: "Page number, from 1." },
      },
      required: ["vault_id"],
      additionalProperties: false,
    },
    kind: "read",
    route: { method: "GET", path: "/vaults/:vaultId/search" },
    toRequest: (args) => ({
      params: { vaultId: args.vault_id },
      query: {
        limit: "20",
        ...(args.q ? { q: String(args.q) } : {}),
        ...(args.tag_id ? { tag: String(args.tag_id) } : {}),
        ...(args.page ? { page: String(Math.max(1, Math.floor(Number(args.page)))) } : {}),
      },
    }),
    shape: (data, meta) => ({
      papers: (Array.isArray(data) ? data : []).map((p) => ({
        id: p.id, title: p.title, authors: firstAuthors(p.authors), year: p.year ?? null,
        venue: p.journal || p.booktitle || null, doi: p.doi || null, bibkey: generateBibtexKey(p), abstract: cut(p.abstract, 400),
        section_id: p.section_id ?? null,
      })),
      total: meta?.total ?? null,
      page: meta?.page ?? 1,
    }),
    summary: (args, ctx) => (args.q ? `searching_papers: "${cut(args.q, 40)}"${IN_VAULT(ctx)}` : `listing_papers${IN_VAULT(ctx)}`),
  },
  {
    name: "get_paper",
    description: "Read one paper in full: all its metadata, the whole abstract and the user's notes, and whether it has a PDF. For the paper's text, use pdf_outline, then read_pdf.",
    parameters: {
      type: "object",
      properties: { vault_id: vaultParam, item_id: { type: "string", description: "The paper's id, from search_papers." } },
      required: ["vault_id", "item_id"],
      additionalProperties: false,
    },
    kind: "read",
    route: { method: "GET", path: "/vaults/:vaultId/items/:itemId" },
    toRequest: (args) => ({ params: { vaultId: args.vault_id, itemId: args.item_id } }),
    shape: (p) => {
      const { pdf_url: pdfUrl, drive_pdf_url: drivePdfUrl, created_by: _by, version: _v, original_publication_id: _o, ...rest } = p ?? {};
      return { ...rest, bibkey: generateBibtexKey(p ?? {}), has_pdf: Boolean(pdfUrl || drivePdfUrl) };
    },
    summary: (_args, ctx) => `reading_paper${IN_VAULT(ctx)}`,
  },
  {
    name: "list_tags",
    description: "List the tags of one of the user's vaults (id, name, parent tag). Never assume a tag exists without listing them.",
    parameters: { type: "object", properties: { vault_id: vaultParam }, required: ["vault_id"], additionalProperties: false },
    kind: "read",
    route: { method: "GET", path: "/vaults/:vaultId/tags" },
    toRequest: (args) => ({ params: { vaultId: args.vault_id } }),
    shape: (data) => ({ tags: (Array.isArray(data) ? data : []).map((t) => ({ id: t.id, name: t.name, parent_id: t.parent_id ?? null })) }),
    summary: (_args, ctx) => `listing_tags${IN_VAULT(ctx)}`,
  },
  {
    name: "list_relations",
    description: "List the links between papers in one of the user's vaults: which paper cites, extends or relates to which (paper ids from search_papers).",
    parameters: { type: "object", properties: { vault_id: vaultParam }, required: ["vault_id"], additionalProperties: false },
    kind: "read",
    route: { method: "GET", path: "/vaults/:vaultId/relations" },
    toRequest: (args) => ({ params: { vaultId: args.vault_id } }),
    shape: (data) => ({ relations: (Array.isArray(data) ? data : []).map((r) => ({ from_id: r.publication_id, to_id: r.related_publication_id, type: r.relation_type })) }),
    summary: (_args, ctx) => `mapping_relations${IN_VAULT(ctx)}`,
  },
  {
    name: "list_sections",
    description: "List the curated sections of one of the user's vaults, in order: the groups of papers visitors see on a public vault page. Each paper from search_papers says which section it's in (section_id, or null).",
    parameters: { type: "object", properties: { vault_id: vaultParam }, required: ["vault_id"], additionalProperties: false },
    kind: "read",
    route: { method: "GET", path: "/vaults/:vaultId/sections" },
    toRequest: (args) => ({ params: { vaultId: args.vault_id } }),
    shape: (data) => ({ sections: (Array.isArray(data) ? data : []).map((x) => ({ id: x.id, name: x.name, description: x.description ?? null, position: x.position ?? 0 })) }),
    summary: (_args, ctx) => `reading_sections${IN_VAULT(ctx)}`,
  },
  {
    name: "find_papers",
    description: "Search Semantic Scholar for papers outside the user's library. Results are suggestions, not papers the user has: never cite them with [[item:…]].",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "What to look for." }, limit: { type: "number", description: "How many, at most 10." } },
      required: ["query"],
      additionalProperties: false,
    },
    kind: "read",
    route: { method: "POST", path: "/semantic-scholar/search" },
    toRequest: (args) => ({ params: {}, body: { query: String(args.query), limit: Math.min(10, Math.max(1, Math.floor(Number(args.limit) || 5))) } }),
    shape: (data) => ({
      note: "these papers are not in the user's library",
      papers: (Array.isArray(data) ? data : data?.papers ?? []).map((/** @type {any} */ p) => ({
        title: p.title, authors: firstAuthors(p.authors), year: p.year ?? null, venue: p.venue || null,
        doi: p.external_ids?.DOI || null, abstract: cut(p.abstract, 400),
      })),
    }),
    summary: (args) => `finding_papers: "${cut(args.query, 40)}"`,
  },
  {
    name: "pdf_outline",
    description: "A paper's PDF outline: its sections (id, title, level, pages, length) and page count. Open it before read_pdf, and only for papers the question is about. It reads the user's own Google Drive copy, else the paper's PDF link; an error says why a PDF can't be read.",
    parameters: {
      type: "object",
      properties: { vault_id: vaultParam, item_id: { type: "string", description: "The paper's id, from search_papers or a [[item:…]] mention." } },
      required: ["vault_id", "item_id"],
      additionalProperties: false,
    },
    kind: "read",
    route: { method: "GET", path: "/vaults/:vaultId/items/:itemId/pdf/outline" },
    toRequest: (args) => ({ params: { vaultId: args.vault_id, itemId: args.item_id } }),
    shape: (data) => data,
    summary: (_args, ctx) => `opening_pdf${IN_VAULT(ctx)}`,
  },
  {
    name: "read_pdf",
    description: "Read one section of a paper's PDF (section_id from pdf_outline), or a range of pages, as text with [p.N] page markers. A long section comes in parts: ask for next_part only if you need more. Read only the sections the question needs.",
    parameters: {
      type: "object",
      properties: {
        vault_id: vaultParam,
        item_id: { type: "string", description: "The paper's id." },
        section_id: { type: "string", description: "A section id from pdf_outline, e.g. s4." },
        from_page: { type: "integer", description: "First page, when reading pages instead of a section." },
        to_page: { type: "integer", description: "Last page, when reading pages instead of a section." },
        part: { type: "integer", description: "Which part of a long section (from next_part). Default 1." },
      },
      required: ["vault_id", "item_id"],
      additionalProperties: false,
    },
    kind: "read",
    route: { method: "GET", path: "/vaults/:vaultId/items/:itemId/pdf/text" },
    toRequest: (args) => {
      /** @type {Record<string, string>} */
      const query = {};
      if (args.section_id) query.section = String(args.section_id);
      else if (args.from_page) query.pages = `${Math.max(1, Math.floor(Number(args.from_page)))}-${Math.max(1, Math.floor(Number(args.to_page ?? args.from_page)))}`;
      if (args.part && Number(args.part) > 1) query.part = String(Math.floor(Number(args.part)));
      return { params: { vaultId: args.vault_id, itemId: args.item_id }, query };
    },
    shape: (data) => data,
    summary: (args, ctx) => `reading_pdf${args.section_id ? `: ${cut(args.section_id, 20)}` : args.from_page ? `: pages ${args.from_page}–${args.to_page ?? args.from_page}` : ""}${IN_VAULT(ctx)}`,
  },
  {
    name: "paper_references",
    description: "The papers a paper cites: title, authors, year and DOI from Semantic Scholar (else parsed from its PDF's References), each with the user's vaults it's already in (in_vaults). Use it to find cited work worth following up.",
    parameters: {
      type: "object",
      properties: { vault_id: vaultParam, item_id: { type: "string", description: "The paper's id." } },
      required: ["vault_id", "item_id"],
      additionalProperties: false,
    },
    kind: "read",
    route: { method: "GET", path: "/vaults/:vaultId/items/:itemId/references" },
    toRequest: (args) => ({ params: { vaultId: args.vault_id, itemId: args.item_id } }),
    shape: (data) => ({
      ...data,
      references: (Array.isArray(data?.references) ? data.references : []).map((/** @type {any} */ r) => (r.text ? { ...r, text: cut(r.text, 300) } : r)),
    }),
    summary: (_args, ctx) => `reading_references${IN_VAULT(ctx)}`,
  },
];

const PROPOSES = "This only proposes the change: the user approves or rejects it in the chat. Never say it's done until it's approved.";
const paperParam = { type: "string", description: "The paper's id, from search_papers or get_paper." };

/** @type {ProposeTool[]} */
const PROPOSE_TOOLS = [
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
      { method: "POST", path: "/vaults/:vaultId/tags" },
      { method: "POST", path: "/vaults/:vaultId/tags/attach" },
      { method: "POST", path: "/vaults/:vaultId/tags/detach" },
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
      { method: "POST", path: "/vaults/:vaultId/sections" },
      { method: "PATCH", path: "/vaults/:vaultId/sections/:sectionId" },
      { method: "DELETE", path: "/vaults/:vaultId/sections/:sectionId" },
      { method: "PATCH", path: "/vaults/:vaultId/items/:itemId" },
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

/** @type {BibbiTool[]} */
export const TOOLS = [...READ_TOOLS, ...PROPOSE_TOOLS];

/** The tools as the chat completions API takes them. */
export const toolDefinitions = () => TOOLS.map((tool) => ({
  type: "function",
  function: { name: tool.name, description: tool.description, parameters: tool.parameters },
}));
