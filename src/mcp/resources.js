// MCP resources (refhub-io/.netlify#159): the user's vaults and papers, for an app to list and attach
// (Claude Code shows them as @ mentions, Claude Desktop in its attach menu). Each read runs as the
// key through the same tools as tools/call (list_vaults, get_vault, get_paper) or the route
// search_papers uses, so the key's scopes and vault limits apply exactly as they do to tools.
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { generateBibtexKey } from "../export.js";
import { executeTool } from "../tools/execute.js";

export const VAULTS_URI = "refhub://vaults";
const VAULT_URI = /^refhub:\/\/vaults\/([^/]+)$/;
const PAPER_URI = /^refhub:\/\/vaults\/([^/]+)\/papers\/([^/]+)$/;
const JSON_TYPE = "application/json";
/** A vault resource lists at most this many papers, 100 a page (the route's maximum). */
export const MAX_VAULT_PAPERS = 500;
const PAGE = 100;

export const vaultUri = (/** @type {string} */ id) => `${VAULTS_URI}/${encodeURIComponent(id)}`;
const byline = (/** @type {unknown} */ authors) => {
  const names = (Array.isArray(authors) ? authors : []).map((a) => (typeof a === "string" ? a : a?.name)).filter(Boolean);
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} et al.` : names.join(", ");
};

/**
 * @typedef {{ tools: import("../tools/registry.js").Tool[]; call: (resource: string) => import("../tools/agent.js").Call }} Reader
 *   tools: the key's tools (toolsForPrincipal); call: the API as the key, its audit naming the resource
 */

/** Runs one of the key's tools; a refusal (a vault the key can't reach) becomes the protocol error. */
async function tool(/** @type {Reader} */ reader, /** @type {string} */ name, /** @type {Record<string, any>} */ args, /** @type {string} */ uri) {
  if (!reader.tools.some((t) => t.name === name)) throw new McpError(ErrorCode.InvalidRequest, "this API key can't read vaults");
  const { ok, result } = await executeTool({ name, args, call: reader.call(uri), tools: reader.tools });
  if (!ok) throw new McpError(ErrorCode.InvalidRequest, result?.message ?? "refhub refused the read");
  return result;
}

/** The vaults the key can reach, archived ones left out. */
export async function listVaults(/** @type {Reader} */ reader) {
  if (!reader.tools.some((t) => t.name === "list_vaults")) return [];
  const { vaults = [] } = await tool(reader, "list_vaults", {}, VAULTS_URI);
  return /** @type {any[]} */ (vaults).filter((v) => !v.archived);
}

/** resources/list: the vault list, then each vault, so an app can offer them to attach. */
export async function listResources(/** @type {Reader} */ reader) {
  const vaults = await listVaults(reader);
  if (!vaults.length && !reader.tools.some((t) => t.name === "list_vaults")) return [];
  return [
    { uri: VAULTS_URI, name: "your vaults", description: "Every vault you can reach: id, name, number of papers, your permission.", mimeType: JSON_TYPE },
    ...vaults.map((v) => ({
      uri: vaultUri(v.id),
      name: v.name,
      description: `${v.item_count} paper${v.item_count === 1 ? "" : "s"}${v.description ? ` · ${v.description}` : ""}`,
      mimeType: JSON_TYPE,
    })),
  ];
}

export const RESOURCE_TEMPLATES = [
  { uriTemplate: "refhub://vaults/{vault_id}", name: "a vault", description: "A vault's details, tags and papers (up to 500, short form).", mimeType: JSON_TYPE },
  { uriTemplate: "refhub://vaults/{vault_id}/papers/{item_id}", name: "a paper", description: "One paper in full: metadata, abstract, notes, whether it has a PDF.", mimeType: JSON_TYPE },
];

/** A vault: get_vault's answer and its papers, short form, a page of 100 at a time up to 500. */
export async function readVault(/** @type {Reader} */ reader, /** @type {string} */ vaultId, uri = vaultUri(vaultId)) {
  const details = await tool(reader, "get_vault", { vault_id: vaultId }, uri);
  const call = reader.call(uri);
  /** @type {any[]} */
  const papers = [];
  let total = 0;
  for (let page = 1; papers.length < MAX_VAULT_PAPERS; page++) {
    const res = await call("GET", "/vaults/:vaultId/items", { params: { vaultId }, query: { page: String(page), per_page: String(PAGE) } });
    if (res.status !== 200) throw new McpError(ErrorCode.InvalidRequest, res.error?.message ?? "refhub refused the read");
    const rows = Array.isArray(res.data) ? res.data : [];
    total = Number(res.meta?.total ?? rows.length);
    papers.push(...rows);
    if (rows.length < PAGE || papers.length >= total) break;
  }
  const shown = papers.slice(0, MAX_VAULT_PAPERS).map((p) => ({
    id: p.id, title: p.title, authors: byline(p.authors), year: p.year ?? null,
    venue: p.journal || p.booktitle || null, doi: p.doi || null, bibkey: generateBibtexKey(p),
  }));
  return {
    ...details,
    papers: shown,
    ...(total > shown.length ? { more: `${total - shown.length} more papers aren't listed here: find them with search_papers.` } : {}),
  };
}

/** resources/read */
export async function readResource(/** @type {Reader} */ reader, /** @type {string} */ uri) {
  /** @type {unknown} */
  let doc;
  const paper = uri.match(PAPER_URI);
  const vault = uri.match(VAULT_URI);
  if (uri === VAULTS_URI) doc = { vaults: await listVaults(reader) };
  else if (paper) doc = await tool(reader, "get_paper", { vault_id: decodeURIComponent(paper[1]), item_id: decodeURIComponent(paper[2]) }, uri);
  else if (vault) doc = await readVault(reader, decodeURIComponent(vault[1]), uri);
  else throw new McpError(ErrorCode.InvalidParams, `no refhub resource at ${uri}`);
  return { contents: [{ uri, mimeType: JSON_TYPE, text: JSON.stringify(doc) }] };
}
