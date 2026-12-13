// @ts-check
/**
 * JSDoc types for the API (refhub-io/refhub.io#267), from refhub.io's generated database types:
 * src/generated/database.ts is a verbatim copy, kept in step by `npm run types:sync` and CI's
 * "Database types" job. Type-only: this module exports no values, and nothing imports it at run
 * time (JSDoc reads it with `import('./types.js')`).
 *
 * The records are what the API returns: database rows, picking the columns each *_SELECT names,
 * plus what the API adds. refhub-cli types the same records the same way (its src/types.ts).
 */

/** @typedef {import('./generated/database.ts').Database} Database */
/** @typedef {import('./generated/database.ts').Json} Json */
/**
 * @template {keyof Database['public']['Tables']} T
 * @typedef {import('./generated/database.ts').Tables<T>} Row
 */

/**
 * A Supabase client for the API's database: the service role, or a user-scoped client, which
 * auth.js marks with `actsAsUser` (refhub-io/.netlify#49).
 * @typedef {import('@supabase/supabase-js').SupabaseClient<Database> & { actsAsUser?: boolean }} Supabase
 */

/**
 * The bibliographic columns (PUBLICATION_FIELDS in routes/utils.js).
 * @typedef {'title' | 'authors' | 'year' | 'journal' | 'volume' | 'issue' | 'pages' | 'doi' | 'url' | 'abstract'
 *   | 'pdf_url' | 'bibtex_key' | 'publication_type' | 'notes' | 'booktitle' | 'chapter' | 'edition' | 'editor'
 *   | 'howpublished' | 'institution' | 'number' | 'organization' | 'publisher' | 'school' | 'series' | 'type'
 *   | 'eid' | 'isbn' | 'issn' | 'keywords' | 'reading_state' | 'important'} PaperColumn
 */

/**
 * A paper's bibliographic fields, as the API takes them in a request body.
 * @typedef {Partial<Pick<Row<'vault_publications'>, PaperColumn>>} PaperFields
 */

/**
 * VAULT_SELECT, plus the paper count the list adds.
 * @typedef {Pick<Row<'vaults'>, 'id' | 'user_id' | 'name' | 'description' | 'color' | 'public_slug' | 'category'
 *   | 'abstract' | 'created_at' | 'updated_at' | 'visibility' | 'archived_at'> & { item_count?: number }} Vault
 */

/**
 * A vault's paper: VAULT_PUBLICATION_SELECT, plus its tag ids and, where the API attaches it, the
 * caller's own Drive PDF link (attachDrivePdfUrls).
 * @typedef {Pick<Row<'vault_publications'>, 'id' | 'vault_id' | 'original_publication_id' | 'created_by' | 'version'
 *   | 'created_at' | 'updated_at' | 'section_id' | 'section_position' | 'featured' | 'featured_note' | PaperColumn>
 *   & { tag_ids?: string[]; drive_pdf_url?: string | null }} Item
 */

/** SECTION_SELECT. @typedef {Pick<Row<'vault_sections'>, 'id' | 'vault_id' | 'name' | 'description' | 'position' | 'created_at' | 'updated_at'>} Section */

/** TAG_SELECT. @typedef {Pick<Row<'tags'>, 'id' | 'name' | 'color' | 'parent_id' | 'depth' | 'created_at'>} Tag */

/** RELATION_SELECT. @typedef {Pick<Row<'publication_relations'>, 'id' | 'publication_id' | 'related_publication_id' | 'relation_type' | 'created_at' | 'created_by'>} Relation */

/**
 * INBOX_ITEM_SELECT.
 * @typedef {Pick<Row<'inbox_items'>, 'id' | 'status' | 'source_type' | 'source_ref' | 'parsed_fields' | 'suggested_vault_id'
 *   | 'suggested_tag_ids' | 'duplicate_of_publication_id' | 'filed_publication_id' | 'sort_order' | 'created_at' | 'updated_at'>} InboxItem
 */

/** An Error carrying the API's error code (`invalid_tag_ids`, a Postgres code…). @typedef {Error & { code?: string }} CodedError */

export {};
