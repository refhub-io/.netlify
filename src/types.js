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
 * A table's insert shape: what an insert must and may set.
 * @template {keyof Database['public']['Tables']} T
 * @typedef {import('./generated/database.ts').TablesInsert<T>} Insert
 */

/**
 * A table's update shape: what an update may set.
 * @template {keyof Database['public']['Tables']} T
 * @typedef {import('./generated/database.ts').TablesUpdate<T>} Update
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
 *   | 'suggested_tag_ids' | 'duplicate_of_publication_id' | 'duplicate_of_vault_publication_id' | 'filed_publication_id' | 'filed_vault_publication_id' | 'sort_order' | 'created_at' | 'updated_at'>} InboxItem
 */

/**
 * A paper as the discovery routes return it, from Semantic Scholar or OpenAlex alike (refhub-cli's
 * SemanticScholarPaper).
 * @typedef {{
 *   paper_id: string | null;
 *   external_ids?: Record<string, string | undefined>;
 *   title?: string | null;
 *   abstract?: string | null;
 *   year?: number | null;
 *   venue?: string | null;
 *   url?: string | null;
 *   citation_count?: number | null;
 *   open_access_pdf_url?: string | null;
 *   authors?: { author_id: string | null; name: string | null }[];
 * }} ProviderPaper
 */

/**
 * A DOI's metadata from a provider, for creating a paper.
 * @typedef {{ title: string; authors: string[]; year?: number; journal?: string; volume?: string; issue?: string; pages?: string; doi: string; url: string; abstract?: string; type: string }} ProviderDoiMetadata
 */

/**
 * An error carrying the API's error code (`invalid_tag_ids`, a Postgres code…), and for the ones that
 * become responses, their status and details.
 * @typedef {Error & { code?: string; status?: number; details?: unknown }} CodedError
 */

/**
 * The request as the API's handler (src/handler.js) reads it: a Lambda-style event, built from the
 * web Request by functions/api-v1.js.
 * @typedef {{
 *   path?: string;
 *   httpMethod?: string;
 *   headers?: Record<string, string | undefined>;
 *   body?: string | null;
 *   isBase64Encoded?: boolean;
 *   queryStringParameters?: Record<string, string | undefined> | null;
 *   rawUrl?: string;
 * }} NetlifyEvent
 */

/**
 * What a route returns to Netlify.
 * @typedef {{ statusCode: number; headers?: Record<string, string>; body?: string; isBase64Encoded?: boolean }} NetlifyResponse
 */

/**
 * The request's id, timing and origin, from http.js's createRequestContext().
 * @typedef {{
 *   requestId: string;
 *   startedAt: number;
 *   path: string;
 *   method: string;
 *   ipAddress: string | null;
 *   userAgent: string | null;
 *   origin: string | null;
 * }} RequestContext
 */

/**
 * A caller authenticated with an API key: its owner, scopes, and the vaults it's limited to (null: all).
 * @typedef {{
 *   authType: 'api_key';
 *   keyId: string;
 *   userId: string;
 *   label: string | null;
 *   scopes: Set<string>;
 *   restrictedVaultIds: Set<string> | null;
 * }} ApiKeyPrincipal
 */

/**
 * A signed-in user calling a management route with their session token. Has every scope.
 * @typedef {{ authType: 'management_user'; userId: string; email: string | null; accessToken?: string; keyId?: undefined; restrictedVaultIds?: undefined }} ManagementPrincipal
 */

/** @typedef {ApiKeyPrincipal | ManagementPrincipal} Principal */

/** A vault permission, weakest to strongest. @typedef {'viewer' | 'editor' | 'owner'} VaultPermission */

/**
 * resolveVaultAccess()'s answer: the vault and the caller's permission, or why not.
 * @typedef {{ ok: true; vault: Vault; permission: VaultPermission }
 *   | { ok: false; status: number; code: 'vault_not_allowed' | 'vault_lookup_failed' | 'vault_not_found' | 'insufficient_vault_access' | 'vault_archived' }} VaultAccess
 */

export {};
