// Schemas for papers in a vault: the item, search, import, export, stats, changes and audit routes
// (refhub-io/.netlify#101). The paper fields mirror src/routes/utils.js's PUBLICATION_FIELDS
// (tests/route-schemas.test.js keeps them in step).
import { body, deleted, envelope, id, params, readOnly, stringOrNull, uuid, vaultIdParams } from "./common.js";

const text = { type: ["string", "null"], "x-error-code": "invalid_body" };
/** Free-text fields that are often numbers (volume 12, pages 45): either is taken, stored as text. */
const textOrNumber = { type: ["string", "number", "null"], "x-error-code": "invalid_body" };
const strings = { type: ["array", "null"], items: { type: "string" }, "x-error-code": "invalid_body" };

/** Every bibliographic field a paper can be written with. */
export const paperFields = {
  title: { type: "string", pattern: "\\S", "x-error-code": "invalid_body", description: "required when creating a paper" },
  authors: { ...strings, description: "one name per entry" },
  year: { type: ["integer", "null"], "x-error-code": "invalid_body" },
  journal: text,
  volume: textOrNumber,
  issue: textOrNumber,
  pages: textOrNumber,
  doi: text,
  url: text,
  abstract: text,
  pdf_url: text,
  bibtex_key: text,
  publication_type: { type: ["string", "null"], description: "a BibTeX entry type such as article or inproceedings; article when left out" },
  notes: text,
  booktitle: text,
  chapter: textOrNumber,
  edition: textOrNumber,
  editor: strings,
  howpublished: text,
  institution: text,
  number: textOrNumber,
  organization: text,
  publisher: text,
  school: text,
  series: text,
  type: text,
  eid: text,
  isbn: text,
  issn: text,
  keywords: strings,
  reading_state: { type: ["string", "null"], enum: ["unread", "skimmed", "read", null], "x-error-code": "invalid_body" },
  important: { type: ["boolean", "null"], "x-error-code": "invalid_body" },
};

const tagIds = { type: ["array", "null"], items: uuid, "x-error-code": "invalid_body", description: "tags of this vault to give the paper" };
/** What a response adds to a paper, which an update may send back unchanged. */
const PAPER_READ_ONLY = ["id", "vault_id", "original_publication_id", "created_by", "updated_by", "version", "created_at", "updated_at", "drive_pdf_url", "detached_at"];

/** The vault-curation fields: only the vault's owner may set them. */
const curationFields = {
  section_id: { anyOf: [uuid, { type: "null" }], "x-error-code": "invalid_body", description: "owner only: its section, or null" },
  section_position: { type: ["integer", "null"], "x-error-code": "invalid_body", description: "owner only" },
  featured: { type: ["boolean", "null"], "x-error-code": "invalid_body", description: "owner only" },
  featured_note: { type: ["string", "null"], description: "owner only" },
};

/** A paper to add: a title and any other fields, its tags and (owner only) its curation fields. */
const newPaper = body({
  ...paperFields,
  // A missing or blank title answers invalid_item, as the handler always has.
  title: { ...paperFields.title, "x-error-code": "invalid_item", description: "required" },
  tag_ids: tagIds,
  ...curationFields,
  ...readOnly(PAPER_READ_ONLY),
}, ["title"]);
/**
 * A paper to add or update by DOI or bibtex_key. Its title isn't checked here: upsert and its preview
 * report a paper without a usable title in their per-paper results and carry on with the rest.
 */
const upsertPaper = body({
  ...paperFields,
  title: { description: "papers without a usable title are reported per paper (errors / invalid), not refused" },
  tag_ids: tagIds,
  ...curationFields,
  ...readOnly(PAPER_READ_ONLY),
});

export const paper = {
  type: "object",
  properties: {
    id,
    vault_id: { anyOf: [id, { type: "null" }] },
    original_publication_id: { anyOf: [id, { type: "null" }] },
    ...Object.fromEntries(Object.keys(paperFields).map((name) => [name, {}])),
    tag_ids: { type: "array", items: id, description: "its tags in this vault" },
    drive_pdf_url: { ...stringOrNull, description: "your own Google Drive copy of its PDF, if you stored one" },
    created_by: { anyOf: [id, { type: "null" }] },
    updated_by: { anyOf: [id, { type: "null" }] },
    version: { type: ["integer", "null"] },
    detached_at: { ...stringOrNull, description: "when this copy stopped following its original" },
    section_id: { anyOf: [id, { type: "null" }] },
    section_position: { type: ["integer", "null"] },
    featured: { type: ["boolean", "null"] },
    featured_note: stringOrNull,
    created_at: stringOrNull,
    updated_at: stringOrNull,
  },
  // Every response with a paper completes it (completePapers): its tags and Drive link are always there.
  required: ["id", "tag_ids", "drive_pdf_url"],
};

