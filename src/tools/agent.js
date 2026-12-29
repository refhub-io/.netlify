// The agent tool set MCP serves (refhub-io/.netlify#102): 34 task-shaped tools over the API's own routes.
// Each runs through `call`, which sends a real request to the API's handler with the caller's key, so
// every check a request gets applies (scopes, vault limits, input, RLS, rate limit, audit). Tools shared
// with bibbi keep bibbi's own definition in their bibbi block (src/tools/read.js, composite.js); the
// wording and inputs here are the agents'.
//
// A permanent action (removing papers, deleting a tag, a relation or a share, rejecting, merging or
// deleting an inbox item, removing sections) needs confirm: true. The description tells the model to
// ask the user first.
import { generateBibtexKey } from "../export.js";
import { RELATION_TYPES } from "../routes/relations.js";
import { paperFields } from "../schemas/papers.js";
import { createVault, updateVault } from "../schemas/vaults.js";
import { sanitize, pick } from "./fields.js";
import { cut, firstAuthors } from "./shared.js";

/**
 * @typedef {{ status: number; data: any; meta: any; error: { code?: string; message?: string; details?: unknown } | null; text: string; headers: Record<string, string> }} Answer
 * @typedef {(method: string, path: string, req?: { params?: Record<string, string>; query?: Record<string, string | undefined>; body?: unknown }) => Promise<Answer>} Call
 * @typedef {{ description: string; input: any; run: (args: Record<string, any>, call: Call) => Promise<unknown>; kind?: "read" | "write" | "destructive"; routes?: { method: string; path: string }[]; confirmFor?: (args: Record<string, any>) => string | null }} AgentPart
 */

/** A refused or failed request, as the tool's error. */
export class ToolError extends Error {
  /** @param {string} code @param {string} message @param {unknown} [details] */
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

/** @param {Answer} a */
const ok = (a) => a.status >= 200 && a.status < 300;
/** The answer's data, or a ToolError with the API's code and message. @param {Answer} a */
const need = (a) => {
  if (ok(a)) return a.data;
  throw new ToolError(a.error?.code ?? `http_${a.status}`, a.error?.message ?? "the request failed", a.error?.details);
};
const r = (/** @type {string} */ method, /** @type {string} */ path) => ({ method, path });
const str = (/** @type {string} */ description) => ({ type: "string", description });
const int = (/** @type {string} */ description) => ({ type: "integer", description });
const bool = (/** @type {string} */ description) => ({ type: "boolean", description });
const ids = (/** @type {string} */ description, max = 50) => ({ type: "array", items: { type: "string" }, maxItems: max, description });
const obj = (/** @type {Record<string, any>} */ properties, /** @type {string[]} */ required = []) => ({ type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false });
const VAULT = str("The vault's id, from list_vaults. Never guess it from a name.");
const ITEM = str("The paper's id in this vault, from search_papers or get_paper.");
const CONFIRM = bool("Set true only after the user has agreed to this permanent change.");
const PAGE = int("Page number, from 1.");
/** A route schema's body fields, as a model can use them. @param {any} schema @param {string[]} [only] */
const bodyOf = (schema, only) => {
  const props = sanitize(schema.input.body).properties;
  return only ? pick(props, only) : props;
};
const compactPaper = (/** @type {any} */ p) => ({
  id: p.id, title: p.title, authors: firstAuthors(p.authors), year: p.year ?? null,
  venue: p.journal || p.booktitle || null, doi: p.doi || null, bibkey: generateBibtexKey(p), abstract: cut(p.abstract, 300),
  ...(p.vaults ? { vaults: p.vaults } : {}), ...(p.section_id !== undefined ? { section_id: p.section_id } : {}),
});
/** Query strings: drop what wasn't given. @param {Record<string, unknown>} q */
const query = (q) => /** @type {Record<string, string>} */ (Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)])));

/** Routes deliberately not tools, with why. */
export const NOT_TOOLS = {
  "DELETE /vaults/:vaultId": "deleting a vault is for the web app and the CLI only, never a model",
  "POST /vaults/:vaultId/archive": "archiving a vault is for the web app and the CLI only, never a model",
  "GET /extension/google-drive-status": "the browser extension's own Drive check, nothing a model needs",
  "PATCH /vaults/:vaultId/visibility": "update_vault sets visibility through PATCH /vaults/:vaultId, which takes the same fields",
  "POST /vaults/:vaultId/tags/attach": "tag_papers does attach and detach in one all-or-nothing call (tags/apply)",
  "POST /vaults/:vaultId/tags/detach": "tag_papers does attach and detach in one all-or-nothing call (tags/apply)",
  "POST /vaults/:vaultId/sections": "arrange_sections makes, renames, orders and removes sections in one call (sections/arrange)",
  "PATCH /vaults/:vaultId/sections/:sectionId": "arrange_sections makes, renames, orders and removes sections in one call (sections/arrange)",
  "DELETE /vaults/:vaultId/sections/:sectionId": "arrange_sections removes sections (remove_section_ids, with confirm)",
  "POST /vaults/:vaultId/items/upsert": "a bulk upsert by DOI or BibTeX key is a sync job for the CLI; add_papers adds, and its DOI and BibTeX imports skip papers the vault has",
  "POST /pdf-metadata": "reads an uploaded PDF file; a remote server can't read the user's local files",
  "POST /vaults/:vaultId/items/:itemId/pdf/session": "a resumable upload of local PDF bytes; attach_pdf stores a PDF from a URL instead",
  "POST /vaults/:vaultId/items/:itemId/pdf/complete": "a resumable upload of local PDF bytes; attach_pdf stores a PDF from a URL instead",
  "POST /semantic-scholar/related": "an alias of recommendations (paper_graph kind recommendations)",
  "POST /semantic-scholar/cited-by": "an alias of citations (paper_graph kind citations)",
  "POST /vaults/:vaultId/expand": "the web app's cascading expansion view; an MCP tool may follow",
};

