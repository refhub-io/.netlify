// bibbi's tools (refhub-io/refhub.io#447). Each is one of the API's own read routes, run as the
// user (runTool.js), with what the model needs kept from the answer. The route each names is
// checked against the route table in CI (tests/bibbi-tool-routes.test.js). Descriptions carry the
// refhub-skill guardrails that apply (ids are never guessed from names).
//
// This version reads only vaults the user owns; shared vaults wait for the notice and opt-out.

/** @typedef {{ type: "object"; properties: Record<string, { type: string; description: string; enum?: string[] }>; required?: string[]; additionalProperties?: boolean }} Schema */
/**
 * @typedef {{
 *   name: string; description: string; parameters: Schema; kind: "read";
 *   route: { method: string; path: string };
 *   toRequest: (args: Record<string, any>) => { params: Record<string, string>; query?: Record<string, string>; body?: unknown };
 *   shape: (data: any, meta: any) => unknown;
 *   summary: (args: Record<string, any>, ctx: { vaultName: string | null }) => string;
 * }} BibbiTool
 */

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

/** @type {BibbiTool[]} */
export const TOOLS = [
  {
    name: "list_vaults",
    description: "List the vaults you can read for the user: their own, and vaults shared with them whose owner allowed bibbi (shared: true). Gives id, name, description and number of papers. Call this first to learn vault ids.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    kind: "read",
    route: { method: "GET", path: "/vaults" },
    toRequest: () => ({ params: {} }),
    shape: (data) => ({
      vaults: (Array.isArray(data) ? data : [])
        .filter((v) => (v.permission === "owner" || v.bibbi_allowed === true) && !v.archived_at)
        .map((v) => ({ id: v.id, name: v.name, description: v.description ?? null, item_count: v.item_count ?? 0, shared: v.permission !== "owner" })),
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
        venue: p.journal || p.booktitle || null, doi: p.doi || null, abstract: cut(p.abstract, 400),
      })),
      total: meta?.total ?? null,
      page: meta?.page ?? 1,
    }),
    summary: (args, ctx) => (args.q ? `searching_papers: "${cut(args.q, 40)}"${IN_VAULT(ctx)}` : `listing_papers${IN_VAULT(ctx)}`),
  },
  {
    name: "get_paper",
    description: "Read one paper in full: all its metadata, the whole abstract and the user's notes, and whether it has a PDF. PDF text itself can't be read yet.",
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
      return { ...rest, has_pdf: Boolean(pdfUrl || drivePdfUrl) };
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
];

/** The tools as the chat completions API takes them. */
export const toolDefinitions = () => TOOLS.map((tool) => ({
  type: "function",
  function: { name: tool.name, description: tool.description, parameters: tool.parameters },
}));