const itemParams = params({ vaultId: "invalid_vault_id", itemId: "invalid_item_id" });
const items = (/** @type {object} */ item) => ({ type: "array", items: item, minItems: 1, "x-error-code": "invalid_body", description: "at most 50 papers by default (too_many_items beyond)" });

/** page and per_page (limit is a deprecated alias); a larger per_page is capped, not refused. */
const paging = {
  page: { type: "integer", minimum: 1, "x-error-code": "invalid_query", description: "from 1" },
  per_page: { type: "integer", minimum: 1, "x-error-code": "invalid_query", description: "papers per page; capped at the endpoint's maximum" },
  limit: { type: "integer", minimum: 1, "x-error-code": "invalid_query", deprecated: true, description: "use per_page" },
};
const searchQuery = {
  type: "object",
  properties: {
    q: { type: "string", description: "words in the title or abstract" },
    author: { type: "string", description: "part of an author's name, any case and word order: smith or \"john smith\" finds \"Smith, John\"" },
    year: { type: "integer", "x-error-code": "invalid_query" },
    doi: { type: "string", description: "a DOI; case and a doi.org or doi: prefix are ignored" },
    tag: { type: "string", description: "a tag id" },
    tag_id: { type: "string", deprecated: true, description: "use tag" },
    type: { type: "string", description: "a publication type" },
    sort: { type: "string", enum: ["created_at", "updated_at", "year", "title"], "x-error-code": "invalid_query" },
    order: { type: "string", enum: ["asc", "desc"], "x-error-code": "invalid_query" },
    ...paging,
  },
};
const paged = (/** @type {object} */ item) => envelope({ type: "array", items: item });

/** GET /vaults/:vaultId/items */
export const listItems = {
  summary: "List a vault's papers, a page at a time, with the same filters as search",
  input: { params: vaultIdParams, query: searchQuery },
  output: { 200: paged(paper) },
};

/** GET /vaults/:vaultId/search */
export const searchItems = {
  summary: "Search a vault's papers by words, author, year, DOI, tag or type",
  input: { params: vaultIdParams, query: searchQuery },
  output: { 200: paged(paper) },
};

/** GET /search */
const libraryEntry = {
  type: "object",
  properties: {
    id: { ...id, description: "the library paper's id, or a vault copy's when you can't read the library paper (or the key is limited to some vaults)" },
    is_library_record: { type: "boolean", description: "true when this is your own library paper, false when it is a vault copy" },
    ...Object.fromEntries(Object.keys(paperFields).map((name) => [name, {}])),
    created_at: stringOrNull,
    updated_at: stringOrNull,
    vaults: { type: "array", items: { type: "object", properties: { id, name: stringOrNull }, required: ["id"] }, description: "the vaults holding a copy" },
    copies: { type: "array", items: { type: "object", properties: { id, vault_id: { anyOf: [id, { type: "null" }] } }, required: ["id"] }, description: "each copy's item id and vault: use these with the vault routes" },
    tag_ids: { type: "array", items: id },
    relation_count: { type: "integer" },
  },
  required: ["id", "is_library_record", "vaults", "copies", "tag_ids", "relation_count"],
};
export const searchLibrary = {
  summary: "Search all papers you can read, across your library and vaults (a vault-limited key: only its vaults); a page at a time by cursor",
  input: {
    query: {
      type: "object",
      properties: {
        q: { type: "string", description: "words in the title, abstract, venue, authors or keywords: papers with every word" },
        author: searchQuery.properties.author,
        year: searchQuery.properties.year,
        doi: searchQuery.properties.doi,
        tag: searchQuery.properties.tag,
        type: searchQuery.properties.type,
        sort: { type: "string", enum: ["created_at", "year", "title"], "x-error-code": "invalid_query" },
        order: searchQuery.properties.order,
        per_page: { type: "integer", minimum: 1, "x-error-code": "invalid_query", description: "papers per page; capped at 100" },
        cursor: { type: "string", minLength: 1, "x-error-code": "invalid_query", description: "meta.next_cursor of the page before" },
      },
    },
  },
  output: {
    200: {
      type: "object",
      properties: {
        data: { type: "array", items: libraryEntry },
        meta: {
          type: "object",
          properties: {
            request_id: { type: "string" },
            total: { type: "integer" },
            per_page: { type: "integer" },
            next_cursor: { type: ["string", "null"], description: "pass as cursor for the next page; null on the last" },
            scope: {
              anyOf: [
                { type: "object", properties: { vaults: { const: "all" } }, required: ["vaults"] },
                { type: "object", properties: { vault_ids: { type: "array", items: id }, note: { type: "string" } }, required: ["vault_ids", "note"] },
              ],
              description: "what was searched: every vault, or only the key's vaults",
            },
          },
          required: ["request_id", "total", "per_page", "next_cursor", "scope"],
        },
      },
      required: ["data", "meta"],
    },
  },
};