/**
 * The agents' definition of each tool, by name. Tools shared with bibbi take these over their
 * bibbi-derived description and input; the rest exist only here.
 * @returns {Record<string, AgentPart>}
 */
export function agentParts() {
  return {
    list_vaults: {
      description: "List the vaults this key can reach: the user's own and those shared with them, with id, name, description, number of papers, the user's permission (owner, editor, viewer) and visibility. Call this first to learn vault ids.",
      input: obj({}),
      run: async (_a, call) => ({
        vaults: (need(await call("GET", "/vaults")) ?? []).map((/** @type {any} */ v) => ({
          id: v.id, name: v.name, description: v.description ?? null, item_count: v.item_count ?? 0,
          permission: v.permission ?? null, visibility: v.visibility ?? null, archived: Boolean(v.archived_at),
        })),
      }),
    },
    get_vault: {
      description: "One vault's details: name, description, category, abstract, visibility, the user's permission, counts, and its tags and sections. Papers are not included: list them with search_papers.",
      input: obj({ vault_id: VAULT }, ["vault_id"]),
      routes: [r("GET", "/vaults/:vaultId"), r("GET", "/vaults/:vaultId/stats")],
      run: async (a, call) => {
        const params = { vaultId: a.vault_id };
        const read = need(await call("GET", "/vaults/:vaultId", { params }));
        const stats = need(await call("GET", "/vaults/:vaultId/stats", { params }));
        const tags = Array.isArray(read?.tags) ? read.tags : [];
        return {
          vault: read?.vault ?? null, permission: read?.permission ?? null,
          counts: { papers: stats?.item_count ?? 0, tags: stats?.tag_count ?? 0, relations: stats?.relation_count ?? 0 },
          tags: tags.map((/** @type {any} */ t) => ({ id: t.id, name: t.name, parent_id: t.parent_id ?? null })),
        };
      },
    },
    create_vault: {
      description: "Create a vault, optionally with its first papers by DOI or BibTeX. Visibility defaults to private; public needs public_slug (the address in the codex). Making it public or protected shows it to others: ask the user, then send confirm: true. Answers with the new vault and what was imported.",
      confirmFor: (a) => (a.visibility === "public" || a.visibility === "protected" ? "making a vault visible to others" : null),
      input: obj({
        ...bodyOf(createVault, ["name", "description", "category", "abstract", "visibility", "public_slug", "color"]),
        dois: ids("DOIs of papers to import into it", 25),
        bibtex: str("BibTeX entries to import into it"),
        confirm: CONFIRM,
      }, ["name"]),
      routes: [r("POST", "/vaults"), r("POST", "/vaults/:vaultId/import/doi"), r("POST", "/vaults/:vaultId/import/bibtex")],
      run: async (a, call) => {
        const { dois = [], bibtex, ...fields } = a;
        const vault = need(await call("POST", "/vaults", { body: fields }));
        const imported = [];
        for (const doi of dois) {
          const res = await call("POST", "/vaults/:vaultId/import/doi", { params: { vaultId: vault.id }, body: { doi } });
          imported.push(ok(res) ? { doi, ok: true } : { doi, ok: false, error: res.error?.code });
        }
        const bib = bibtex ? await call("POST", "/vaults/:vaultId/import/bibtex", { params: { vaultId: vault.id }, body: { content: bibtex } }) : null;
        return { vault, imported, ...(bib ? { bibtex: ok(bib) ? bib.data : { ok: false, error: bib.error?.code } } : {}) };
      },
    },
    update_vault: {
      description: "Change a vault's name, description, colour, category, abstract, visibility (private, protected, public: public needs public_slug) or whether people it's shared with may use bibbi. Owner only. Making it public or protected, or letting people it's shared with use bibbi, shows it to others: ask the user, then send confirm: true.",
      confirmFor: (a) => (a.visibility === "public" || a.visibility === "protected" ? "making a vault visible to others" : a.bibbi_allowed === true ? "letting the people a vault is shared with use bibbi in it" : null),
      input: obj({ vault_id: VAULT, ...bodyOf(updateVault, ["name", "description", "color", "category", "abstract", "visibility", "public_slug", "bibbi_allowed"]), confirm: CONFIRM }, ["vault_id"]),
      routes: [r("PATCH", "/vaults/:vaultId")],
      run: async ({ vault_id, ...body }, call) => need(await call("PATCH", "/vaults/:vaultId", { params: { vaultId: vault_id }, body })),
    },
    manage_sharing: {
      description: "Who a vault is shared with: list the shares, add a person by email (they're told), change their role (viewer, editor), or remove them. Adding someone, making them an editor, or removing them needs confirm: true, after asking the user. Owner only, except listing.",
      input: obj({
        vault_id: VAULT,
        action: { type: "string", enum: ["list", "add", "change", "remove"], description: "What to do." },
        share_id: str("The share's id, from list (change, remove)."),
        email: str("The person's email (add)."),
        role: { type: "string", enum: ["viewer", "editor"], description: "Their role (add, change)." },
        name: str("A name to show for them (add, change)."),
        confirm: CONFIRM,
      }, ["vault_id", "action"]),
      routes: [r("GET", "/vaults/:vaultId/shares"), r("POST", "/vaults/:vaultId/shares"), r("PATCH", "/vaults/:vaultId/shares/:shareId"), r("DELETE", "/vaults/:vaultId/shares/:shareId")],
      confirmFor: (a) => (a.action === "remove" ? "removing someone from a vault"
        : a.action === "add" ? "sharing a vault with someone"
        : a.action === "change" && a.role === "editor" ? "letting someone edit a vault" : null),
      run: async (a, call) => {
        const vaultId = a.vault_id;
        if (a.action === "list") return { shares: need(await call("GET", "/vaults/:vaultId/shares", { params: { vaultId } })) };
        if (a.action === "add") return need(await call("POST", "/vaults/:vaultId/shares", { params: { vaultId }, body: query({ email: a.email, role: a.role, name: a.name }) }));
        if (a.action !== "change" && a.action !== "remove") throw new ToolError("invalid_arguments", "action is list, add, change or remove");
        if (!a.share_id) throw new ToolError("invalid_arguments", "share_id is needed: list the shares first");
        if (a.action === "change") return need(await call("PATCH", "/vaults/:vaultId/shares/:shareId", { params: { vaultId, shareId: a.share_id }, body: query({ role: a.role, name: a.name }) }));
        return need(await call("DELETE", "/vaults/:vaultId/shares/:shareId", { params: { vaultId, shareId: a.share_id } }));
      },
    },
    search_papers: {
      description: "Search papers by words (q: every word, in title, abstract, venue, authors or keywords), author, year, tag or type, or list them. With vault_id, in that vault (paged by page). Without it, across every paper the key can read, with the vaults each is in (paged by cursor); a key limited to some vaults searches only those, and scope says so: tell the user when it's limited.",
      input: obj({
        vault_id: str("Search only this vault (from list_vaults). Leave out to search all papers."),
        q: str("Words to find. Leave out to list."),
        author: str("Part of an author's name, any case or order."),
        year: int("Publication year."),
        tag_id: str("Only papers with this tag (an id from list_tags, with vault_id)."),
        type: str("A publication type, e.g. article."),
        page: PAGE,
        cursor: str("The next page of an all-papers search: the next_cursor of the answer before."),
        per_page: int("How many per page, at most 50 (default 20)."),
      }),
      routes: [r("GET", "/vaults/:vaultId/search"), r("GET", "/search"), r("GET", "/vaults/:vaultId/items")],
      run: async (a, call) => {
        const perPage = Math.min(50, Math.max(1, Number(a.per_page) || 20));
        const filters = { q: a.q, author: a.author, year: a.year, tag: a.tag_id, type: a.type, per_page: perPage };
        if (a.vault_id) {
          const res = await call("GET", "/vaults/:vaultId/search", { params: { vaultId: a.vault_id }, query: query({ ...filters, page: a.page }) });
          const data = need(res);
          return { papers: (data ?? []).map(compactPaper), total: res.meta?.total ?? null, page: res.meta?.page ?? 1 };
        }
        const res = await call("GET", "/search", { query: query({ ...filters, cursor: a.cursor }) });
        const data = need(res);
        return { papers: (data ?? []).map((/** @type {any} */ p) => ({ ...compactPaper(p), copies: p.copies })), total: res.meta?.total ?? null, next_cursor: res.meta?.next_cursor ?? null, scope: res.meta?.scope ?? null };
      },
    },
    get_paper: {
      description: "Read one paper in full: all its metadata, the whole abstract, its tag ids, the user's notes, and whether it has a PDF. For its text, use pdf_outline then read_pdf.",
      input: obj({ vault_id: VAULT, item_id: ITEM }, ["vault_id", "item_id"]),
      run: async (a, call) => {
        const p = need(await call("GET", "/vaults/:vaultId/items/:itemId", { params: { vaultId: a.vault_id, itemId: a.item_id } }));
        return { ...p, bibkey: generateBibtexKey(p ?? {}), has_pdf: Boolean(p?.pdf_url || p?.drive_pdf_url) };
      },
    },
    add_papers: {
      description: "Add papers to a vault: as fields (papers), by DOI (dois), as BibTeX (bibtex) or by web address (urls). DOI and BibTeX imports skip papers the vault has already; papers given as fields are added as they are, so check with dry_run (or search_papers) first. tag_names tags what was added (a missing tag is created). dry_run (with papers) shows what would be added, skipped or matched, without writing.",
      input: obj({
        vault_id: VAULT,
        papers: { type: "array", maxItems: 50, description: "Papers as fields; title is required for each.", items: obj(sanitize({ type: "object", properties: paperFields }).properties, ["title"]) },
        dois: ids("DOIs to import", 25),
        bibtex: str("BibTeX entries to import"),
        urls: ids("Web addresses of papers to import", 10),
        tag_names: ids("Tags to put on every paper added, by name", 10),
        dry_run: bool("With papers: only show what would be added, skipped or matched."),
      }, ["vault_id"]),
      routes: [r("POST", "/vaults/:vaultId/items"), r("POST", "/vaults/:vaultId/items/import-preview"), r("POST", "/vaults/:vaultId/import/doi"), r("POST", "/vaults/:vaultId/import/bibtex"), r("POST", "/vaults/:vaultId/import/url"), r("POST", "/vaults/:vaultId/tags/apply")],
      run: async (a, call) => {
        const params = { vaultId: a.vault_id };
        if (a.dry_run) {
          if (!a.papers?.length) throw new ToolError("invalid_arguments", "dry_run works with papers");
          return need(await call("POST", "/vaults/:vaultId/items/import-preview", { params, body: { items: a.papers } }));
        }
        /** @type {string[]} */
        const added = [];
        const results = [];
        if (a.papers?.length) {
          const res = await call("POST", "/vaults/:vaultId/items", { params, body: { items: a.papers } });
          const data = need(res);
          for (const p of Array.isArray(data) ? data : data?.created ?? []) added.push(p.id);
          results.push({ papers: Array.isArray(data) ? data.length : data });
        }
        for (const doi of a.dois ?? []) {
          const res = await call("POST", "/vaults/:vaultId/import/doi", { params, body: { doi } });
          if (ok(res) && res.data?.id) added.push(res.data.id);
          results.push({ doi, ok: ok(res), ...(ok(res) ? {} : { error: res.error?.code, message: res.error?.message }) });
        }
        if (a.bibtex) {
          const res = await call("POST", "/vaults/:vaultId/import/bibtex", { params, body: { content: a.bibtex } });
          for (const p of res.data?.created ?? []) added.push(p.id);
          results.push({ bibtex: ok(res) ? res.data : { ok: false, error: res.error?.code } });
        }
        for (const url of a.urls ?? []) {
          const res = await call("POST", "/vaults/:vaultId/import/url", { params, body: { url } });
          if (ok(res) && res.data?.id) added.push(res.data.id);
          results.push({ url, ok: ok(res), ...(ok(res) ? {} : { error: res.error?.code }) });
        }
        const unique = [...new Set(added)];
        // Tag in batches of 50 (tags/apply's limit); a failed tagging is reported, never hiding what was added.
        /** @type {unknown[]} */
        const tagged = [];
        let tagError = null;
        if (a.tag_names?.length) {
          for (let k = 0; k < unique.length && !tagError; k += 50) {
            const res = await call("POST", "/vaults/:vaultId/tags/apply", { params, body: { item_ids: unique.slice(k, k + 50), add_names: a.tag_names } });
            if (ok(res)) tagged.push(res.data); else tagError = { error: res.error?.code ?? `http_${res.status}`, message: res.error?.message ?? "tagging failed" };
          }
        }
        return { added_ids: unique, results, ...(tagged.length ? { tagged: tagged.length === 1 ? tagged[0] : tagged } : {}), ...(tagError ? { tag_error: tagError } : {}) };
      },
    },
    update_paper: {
      description: "Change a paper's fields (title, authors, year, venue, DOI, abstract, notes and the rest), replace or append to its notes (append_note adds a dated line), or file it in a section or feature it (owner only). Use tag_papers for tags.",
      input: obj({
        vault_id: VAULT, item_id: ITEM,
        ...pick(sanitize({ type: "object", properties: paperFields }).properties, Object.keys(paperFields).filter((k) => k !== "tag_ids")),
        section_id: str("File it in this section (an id from list_sections); owner only."),
        featured: bool("Feature it on the vault's public page; owner only."),
        featured_note: str("A curator's note shown with it when featured."),
        append_note: str("Text to add at the end of its notes, keeping what's there."),
      }, ["vault_id", "item_id"]),
      routes: [r("PATCH", "/vaults/:vaultId/items/:itemId"), r("GET", "/vaults/:vaultId/items/:itemId")],
      run: async ({ vault_id, item_id, append_note, ...fields }, call) => {
        const params = { vaultId: vault_id, itemId: item_id };
        const body = { ...fields };
        if (append_note) {
          const current = need(await call("GET", "/vaults/:vaultId/items/:itemId", { params }));
          const day = new Date().toISOString().slice(0, 10);
          body.notes = [String(body.notes ?? current?.notes ?? "").trimEnd(), `${day}: ${append_note}`].filter(Boolean).join("\n\n");
        }
        return need(await call("PATCH", "/vaults/:vaultId/items/:itemId", { params, body }));
      },
    },
    set_paper_state: {
      description: "Star papers or set their reading status (unread, skimmed, read): some (item_ids) or all of a vault's papers (all: true).",
      input: obj({ vault_id: VAULT, item_ids: ids("The papers' ids", 500), all: bool("Every paper in the vault."), reading_state: { type: "string", enum: ["unread", "skimmed", "read"], description: "Reading status." }, important: bool("Starred.") }, ["vault_id"]),
      routes: [r("PATCH", "/vaults/:vaultId/items/state")],
      run: async ({ vault_id, ...body }, call) => need(await call("PATCH", "/vaults/:vaultId/items/state", { params: { vaultId: vault_id }, body })),
    },
    remove_papers: {
      description: "Remove papers from a vault for good (their tags, notes and links in it go too). Ask the user first, then send confirm: true. At most 50 at a time.",
      kind: "destructive",
      input: obj({ vault_id: VAULT, item_ids: ids("The papers' ids", 50), confirm: CONFIRM }, ["vault_id", "item_ids"]),
      routes: [r("DELETE", "/vaults/:vaultId/items/:itemId")],
      confirmFor: () => "removing papers",
      run: async (a, call) => {
        const removed = [], failed = [];
        for (const itemId of a.item_ids ?? []) {
          const res = await call("DELETE", "/vaults/:vaultId/items/:itemId", { params: { vaultId: a.vault_id, itemId } });
          if (ok(res)) removed.push(itemId); else failed.push({ id: itemId, error: res.error?.code });
        }
        return { removed, failed };
      },
    },
    vault_changes: {
      description: "Papers in a vault changed since a time (ISO 8601), oldest change first, paged: to catch up on what's new.",
      input: obj({ vault_id: VAULT, since: str("An ISO 8601 time, e.g. 2026-12-01T00:00:00Z."), page: PAGE }, ["vault_id", "since"]),
      routes: [r("GET", "/vaults/:vaultId/changes")],
      run: async (a, call) => {
        const res = await call("GET", "/vaults/:vaultId/changes", { params: { vaultId: a.vault_id }, query: query({ since: a.since, page: a.page, per_page: 50 }) });
        return { papers: (need(res) ?? []).map((/** @type {any} */ p) => ({ ...compactPaper(p), updated_at: p.updated_at })), total: res.meta?.total ?? null, page: a.page ?? 1 };
      },
    },
    export_vault: {
      description: "A vault's papers as BibTeX or JSON, for citing. Only small vaults come back in full; a large one answers with its size and a note to export it with the CLI or the web app.",
      input: obj({ vault_id: VAULT, format: { type: "string", enum: ["bibtex", "json"], description: "bibtex (default) or json." } }, ["vault_id"]),
      routes: [r("GET", "/vaults/:vaultId/export")],
      run: async (a, call) => {
        const format = a.format === "json" ? "json" : "bibtex";
        const res = await call("GET", "/vaults/:vaultId/export", { params: { vaultId: a.vault_id }, query: { format } });
        if (!ok(res)) need(res);
        const content = format === "json" && res.data ? JSON.stringify(res.data) : res.text;
        const entries = format === "bibtex" ? (content.match(/^@/gm) ?? []).length : (Array.isArray(res.data) ? res.data.length : null);
        if (content.length > 40_000) return { format, too_large: true, characters: content.length, entries, note: "too large to return here: export it with the CLI (refhub export) or the web app" };
        return { format, entries, content };
      },
    },
    list_tags: { description: "List a vault's tags: id, name and parent tag. Never assume a tag exists without listing them.", input: obj({ vault_id: VAULT }, ["vault_id"]),
      run: async (a, call) => ({ tags: (need(await call("GET", "/vaults/:vaultId/tags", { params: { vaultId: a.vault_id } })) ?? []).map((/** @type {any} */ t) => ({ id: t.id, name: t.name, parent_id: t.parent_id ?? null, color: t.color ?? null })) }) },
    tag_papers: {
      description: "Add tags to, or remove tags from, up to 50 papers in one go, all or nothing. Tags to add can be named (add_names): a name the vault lacks is created; tell the user about tags it made (created). Tags to remove by id or name.",
      input: obj({
        vault_id: VAULT, item_ids: ids("The papers' ids", 50),
        add_names: ids("Tags to add, by name (matched in any case)", 10), add: ids("Tags to add, by id", 10),
        remove: ids("Tags to remove, by id", 10), remove_names: ids("Tags to remove, by name", 10),
      }, ["vault_id", "item_ids"]),
      run: async (a, call) => {
        const params = { vaultId: a.vault_id };
        let remove = [...(a.remove ?? [])];
        if (a.remove_names?.length) {
          const tags = need(await call("GET", "/vaults/:vaultId/tags", { params })) ?? [];
          const byName = new Map(tags.map((/** @type {any} */ t) => [String(t.name).toLowerCase(), t.id]));
          remove = [...remove, ...a.remove_names.map((/** @type {string} */ n) => byName.get(n.toLowerCase())).filter(Boolean)];
        }
        return need(await call("POST", "/vaults/:vaultId/tags/apply", { params, body: { item_ids: a.item_ids, add: a.add ?? [], add_names: a.add_names ?? [], remove } }));
      },
    },
    manage_tags: {
      description: "Create, rename, recolour, move (under another tag) or delete a vault's tags. Deleting takes it off every paper: ask the user, then send confirm: true.",
      input: obj({
        vault_id: VAULT, action: { type: "string", enum: ["create", "update", "delete"], description: "What to do." },
        tag_id: str("The tag's id, from list_tags (update, delete)."), name: str("Its name (create, rename)."),
        color: str("A colour such as #6366f1."), parent_id: str("Put it under this tag (an id from list_tags)."), confirm: CONFIRM,
      }, ["vault_id", "action"]),
      routes: [r("POST", "/vaults/:vaultId/tags"), r("PATCH", "/vaults/:vaultId/tags/:tagId"), r("DELETE", "/vaults/:vaultId/tags/:tagId")],
      confirmFor: (a) => (a.action === "delete" ? "deleting a tag" : null),
      run: async (a, call) => {
        const vaultId = a.vault_id;
        const body = query({ name: a.name, color: a.color, parent_id: a.parent_id });
        if (a.action === "create") return need(await call("POST", "/vaults/:vaultId/tags", { params: { vaultId }, body }));
        if (a.action !== "update" && a.action !== "delete") throw new ToolError("invalid_arguments", "action is create, update or delete");
        if (!a.tag_id) throw new ToolError("invalid_arguments", "tag_id is needed: list_tags gives it");
        if (a.action === "update") return need(await call("PATCH", "/vaults/:vaultId/tags/:tagId", { params: { vaultId, tagId: a.tag_id }, body }));
        return need(await call("DELETE", "/vaults/:vaultId/tags/:tagId", { params: { vaultId, tagId: a.tag_id } }));
      },
    },
    list_sections: { description: "List a vault's curated sections in order: the groups of papers visitors see on its public page. A paper's section_id says which it's in.", input: obj({ vault_id: VAULT }, ["vault_id"]),
      run: async (a, call) => ({ sections: (need(await call("GET", "/vaults/:vaultId/sections", { params: { vaultId: a.vault_id } })) ?? []).map((/** @type {any} */ x) => ({ id: x.id, name: x.name, description: x.description ?? null, position: x.position ?? 0 })) }) },
    arrange_sections: {
      description: "Arrange a vault's sections in one go, all or nothing (owner only): sections in their new order, each new (no section_id) or kept (renamed when the name differs); item_ids files exactly those papers there, in order; sections left out keep their order after these. remove_section_ids deletes sections: ask the user first, then send confirm: true.",
      input: obj({
        vault_id: VAULT,
        sections: { type: "array", maxItems: 12, description: "Sections in their new order.", items: obj({ section_id: str("A section to keep (from list_sections); leave out to make one."), name: str("Its name."), description: str("A line about it."), item_ids: ids("Papers to file in it, in order", 300) }, ["name"]) },
        remove_section_ids: ids("Sections to delete (their papers leave them)", 12),
        confirm: CONFIRM,
      }, ["vault_id"]),
      routes: [r("POST", "/vaults/:vaultId/sections/arrange")],
      confirmFor: (a) => (a.remove_section_ids?.length ? "removing sections" : null),
      run: async ({ vault_id, confirm: _c, ...body }, call) => need(await call("POST", "/vaults/:vaultId/sections/arrange", { params: { vaultId: vault_id }, body })),
    },
    list_relations: { description: "List the links between a vault's papers: which cites, extends, builds on, contradicts, reviews or relates to which.", input: obj({ vault_id: VAULT }, ["vault_id"]),
      run: async (a, call) => ({ relations: (need(await call("GET", "/vaults/:vaultId/relations", { params: { vaultId: a.vault_id } })) ?? []).map((/** @type {any} */ x) => ({ id: x.id, from_id: x.publication_id, to_id: x.related_publication_id, type: x.relation_type })) }) },
    relate_papers: {
      description: `Link two papers in a vault (add: from publication_id to related_publication_id), change a link's type, or remove it (confirm: true, after asking). Types: ${RELATION_TYPES.join(", ")}.`,
      input: obj({
        vault_id: VAULT, action: { type: "string", enum: ["add", "change", "remove"], description: "What to do." },
        publication_id: str("The paper the link goes from."), related_publication_id: str("The paper it goes to."),
        relation_type: { type: "string", enum: [...RELATION_TYPES], description: "The kind of link." },
        relation_id: str("The link's id, from list_relations (change, remove)."), confirm: CONFIRM,
      }, ["vault_id", "action"]),
      routes: [r("POST", "/vaults/:vaultId/relations"), r("PATCH", "/vaults/:vaultId/relations/:relationId"), r("DELETE", "/vaults/:vaultId/relations/:relationId")],
      confirmFor: (a) => (a.action === "remove" ? "removing a link between papers" : null),
      run: async (a, call) => {
        const vaultId = a.vault_id;
        if (!["add", "change", "remove"].includes(a.action)) throw new ToolError("invalid_arguments", "action is add, change or remove");
        if (a.action === "add") return need(await call("POST", "/vaults/:vaultId/relations", { params: { vaultId }, body: query({ publication_id: a.publication_id, related_publication_id: a.related_publication_id, relation_type: a.relation_type }) }));
        if (!a.relation_id) throw new ToolError("invalid_arguments", "relation_id is needed: list_relations gives it");
        if (a.action === "change") return need(await call("PATCH", "/vaults/:vaultId/relations/:relationId", { params: { vaultId, relationId: a.relation_id }, body: query({ relation_type: a.relation_type }) }));
        return need(await call("DELETE", "/vaults/:vaultId/relations/:relationId", { params: { vaultId, relationId: a.relation_id } }));
      },
    },
    list_inbox: {
      description: "The user's inbox: papers captured (by the browser extension, a DOI, BibTeX or a title) and waiting to be put in a vault, paged.",
      input: obj({ page: PAGE }),
      routes: [r("GET", "/inbox")],
      run: async (a, call) => {
        const res = await call("GET", "/inbox", { query: query({ page: a.page, per_page: 50 }) });
        return { items: need(res), total: res.meta?.total ?? null, page: a.page ?? 1 };
      },
    },
    capture_to_inbox: {
      description: "Put a paper in the user's inbox, to file in a vault later: by DOI, BibTeX, or a title.",
      input: obj({ doi: str("Its DOI."), bibtex: str("A BibTeX entry."), title: str("Its title, when there's no DOI or BibTeX.") }),
      routes: [r("POST", "/inbox")],
      run: async (a, call) => {
        const body = a.doi ? { source_type: "doi", source_ref: a.doi } : a.bibtex ? { source_type: "bibtex", source_ref: a.bibtex } : a.title ? { source_type: "manual", parsed_fields: { title: a.title } } : null;
        if (!body) throw new ToolError("invalid_arguments", "give a doi, bibtex or title");
        return need(await call("POST", "/inbox", { body }));
      },
    },
    triage_inbox: {
      description: "Act on an inbox item: accept it into a vault (with tag ids), postpone it, or reject, merge (into the paper it duplicates) or delete it. Reject, merge and delete need confirm: true, after asking the user.",
      input: obj({
        item_id: str("The inbox item's id, from list_inbox."), action: { type: "string", enum: ["accept", "postpone", "reject", "merge", "delete"], description: "What to do." },
        vault_id: str("The vault to accept it into."), tag_ids: ids("Tags to give it there (ids from list_tags)", 10), confirm: CONFIRM,
      }, ["item_id", "action"]),
      routes: [r("POST", "/inbox/:itemId/accept"), r("POST", "/inbox/:itemId/postpone"), r("POST", "/inbox/:itemId/reject"), r("POST", "/inbox/:itemId/merge"), r("DELETE", "/inbox/:itemId")],
      confirmFor: (a) => (["reject", "merge", "delete"].includes(a.action) ? `${a.action === "delete" ? "deleting" : a.action === "merge" ? "merging" : "rejecting"} an inbox item` : null),
      run: async (a, call) => {
        const params = { itemId: a.item_id };
        if (!["accept", "postpone", "reject", "merge", "delete"].includes(a.action)) throw new ToolError("invalid_arguments", "action is accept, postpone, reject, merge or delete");
        if (a.action === "accept") return need(await call("POST", "/inbox/:itemId/accept", { params, body: { vault_id: a.vault_id, ...(a.tag_ids?.length ? { tag_ids: a.tag_ids } : {}) } }));
        if (a.action === "delete") return need(await call("DELETE", "/inbox/:itemId", { params }));
        return need(await call("POST", `/inbox/:itemId/${a.action}`, { params, body: {} }));
      },
    },
    find_papers: {
      description: "Search Semantic Scholar for papers outside the user's library, by topic or keywords. Results are suggestions, not papers the user has.",
      input: obj({ query: str("What to look for."), limit: int("How many, at most 25.") }, ["query"]),
      run: async (a, call) => {
        const data = need(await call("POST", "/semantic-scholar/search", { body: { query: a.query, limit: Math.min(25, Math.max(1, Number(a.limit) || 10)) } }));
        return { note: "not in the user's library", papers: (Array.isArray(data) ? data : data?.papers ?? []).map((/** @type {any} */ p) => ({ paper_id: p.paper_id ?? p.paperId ?? null, title: p.title, authors: firstAuthors(p.authors), year: p.year ?? null, venue: p.venue || null, doi: p.external_ids?.DOI || null, abstract: cut(p.abstract, 300) })) };
      },
    },
    lookup_paper: {
      description: "Look a paper up by DOI or title: its Semantic Scholar id (for paper_graph) and its metadata.",
      input: obj({ doi: str("Its DOI."), title: str("Its title.") }),
      routes: [r("POST", "/semantic-scholar/lookup"), r("POST", "/semantic-scholar/doi-metadata")],
      run: async (a, call) => {
        if (!a.doi && !a.title) throw new ToolError("invalid_arguments", "give a doi or a title");
        const found = need(await call("POST", "/semantic-scholar/lookup", { body: a.doi ? { doi: a.doi } : { title: a.title } }));
        const metadata = a.doi ? need(await call("POST", "/semantic-scholar/doi-metadata", { body: { doi: a.doi } })) : null;
        return { paper: found, ...(metadata ? { metadata } : {}) };
      },
    },
    paper_graph: {
      description: "Papers around one paper, from Semantic Scholar: recommendations (similar work), references (what it cites) or citations (what cites it). paper_id is a Semantic Scholar id (from lookup_paper or find_papers) or DOI:<doi>.",
      input: obj({ kind: { type: "string", enum: ["recommendations", "references", "citations"], description: "Which papers." }, paper_id: str("A Semantic Scholar id, or DOI:<doi>."), limit: int("How many, at most 25.") }, ["kind", "paper_id"]),
      routes: [r("POST", "/semantic-scholar/recommendations"), r("POST", "/semantic-scholar/references"), r("POST", "/semantic-scholar/citations")],
      run: async (a, call) => {
        if (!["recommendations", "references", "citations"].includes(a.kind)) throw new ToolError("invalid_arguments", "kind is recommendations, references or citations");
        const data = need(await call("POST", `/semantic-scholar/${a.kind}`, { body: { paper_id: a.paper_id, limit: Math.min(25, Math.max(1, Number(a.limit) || 10)) } }));
        return { kind: a.kind, papers: (Array.isArray(data) ? data : data?.papers ?? []).map((/** @type {any} */ p) => ({ paper_id: p.paper_id ?? null, title: p.title, authors: firstAuthors(p.authors), year: p.year ?? null, doi: p.external_ids?.DOI || p.doi || null })) };
      },
    },
    paper_references: {
      description: "The papers a vault paper cites (from Semantic Scholar, else its PDF's references), each with the user's vaults it's already in (in_vaults).",
      input: obj({ vault_id: VAULT, item_id: ITEM }, ["vault_id", "item_id"]),
      run: async (a, call) => need(await call("GET", "/vaults/:vaultId/items/:itemId/references", { params: { vaultId: a.vault_id, itemId: a.item_id } })),
    },
    pdf_outline: {
      description: "A paper's PDF outline: its sections (id, title, level, pages) and page count. Open it before read_pdf. It reads the user's own Drive copy, else the paper's PDF link; an error says why a PDF can't be read.",
      input: obj({ vault_id: VAULT, item_id: ITEM }, ["vault_id", "item_id"]),
      run: async (a, call) => need(await call("GET", "/vaults/:vaultId/items/:itemId/pdf/outline", { params: { vaultId: a.vault_id, itemId: a.item_id } })),
    },
    read_pdf: {
      description: "Read one section of a paper's PDF (section_id from pdf_outline) or a page range, as text with [p.N] markers. A long section comes in parts (next_part).",
      input: obj({ vault_id: VAULT, item_id: ITEM, section_id: str("A section id from pdf_outline, e.g. s4."), from_page: int("First page."), to_page: int("Last page."), part: int("Which part of a long section, from next_part.") }, ["vault_id", "item_id"]),
      run: async (a, call) => {
        const q = /** @type {Record<string, string>} */ ({});
        if (a.section_id) q.section = String(a.section_id);
        else if (a.from_page) q.pages = `${Math.max(1, Math.floor(Number(a.from_page)))}-${Math.max(1, Math.floor(Number(a.to_page ?? a.from_page)))}`;
        if (a.part && Number(a.part) > 1) q.part = String(Math.floor(Number(a.part)));
        return need(await call("GET", "/vaults/:vaultId/items/:itemId/pdf/text", { params: { vaultId: a.vault_id, itemId: a.item_id }, query: q }));
      },
    },
    attach_pdf: {
      description: "Store a paper's PDF from a web address in the user's Google Drive and link it to the paper (Drive must be linked in the web app). The remote server can't read local files.",
      input: obj({ vault_id: VAULT, item_id: ITEM, url: str("The PDF's web address.") }, ["vault_id", "item_id", "url"]),
      routes: [r("POST", "/vaults/:vaultId/items/:itemId/pdf")],
      run: async (a, call) => need(await call("POST", "/vaults/:vaultId/items/:itemId/pdf", { params: { vaultId: a.vault_id, itemId: a.item_id }, body: { source_url: a.url } })),
    },
    pdf_link: {
      description: "A link to download a paper's PDF (the user's own Drive copy), valid for one minute.",
      input: obj({ vault_id: VAULT, item_id: ITEM }, ["vault_id", "item_id"]),
      routes: [r("GET", "/vaults/:vaultId/items/:itemId/pdf/content")],
      run: async (a, call) => {
        const res = await call("GET", "/vaults/:vaultId/items/:itemId/pdf/content", { params: { vaultId: a.vault_id, itemId: a.item_id } });
        if (res.status === 302 && res.headers.location) return { url: res.headers.location, expires_in_seconds: 60 };
        return need(res);
      },
    },
    vault_activity: {
      description: "A vault's request log: what was done through API keys, when and with what result (owner only), paged.",
      input: obj({ vault_id: VAULT, since: str("From this ISO 8601 time."), until: str("Until this ISO 8601 time."), page: PAGE }, ["vault_id"]),
      routes: [r("GET", "/vaults/:vaultId/audit")],
      run: async (a, call) => {
        const res = await call("GET", "/vaults/:vaultId/audit", { params: { vaultId: a.vault_id }, query: query({ since: a.since, until: a.until, page: a.page, per_page: 50 }) });
        return { entries: need(res), total: res.meta?.total ?? null, page: a.page ?? 1 };
      },
    },
  };
}
