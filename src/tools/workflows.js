// Server-side workflows (refhub-io/.netlify#102): what the CLI's `enrich` and `relations scan` do, as tools,
// batch-capped per call so one call stays well inside a function's time limit. Each answers what it
// did, what it skipped and how many are left, so a model can call again for the next batch.
import { ToolError } from "./agent.js";

const VAULT = { type: "string", description: "The vault's id, from list_vaults. Never guess it from a name." };
const PAGE_SIZE = 100;
const normalDoi = (/** @type {unknown} */ doi) => String(doi ?? "").trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, "").replace(/^doi:/, "");

/** @param {import("./agent.js").Answer} a */
const need = (a) => {
  if (a.status >= 200 && a.status < 300) return a.data;
  throw new ToolError(a.error?.code ?? `http_${a.status}`, a.error?.message ?? "the request failed");
};

/**
 * Every paper of a vault, a page at a time (or the one asked for).
 * @param {import("./agent.js").Call} call
 * @param {string} vaultId
 * @param {string | undefined} itemId
 */
async function papersOf(call, vaultId, itemId) {
  if (itemId) return [need(await call("GET", "/vaults/:vaultId/items/:itemId", { params: { vaultId, itemId } }))];
  /** @type {any[]} */
  const all = [];
  for (let page = 1; page <= 50; page += 1) {
    const res = await call("GET", "/vaults/:vaultId/items", { params: { vaultId }, query: { page: String(page), per_page: String(PAGE_SIZE) } });
    const batch = need(res) ?? [];
    all.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return all;
}

const missingOf = (/** @type {any} */ p) => [
  !p.title && "title", !(Array.isArray(p.authors) && p.authors.length) && "authors", !p.year && "year", !p.abstract && "abstract",
].filter(Boolean);

/** @returns {Record<string, import("./agent.js").AgentPart>} */
export function workflowParts() {
  return {
    enrich_papers: {
      description: "Fill a vault's papers' missing title, authors, year or abstract from their DOIs (never overwriting what's there), going through up to limit papers with a DOI per call (default 10, at most 25). dry_run shows what would change. While next_offset isn't null, call again with offset: next_offset for the next batch.",
      input: { type: "object", properties: { vault_id: VAULT, item_id: { type: "string", description: "Only this paper." }, dry_run: { type: "boolean", description: "Only show what would change." }, limit: { type: "integer", description: "Papers per call, at most 25." }, offset: { type: "integer", description: "Where to continue: the next_offset of the call before." } }, required: ["vault_id"], additionalProperties: false },
      routes: [{ method: "GET", path: "/vaults/:vaultId/items" }, { method: "GET", path: "/vaults/:vaultId/items/:itemId" }, { method: "POST", path: "/semantic-scholar/doi-metadata" }, { method: "PATCH", path: "/vaults/:vaultId/items/:itemId" }],
      kind: "write",
      run: async (a, call) => {
        const limit = Math.min(25, Math.max(1, Number(a.limit) || 10));
        const offset = Math.max(0, Number(a.offset) || 0);
        // A steady list (the vault's papers with a DOI, in the API's order), so offset means the same
        // thing whatever earlier calls filled; a paper with nothing missing costs no lookup.
        const withDoi = (await papersOf(call, a.vault_id, a.item_id)).filter((p) => p?.doi);
        const done = [], skipped = [];
        for (const p of withDoi.slice(offset, offset + limit)) {
          if (!missingOf(p).length) continue;
          const meta = need(await call("POST", "/semantic-scholar/doi-metadata", { body: { doi: p.doi } }));
          /** @type {Record<string, unknown>} */
          const patch = {};
          for (const field of missingOf(p)) {
            const value = meta?.[/** @type {string} */ (field)];
            if (value && (!Array.isArray(value) || value.length)) patch[/** @type {string} */ (field)] = value;
          }
          if (!Object.keys(patch).length) { skipped.push({ id: p.id, reason: meta ? "nothing to fill" : "DOI not found" }); continue; }
          if (!a.dry_run) need(await call("PATCH", "/vaults/:vaultId/items/:itemId", { params: { vaultId: a.vault_id, itemId: p.id }, body: patch }));
          done.push({ id: p.id, title: p.title ?? patch.title ?? null, filled: Object.keys(patch) });
        }
        const remaining = Math.max(0, withDoi.length - (offset + limit));
        return { dry_run: Boolean(a.dry_run), done, skipped, remaining, next_offset: remaining > 0 ? offset + limit : null };
      },
    },
    suggest_relations: {
      description: "Find \"cites\" links among a vault's papers from Semantic Scholar references (the first 25 each paper cites), and add the ones missing, for up to limit papers per call (default 10, at most 25). dry_run lists them without adding. While next_offset isn't null, call again with offset: next_offset for the next batch.",
      input: { type: "object", properties: { vault_id: VAULT, item_id: { type: "string", description: "Only this paper's references." }, dry_run: { type: "boolean", description: "Only list the links." }, limit: { type: "integer", description: "Papers per call, at most 25." }, offset: { type: "integer", description: "Where to continue: the next_offset of the call before." } }, required: ["vault_id"], additionalProperties: false },
      routes: [{ method: "GET", path: "/vaults/:vaultId/items" }, { method: "GET", path: "/vaults/:vaultId/relations" }, { method: "POST", path: "/semantic-scholar/references" }, { method: "POST", path: "/vaults/:vaultId/relations" }],
      kind: "write",
      run: async (a, call) => {
        const limit = Math.min(25, Math.max(1, Number(a.limit) || 10));
        const papers = await papersOf(call, a.vault_id, undefined);
        const byDoi = new Map(papers.filter((p) => p?.doi).map((p) => [normalDoi(p.doi), p]));
        const relations = need(await call("GET", "/vaults/:vaultId/relations", { params: { vaultId: a.vault_id } })) ?? [];
        const linked = new Set(relations.map((/** @type {any} */ x) => `${x.publication_id}>${x.related_publication_id}`));
        const offset = Math.max(0, Number(a.offset) || 0);
        const sources = papers.filter((p) => p?.doi && (!a.item_id || p.id === a.item_id));
        const done = [], skipped = [];
        for (const p of sources.slice(offset, offset + limit)) {
          const res = await call("POST", "/semantic-scholar/references", { body: { paper_id: `DOI:${normalDoi(p.doi)}`, limit: 25 } });
          if (!(res.status >= 200 && res.status < 300)) { skipped.push({ id: p.id, reason: res.error?.code ?? "lookup failed" }); continue; }
          const refs = Array.isArray(res.data) ? res.data : res.data?.papers ?? [];
          for (const ref of refs) {
            const target = byDoi.get(normalDoi(ref?.external_ids?.DOI ?? ref?.doi));
            if (!target || target.id === p.id || linked.has(`${p.id}>${target.id}`)) continue;
            if (!a.dry_run) need(await call("POST", "/vaults/:vaultId/relations", { params: { vaultId: a.vault_id }, body: { publication_id: p.id, related_publication_id: target.id, relation_type: "cites" } }));
            linked.add(`${p.id}>${target.id}`);
            done.push({ from_id: p.id, to_id: target.id, from: p.title, to: target.title });
          }
        }
        const remaining = Math.max(0, sources.length - (offset + limit));
        return { dry_run: Boolean(a.dry_run), done, skipped, remaining, next_offset: remaining > 0 ? offset + limit : null };
      },
    },
  };
}