/** GET /vaults/:vaultId/stats */
export const vaultStats = {
  summary: "Count a vault's papers, tags and relations",
  input: { params: vaultIdParams },
  output: { 200: envelope({ type: "object", properties: { vault_id: id, item_count: { type: "integer" }, tag_count: { type: "integer" }, relation_count: { type: "integer" } }, required: ["item_count"] }) },
};

/** GET /vaults/:vaultId/changes */
export const vaultChanges = {
  summary: "List a vault's papers changed since a time, oldest change first; up to 1,000 a page (meta.total says how many)",
  input: { params: vaultIdParams, query: { type: "object", properties: { since: { type: "string", minLength: 1, "x-error-code": "invalid_query", description: "an ISO-8601 time" }, ...paging }, required: ["since"] } },
  output: { 200: paged(paper) },
};

/** GET /vaults/:vaultId/items/:itemId */
export const getItem = {
  summary: "Read one paper",
  input: { params: itemParams },
  output: { 200: envelope(paper) },
};

/** DELETE /vaults/:vaultId/items/:itemId */
export const deleteItem = {
  summary: "Remove a paper from a vault",
  input: { params: itemParams },
  output: { 200: deleted },
};

/** POST /vaults/:vaultId/items */
export const addItems = {
  summary: "Add papers to a vault",
  input: { params: vaultIdParams, body: body({ items: items(newPaper) }, ["items"]) },
  output: { 201: envelope({ type: "array", items: paper }) },
};

/** PATCH /vaults/:vaultId/items/:itemId */
export const updateItem = {
  summary: "Change a paper's fields, tags, section or featured note",
  input: {
    params: itemParams,
    body: body({
      ...paperFields,
      tag_ids: { ...tagIds, description: "replaces the paper's tags" },
      ...curationFields,
      ...readOnly(PAPER_READ_ONLY),
    }),
  },
  output: { 200: envelope(paper) },
};

/** POST /vaults/:vaultId/items/upsert */
export const upsertItems = {
  summary: "Add papers, or update the ones already there (matched by DOI, then bibtex_key)",
  input: {
    params: vaultIdParams,
    body: body({
      items: items(upsertPaper),
      idempotency_key: { type: "string", description: "repeat a request safely: the same key answers with the first result" },
    }, ["items"]),
  },
  output: { 200: envelope({ type: "object", properties: { created: { type: "array" }, updated: { type: "array" }, errors: { type: "array" } }, required: ["created", "updated", "errors"] }) },
};

/** POST /vaults/:vaultId/items/import-preview */
export const importPreview = {
  summary: "Preview an upsert: which papers would be added or updated (writes nothing)",
  input: { params: vaultIdParams, body: body({ items: items(upsertPaper) }, ["items"]) },
  output: { 200: envelope({ type: "object", properties: { would_create: { type: "array" }, would_update: { type: "array" }, invalid: { type: "array" } }, required: ["would_create", "would_update", "invalid"] }) },
};

