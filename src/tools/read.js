// The read tools (refhub-io/.netlify#102): one of the API's own read routes each, with what a model
// needs kept from the answer. Each is in bibbi's set too: its bibbi block is exactly what bibbi's model
// sees (pinned by tests/bibbi-tool-definitions.test.js). For now the agents' name, description and
// input are bibbi's; the agent set (PR 2) widens them where agents need more.
import { generateBibtexKey } from "../export.js";
import { cut, firstAuthors, vaultParam, IN_VAULT } from "./shared.js";

/** @type {import("../bibbi/tools.js").ReadTool[]} */
const BIBBI_READ = [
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

/**
 * A bibbi read tool as a registry entry.
 * @param {import("../bibbi/tools.js").ReadTool} t
 * @returns {import("./registry.js").Tool}
 */
const toEntry = (t) => ({
  name: t.name,
  description: t.description,
  kind: "read",
  routes: [t.route],
  input: t.parameters,
  toRequest: t.toRequest,
  shape: t.shape,
  bibbi: { name: t.name, description: t.description, parameters: t.parameters, mode: "read", summary: t.summary, routes: [t.route] },
});

export const READ_ENTRIES = BIBBI_READ.map(toEntry);