/** PATCH /vaults/:vaultId/items/state */
export const updateItemStates = {
  summary: "Star papers or set their reading status, for chosen papers or the whole vault",
  input: {
    params: vaultIdParams,
    body: {
      ...body({
        item_ids: { type: "array", items: { type: "string", minLength: 1 }, minItems: 1, maxItems: 500, "x-error-code": "invalid_body", description: "1 to 500 papers" },
        all: { const: true, "x-error-code": "invalid_body", description: "every paper in the vault" },
        reading_state: { type: "string", enum: ["unread", "skimmed", "read"], "x-error-code": "invalid_body" },
        important: { type: "boolean", "x-error-code": "invalid_body" },
      }),
      "x-error-code": "invalid_body",
      oneOf: [{ required: ["item_ids"] }, { required: ["all"] }],
      anyOf: [{ required: ["reading_state"] }, { required: ["important"] }],
    },
  },
  output: { 200: envelope({ type: "object" }) },
};

const importTagIds = { type: ["array", "null"], items: uuid, "x-error-code": "invalid_body", description: "tags of this vault to give the imported papers" };

/** POST /vaults/:vaultId/import/doi */
export const importDoi = {
  summary: "Import a paper from its DOI",
  input: { params: vaultIdParams, body: body({ doi: { type: "string", minLength: 1, "x-error-code": "invalid_body", description: "a DOI, or a doi.org link" }, tag_ids: importTagIds }, ["doi"]) },
  output: { 201: envelope(paper) },
};

/** POST /vaults/:vaultId/import/bibtex */
export const importBibtex = {
  summary: "Import papers from BibTeX (papers already in the vault are skipped)",
  input: {
    params: vaultIdParams,
    body: {
      ...body({
        content: { type: "string", minLength: 1, "x-error-code": "invalid_body", description: "the BibTeX text" },
        bibtex: { type: "string", minLength: 1, "x-error-code": "invalid_body", deprecated: true, description: "use content" },
        tag_ids: importTagIds,
      }),
      "x-error-code": "invalid_body",
      anyOf: [{ required: ["content"] }, { required: ["bibtex"] }],
    },
  },
  output: { 201: envelope({ type: "object", properties: { created: { type: "array" }, duplicates: { type: "array" }, errors: { type: "array" }, skipped_fields: {} }, required: ["created"] }) },
};

/** POST /vaults/:vaultId/import/url */
export const importUrl = {
  summary: "Add a paper from a URL (the page isn't fetched)",
  input: {
    params: vaultIdParams,
    body: body({
      url: { type: "string", minLength: 1, "x-error-code": "invalid_body" },
      title: { type: ["string", "null"], description: "the page's host name when left out" },
      tag_ids: importTagIds,
    }, ["url"]),
  },
  output: { 201: envelope(paper) },
};

/** GET /vaults/:vaultId/export */
export const exportVault = {
  summary: "Export a vault as JSON or BibTeX",
  input: { params: vaultIdParams, query: { type: "object", properties: { format: { type: "string", enum: ["json", "bibtex"], "x-error-code": "unsupported_format", description: "json when left out" } } } },
  output: { 200: { content: { "application/json": { schema: { type: "object" } }, "text/plain": { schema: { type: "string", description: "BibTeX" } } } } },
};

const auditEntry = {
  type: "object",
  properties: { id, api_key_id: { anyOf: [id, { type: "null" }] }, request_id: stringOrNull, method: { type: "string" }, path: { type: "string" }, response_status: { type: ["integer", "null"] }, vault_id: { anyOf: [id, { type: "null" }] }, ip_address: stringOrNull, user_agent: stringOrNull, duration_ms: { type: ["number", "null"] }, created_at: { type: "string" } },
  required: ["id"],
};
const auditQuery = {
  since: { type: "string", description: "an ISO-8601 time" },
  until: { type: "string", description: "an ISO-8601 time" },
  ...paging,
};

/** GET /vaults/:vaultId/audit */
export const vaultAudit = {
  summary: "List the API requests made against a vault",
  input: { params: vaultIdParams, query: { type: "object", properties: auditQuery } },
  output: { 200: paged(auditEntry) },
};

/** GET /audit */
export const globalAudit = {
  summary: "List the API requests made with your keys",
  input: {
    query: {
      type: "object",
      properties: {
        ...auditQuery,
        key_id: { ...uuid, "x-error-code": "invalid_query", description: "one API key" },
        vault_id: { type: "string", description: "one vault" },
        status: { type: "integer", "x-error-code": "invalid_query", description: "one response status" },
      },
    },
  },
  output: { 200: paged(auditEntry) },
};
