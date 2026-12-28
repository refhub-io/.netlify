// The API's routes: one table for signed-in session routes and one for API-key routes, matched in
// order. Each route declares the scope it needs, which the router checks before running the
// route, or `scope: null` with the reason it needs none (tests/route-table.test.js enforces it).
//
// Each API-key route also says how it queries the database (#49): `rls: true` queries as the key's
// owner, so RLS decides what it may read and write, as for the web app; `serviceRole: "<why>"`
// keeps the service role, with the reason. Session routes (API keys, provider keys, Google Drive
// linking) all use the service role, scoped to the signed-in user in their handlers.
import { handleExpand } from "./routes/expand.js";
import * as expandSchemas from "./schemas/expand.js";
import { handleApproveProposal, handleApproveProposals, handleRejectProposal } from "./routes/bibbi-proposals.js";
import { handleUpdateItemStates } from "./routes/items-state.js";
import { API_SCOPES, requireScope } from "./auth.js";
import { getUserSupabase } from "./userJwt.js";
import { errorResponse, json } from "./http.js";
import { validateRequest } from "./schemas/validate.js";
import * as tagSchemas from "./schemas/tags.js";
import * as sectionSchemas from "./schemas/sections.js";
import * as relationSchemas from "./schemas/relations.js";
import * as vaultSchemas from "./schemas/vaults.js";
import * as paperSchemas from "./schemas/papers.js";
import * as inboxSchemas from "./schemas/inbox.js";
import * as pdfSchemas from "./schemas/pdf.js";
import * as accountSchemas from "./schemas/account.js";
import * as bibbiSchemas from "./schemas/bibbi.js";
import * as oauthSchemas from "./schemas/oauth.js";
import { approveRequest, consentRequest, denyRequest } from "./oauth/server.js";
import { DISCOVERY_SCHEMAS } from "./schemas/discovery.js";
import { handleListGlobalAudit, handleListVaultAudit } from "./routes/audit.js";
import { handleExportVault } from "./routes/export.js";
import { handleDeleteProviderKey, handleListProviderKeys, handleSetProviderKey } from "./routes/provider-keys.js";
import { handleDisconnectGoogleDrive, handleEnsureGoogleDriveFolder, handleExtensionGoogleDriveStatus, handleGetGoogleDriveStatus, handleStartGoogleDriveLink } from "./routes/google-drive.js";
import { handleImportBibtex, handleImportDoi, handleImportUrl } from "./routes/import.js";
import { handleAcceptInboxItem, handleCreateInboxItem, handleDeleteInboxItem, handleListInboxItems, handleMergeInboxItem, handlePostponeInboxItem, handleRejectInboxItem } from "./routes/inbox.js";
import { handleAddItems, handleBulkUpsertItems, handleDeleteItem, handleGetItem, handleImportPreview, handleUpdateItem } from "./routes/items.js";
import { handleCreateApiKey, handleDeleteApiKey, handleListApiKeys, handleRevokeApiKey, handleUpdateApiKey } from "./routes/keys.js";
import { handleCompletePdfDriveUpload, handleCompletePublicationPdfDriveUpload, handleCreatePdfDriveSession, handleCreatePublicationPdfDriveSession, handleGetItemPdfContent, handlePdfMetadataRoute, handleUploadItemPdf } from "./routes/pdf.js";
import { handleCreateRelation, handleDeleteRelation, handleListRelations, handleUpdateRelation } from "./routes/relations.js";
import { handleGetVaultChanges, handleGetVaultStats, handleSearchItems } from "./routes/search.js";
import { handleSearchLibrary } from "./routes/library-search.js";
import { handleArrangeSections, handleCreateSection, handleDeleteSection, handleListSections, handleUpdateSection } from "./routes/sections.js";
import { handleSemanticScholarRoute } from "./routes/semantic-scholar.js";
import { handleGetBibbiSettings, handleListBibbiModels, handlePutBibbiSettings } from "./routes/bibbi-settings.js";
import { handleRunToolCall } from "./routes/bibbi-tool-calls.js";
import { handlePaperReferences, handlePdfOutline, handlePdfText } from "./routes/pdf-reading.js";
import { handleCreateConversation, handleDeleteConversation, handleExportConversation, handleGetConversation, handleListConversations, handleRenameConversation } from "./routes/bibbi-conversations.js";
import { handleApplyTags, handleAttachTags, handleCreateTag, handleDeleteTag, handleDetachTags, handleListTags, handleUpdateTag } from "./routes/tags.js";
import { handleArchiveVault, handleCreateVault, handleCreateVaultShare, handleDeleteVault, handleDeleteVaultShare, handleListVaultShares, handleListVaults, handleReadVault, handleUpdateVault, handleUpdateVaultShare, handleUpdateVaultVisibility } from "./routes/vaults.js";

/**
 * What a route's handler is given: the matched path's `:name` parameters among them.
 * @typedef {{
 *   supabase: import('./types.js').Supabase;
 *   principal: import('./types.js').Principal;
 *   context: import('./types.js').RequestContext;
 *   event: import('./types.js').NetlifyEvent;
 *   params: Record<string, string>;
 * }} RouteArgs
 */
/**
 * One route. `scope: null` needs `scopeExempt`, the reason; an API-key route has `rls: true` or a
 * `serviceRole` reason (tests/route-table.test.js enforces both). `deprecated` marks a route that's
 * going away: it's still served until `removal`, and the route list (src/routeList.js) shows it so
 * clients' drift checks warn first. `summary` says in one line what the route does. `input` and
 * `output` are the route's JSON Schemas (#101): what it
 * accepts (path parameters, query, JSON body) and returns, by status; they make the OpenAPI
 * description (src/openapi.js). With `enforce: true` the router checks the input before the handler. A POST/PUT/PATCH
 * route that takes no JSON body says so in `noBody` (tests/route-schemas.test.js).
 * @typedef {{
 *   method: string;
 *   path: string;
 *   scope: string | null;
 *   scopeExempt?: string;
 *   rls?: boolean;
 *   serviceRole?: string;
 *   deprecated?: { since: string; removal: string; replacement?: string };
 *   summary?: string;
 *   input?: { params?: object; query?: object; body?: object };
 *   output?: Record<string, object>;
 *   enforce?: boolean;
 *   noBody?: string;
 *   run: (args: RouteArgs) => Promise<import('./types.js').NetlifyResponse>;
 * }} Route
 */
/** @typedef {{ route: Route; params: Record<string, string> }} RouteMatch */

/** The discovery routes under /semantic-scholar/ (related and cited-by are aliases). */
const DISCOVERY_ROUTES = ["recommendations", "related", "references", "citations", "cited-by", "lookup", "doi-metadata", "search"];

/**
 * The OAuth server's { status, body } as an API response: data gets the usual meta, an error the
 * usual error envelope.
 * @param {{ status: number; body: any }} out
 * @param {import('./types.js').RequestContext} context
 */
function oauthReply(out, context) {
  if (out.body?.error) return errorResponse(out.status, out.body.error.code, out.body.error.message, context.requestId, out.body.error.details);
  return json(out.status, { ...out.body, meta: { request_id: context.requestId } });
}

/**
 * Cascading citation expansion: for an API key, and for a signed-in session, which the web app uses.
 * Either way it queries as the user (`rls: true`), and only the vault's owner gets an answer.
 * @type {Route}
 */
const EXPAND_ROUTE = { method: "POST", path: "/vaults/:vaultId/expand", enforce: true, ...expandSchemas.expand, scope: API_SCOPES.READ, rls: true,
  run: ({ supabase, principal, context, event, params }) => handleExpand(context, event, principal, supabase, params.vaultId) };

/** @type {Route[]} */
export const SESSION_ROUTES = [
  EXPAND_ROUTE,
  // Discovery, for a signed-in session (refhub.io#268): the same routes and handlers as for API keys
  // below, which the web app uses. The legacy root routes (/lookup, /search, …) went in 3.0.0.
  ...DISCOVERY_ROUTES.map((name) => /** @type {Route} */ ({
    method: "POST", path: `/semantic-scholar/${name}`, enforce: true, ...DISCOVERY_SCHEMAS[/** @type {keyof typeof DISCOVERY_SCHEMAS} */ (name)], scope: API_SCOPES.READ,
    run: ({ supabase, principal, context, event }) => handleSemanticScholarRoute(context, event, principal, supabase, name),
  })),
  // The consent page for chat apps (refhub's OAuth server): a signed-in user approves or denies.
  { method: "GET", path: "/oauth/requests/:requestId", enforce: true, ...oauthSchemas.getOAuthRequest, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: async ({ supabase, context, params }) => oauthReply(await consentRequest(supabase, params.requestId), context) },
  { method: "POST", path: "/oauth/requests/:requestId/approve", enforce: true, ...oauthSchemas.approveOAuthRequest, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: async ({ supabase, principal, context, params, event }) => oauthReply(await approveRequest(supabase, principal, params.requestId, JSON.parse(event.body || "{}")), context) },
  { method: "POST", path: "/oauth/requests/:requestId/deny", enforce: true, ...oauthSchemas.denyOAuthRequest, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: async ({ supabase, principal, context, params }) => oauthReply(await denyRequest(supabase, principal, params.requestId), context) },
  { method: "GET", path: "/keys", enforce: true, ...accountSchemas.listApiKeys, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context }) => handleListApiKeys(supabase, principal, context) },
  { method: "POST", path: "/keys", enforce: true, ...accountSchemas.createApiKey, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, event }) => handleCreateApiKey(supabase, principal, context, event) },
  { method: "PATCH", path: "/keys/:keyId", enforce: true, ...accountSchemas.updateApiKey, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, params, event }) => handleUpdateApiKey(supabase, principal, context, params.keyId, event) },
  { method: "DELETE", path: "/keys/:keyId", enforce: true, ...accountSchemas.deleteApiKey, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, params }) => handleDeleteApiKey(supabase, principal, context, params.keyId) },
  { method: "POST", path: "/keys/:keyId/revoke", enforce: true, ...accountSchemas.revokeApiKey, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, params }) => handleRevokeApiKey(supabase, principal, context, params.keyId) },
  { method: "GET", path: "/provider-keys", enforce: true, ...accountSchemas.listProviderKeys, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context }) => handleListProviderKeys(supabase, principal, context) },
  { method: "POST", path: "/provider-keys/:provider", enforce: true, ...accountSchemas.setProviderKey, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, event, params }) => handleSetProviderKey(supabase, principal, context, params.provider, event) },
  { method: "DELETE", path: "/provider-keys/:provider", enforce: true, ...accountSchemas.deleteProviderKey, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, params }) => handleDeleteProviderKey(supabase, principal, context, params.provider) },
  { method: "GET", path: "/google-drive", enforce: true, ...pdfSchemas.driveStatusRoute, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context }) => handleGetGoogleDriveStatus(supabase, principal, context) },
  { method: "POST", path: "/google-drive/connect", enforce: true, ...pdfSchemas.driveConnect, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ principal, context, event }) => handleStartGoogleDriveLink(principal, context, event) },
  { method: "POST", path: "/google-drive/folder", enforce: true, ...pdfSchemas.driveFolder, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context }) => handleEnsureGoogleDriveFolder(supabase, principal, context) },
  { method: "DELETE", path: "/google-drive", enforce: true, ...pdfSchemas.driveDisconnect, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context }) => handleDisconnectGoogleDrive(supabase, principal, context) },
  { method: "POST", path: "/google-drive/vaults/:vaultId/items/:itemId/pdf", enforce: true, ...pdfSchemas.uploadItemPdf, scope: API_SCOPES.WRITE,
    run: ({ supabase, principal, context, event, params }) => handleUploadItemPdf(supabase, principal, context, event, params.vaultId, params.itemId) },
  { method: "POST", path: "/google-drive/vaults/:vaultId/items/:itemId/pdf/session", enforce: true, ...pdfSchemas.createPdfSession, scope: API_SCOPES.WRITE,
    run: ({ supabase, principal, context, params }) => handleCreatePdfDriveSession(supabase, principal, context, params.vaultId, params.itemId) },
  { method: "POST", path: "/google-drive/vaults/:vaultId/items/:itemId/pdf/complete", enforce: true, ...pdfSchemas.completePdfUpload, scope: API_SCOPES.WRITE,
    run: ({ supabase, principal, context, event, params }) => handleCompletePdfDriveUpload(supabase, principal, context, event, params.vaultId, params.itemId) },
  { method: "POST", path: "/publications/:publicationId/pdf/session", enforce: true, ...pdfSchemas.createPublicationPdfSession, scope: API_SCOPES.WRITE,
    run: ({ supabase, principal, context, params }) => handleCreatePublicationPdfDriveSession(supabase, principal, context, params.publicationId) },
  { method: "POST", path: "/publications/:publicationId/pdf/complete", enforce: true, ...pdfSchemas.completePublicationPdfUpload, scope: API_SCOPES.WRITE,
    run: ({ supabase, principal, context, event, params }) => handleCompletePublicationPdfDriveUpload(supabase, principal, context, event, params.publicationId) },
  { method: "GET", path: "/audit", enforce: true, ...paperSchemas.globalAudit, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, event }) => handleListGlobalAudit(supabase, principal, context, event) },
  // bibbi, refhub's research assistant (refhub.io#447): settings, conversations and tool calls. The
  // streaming relay itself is functions/bibbi-turn.mjs.
  { method: "GET", path: "/bibbi/settings", enforce: true, ...bibbiSchemas.getSettings, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context }) => handleGetBibbiSettings(supabase, principal, context) },
  { method: "PUT", path: "/bibbi/settings", enforce: true, ...bibbiSchemas.putSettings, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, event }) => handlePutBibbiSettings(supabase, principal, context, event) },
  { method: "GET", path: "/bibbi/models", enforce: true, ...bibbiSchemas.listModels, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, event }) => handleListBibbiModels(supabase, principal, context, event) },
  { method: "GET", path: "/bibbi/conversations", enforce: true, ...bibbiSchemas.listConversations, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context }) => handleListConversations(supabase, principal, context) },
  { method: "POST", path: "/bibbi/conversations", enforce: true, ...bibbiSchemas.createConversation, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, event }) => handleCreateConversation(supabase, principal, context, event) },
  { method: "GET", path: "/bibbi/conversations/:conversationId", enforce: true, ...bibbiSchemas.getConversation, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, params }) => handleGetConversation(supabase, principal, context, params.conversationId) },
  { method: "PATCH", path: "/bibbi/conversations/:conversationId", enforce: true, ...bibbiSchemas.renameConversation, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, params, event }) => handleRenameConversation(supabase, principal, context, params.conversationId, event) },
  { method: "DELETE", path: "/bibbi/conversations/:conversationId", enforce: true, ...bibbiSchemas.deleteConversation, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, params }) => handleDeleteConversation(supabase, principal, context, params.conversationId) },
  { method: "GET", path: "/bibbi/conversations/:conversationId/export", enforce: true, ...bibbiSchemas.exportConversation, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, event, params }) => handleExportConversation(supabase, principal, context, params.conversationId, event) },
  { method: "POST", path: "/bibbi/proposals/:proposalId/approve", enforce: true, ...bibbiSchemas.approveProposal, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, params }) => handleApproveProposal(supabase, principal, context, params.proposalId) },
  { method: "POST", path: "/bibbi/proposals/:proposalId/reject", enforce: true, ...bibbiSchemas.rejectProposal, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, params }) => handleRejectProposal(supabase, principal, context, params.proposalId) },
  { method: "POST", path: "/bibbi/conversations/:conversationId/proposals/approve", enforce: true, ...bibbiSchemas.approveProposals, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, event, params }) => handleApproveProposals(supabase, principal, context, params.conversationId, event) },
  { method: "POST", path: "/bibbi/conversations/:conversationId/tool-calls/:callId", enforce: true, ...bibbiSchemas.runToolCall, scope: null, scopeExempt: "session only: a signed-in user isn't limited by scopes",
    run: ({ supabase, principal, context, params }) => handleRunToolCall(supabase, principal, context, params.conversationId, params.callId) },
];

/** @type {Route[]} */
export const API_KEY_ROUTES = [
  { method: "POST", path: "/semantic-scholar/recommendations", enforce: true, ...DISCOVERY_SCHEMAS["recommendations"], serviceRole: "external lookups: the only tables involved, the per-user rate limit and users' own provider keys, are readable by the service role alone", scope: API_SCOPES.READ,
    run: ({ supabase, principal, context, event }) => handleSemanticScholarRoute(context, event, principal, supabase, "recommendations") },
  { method: "POST", path: "/semantic-scholar/related", enforce: true, ...DISCOVERY_SCHEMAS["related"], serviceRole: "external lookups: the only tables involved, the per-user rate limit and users' own provider keys, are readable by the service role alone", scope: API_SCOPES.READ,
    run: ({ supabase, principal, context, event }) => handleSemanticScholarRoute(context, event, principal, supabase, "related") },
  { method: "POST", path: "/semantic-scholar/references", enforce: true, ...DISCOVERY_SCHEMAS["references"], serviceRole: "external lookups: the only tables involved, the per-user rate limit and users' own provider keys, are readable by the service role alone", scope: API_SCOPES.READ,
    run: ({ supabase, principal, context, event }) => handleSemanticScholarRoute(context, event, principal, supabase, "references") },
  { method: "POST", path: "/semantic-scholar/citations", enforce: true, ...DISCOVERY_SCHEMAS["citations"], serviceRole: "external lookups: the only tables involved, the per-user rate limit and users' own provider keys, are readable by the service role alone", scope: API_SCOPES.READ,
    run: ({ supabase, principal, context, event }) => handleSemanticScholarRoute(context, event, principal, supabase, "citations") },
  { method: "POST", path: "/semantic-scholar/cited-by", enforce: true, ...DISCOVERY_SCHEMAS["cited-by"], serviceRole: "external lookups: the only tables involved, the per-user rate limit and users' own provider keys, are readable by the service role alone", scope: API_SCOPES.READ,
    run: ({ supabase, principal, context, event }) => handleSemanticScholarRoute(context, event, principal, supabase, "cited-by") },
  { method: "POST", path: "/semantic-scholar/lookup", enforce: true, ...DISCOVERY_SCHEMAS["lookup"], serviceRole: "external lookups: the only tables involved, the per-user rate limit and users' own provider keys, are readable by the service role alone", scope: API_SCOPES.READ,
    run: ({ supabase, principal, context, event }) => handleSemanticScholarRoute(context, event, principal, supabase, "lookup") },
  { method: "POST", path: "/semantic-scholar/doi-metadata", enforce: true, ...DISCOVERY_SCHEMAS["doi-metadata"], serviceRole: "external lookups: the only tables involved, the per-user rate limit and users' own provider keys, are readable by the service role alone", scope: API_SCOPES.READ,
    run: ({ supabase, principal, context, event }) => handleSemanticScholarRoute(context, event, principal, supabase, "doi-metadata") },
  { method: "POST", path: "/semantic-scholar/search", enforce: true, ...DISCOVERY_SCHEMAS["search"], serviceRole: "external lookups: the only tables involved, the per-user rate limit and users' own provider keys, are readable by the service role alone", scope: API_SCOPES.READ,
    run: ({ supabase, principal, context, event }) => handleSemanticScholarRoute(context, event, principal, supabase, "search") },
  { method: "GET", path: "/vaults", enforce: true, ...vaultSchemas.listVaults, scope: API_SCOPES.READ, rls: true,
    run: ({ supabase, principal, context }) => handleListVaults(supabase, principal, context) },
  { method: "POST", path: "/vaults", enforce: true, ...vaultSchemas.createVault, scope: API_SCOPES.ADMIN, rls: true,
    run: ({ supabase, principal, context, event }) => handleCreateVault(supabase, principal, context, event) },
  { method: "GET", path: "/vaults/:vaultId", enforce: true, ...vaultSchemas.readVault, scope: API_SCOPES.READ, rls: true,
    run: ({ supabase, principal, context, params }) => handleReadVault(supabase, principal, context, params.vaultId) },
  { method: "PATCH", path: "/vaults/:vaultId", enforce: true, ...vaultSchemas.updateVault, scope: API_SCOPES.ADMIN, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleUpdateVault(supabase, principal, context, params.vaultId, event) },
  { method: "DELETE", path: "/vaults/:vaultId", enforce: true, ...vaultSchemas.deleteVault, scope: API_SCOPES.ADMIN, rls: true,
    run: ({ supabase, principal, context, params }) => handleDeleteVault(supabase, principal, context, params.vaultId) },
  { method: "POST", path: "/vaults/:vaultId/archive", enforce: true, ...vaultSchemas.archiveVault, scope: API_SCOPES.ADMIN, rls: true,
    run: ({ supabase, principal, context, params }) => handleArchiveVault(supabase, principal, context, params.vaultId) },
  { method: "PATCH", path: "/vaults/:vaultId/visibility", enforce: true, ...vaultSchemas.updateVisibility, scope: API_SCOPES.ADMIN, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleUpdateVaultVisibility(supabase, principal, context, params.vaultId, event) },
  { method: "GET", path: "/vaults/:vaultId/shares", enforce: true, ...vaultSchemas.listShares, scope: API_SCOPES.READ, rls: true,
    run: ({ supabase, principal, context, params }) => handleListVaultShares(supabase, principal, context, params.vaultId) },
  { method: "POST", path: "/vaults/:vaultId/shares", enforce: true, ...vaultSchemas.createShare, scope: API_SCOPES.ADMIN, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleCreateVaultShare(supabase, principal, context, params.vaultId, event) },
  { method: "PATCH", path: "/vaults/:vaultId/shares/:shareId", enforce: true, ...vaultSchemas.updateShare, scope: API_SCOPES.ADMIN, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleUpdateVaultShare(supabase, principal, context, params.vaultId, params.shareId, event) },
  { method: "DELETE", path: "/vaults/:vaultId/shares/:shareId", enforce: true, ...vaultSchemas.deleteShare, scope: API_SCOPES.ADMIN, rls: true,
    run: ({ supabase, principal, context, params }) => handleDeleteVaultShare(supabase, principal, context, params.vaultId, params.shareId) },
  { method: "GET", path: "/vaults/:vaultId/tags", enforce: true, ...tagSchemas.listTags, scope: API_SCOPES.READ, rls: true,
    run: ({ supabase, principal, context, params }) => handleListTags(supabase, principal, context, params.vaultId) },
  { method: "POST", path: "/vaults/:vaultId/tags", enforce: true, ...tagSchemas.createTag, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleCreateTag(supabase, principal, context, params.vaultId, event) },
  { method: "POST", path: "/vaults/:vaultId/tags/attach", enforce: true, ...tagSchemas.attachTags, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleAttachTags(supabase, principal, context, params.vaultId, event) },
  { method: "POST", path: "/vaults/:vaultId/tags/detach", enforce: true, ...tagSchemas.detachTags, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleDetachTags(supabase, principal, context, params.vaultId, event) },
  { method: "POST", path: "/vaults/:vaultId/tags/apply", enforce: true, ...tagSchemas.applyTags, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleApplyTags(supabase, principal, context, params.vaultId, event) },
  { method: "PATCH", path: "/vaults/:vaultId/tags/:tagId", enforce: true, ...tagSchemas.updateTag, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleUpdateTag(supabase, principal, context, params.vaultId, params.tagId, event) },
  { method: "DELETE", path: "/vaults/:vaultId/tags/:tagId", enforce: true, ...tagSchemas.deleteTag, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, params }) => handleDeleteTag(supabase, principal, context, params.vaultId, params.tagId) },
  { method: "GET", path: "/vaults/:vaultId/sections", enforce: true, ...sectionSchemas.listSections, scope: API_SCOPES.READ, rls: true,
    run: ({ supabase, principal, context, params }) => handleListSections(supabase, principal, context, params.vaultId) },
  { method: "POST", path: "/vaults/:vaultId/sections", enforce: true, ...sectionSchemas.createSection, scope: API_SCOPES.ADMIN, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleCreateSection(supabase, principal, context, params.vaultId, event) },
  { method: "POST", path: "/vaults/:vaultId/sections/arrange", enforce: true, ...sectionSchemas.arrangeSections, scope: API_SCOPES.ADMIN, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleArrangeSections(supabase, principal, context, params.vaultId, event) },
  { method: "PATCH", path: "/vaults/:vaultId/sections/:sectionId", enforce: true, ...sectionSchemas.updateSection, scope: API_SCOPES.ADMIN, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleUpdateSection(supabase, principal, context, params.vaultId, params.sectionId, event) },
  { method: "DELETE", path: "/vaults/:vaultId/sections/:sectionId", enforce: true, ...sectionSchemas.deleteSection, scope: API_SCOPES.ADMIN, rls: true,
    run: ({ supabase, principal, context, params }) => handleDeleteSection(supabase, principal, context, params.vaultId, params.sectionId) },
  { method: "GET", path: "/vaults/:vaultId/relations", enforce: true, ...relationSchemas.listRelations, scope: API_SCOPES.READ, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleListRelations(supabase, principal, context, params.vaultId, event) },
  { method: "POST", path: "/vaults/:vaultId/relations", enforce: true, ...relationSchemas.createRelation, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleCreateRelation(supabase, principal, context, params.vaultId, event) },
  { method: "PATCH", path: "/vaults/:vaultId/relations/:relationId", enforce: true, ...relationSchemas.updateRelation, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleUpdateRelation(supabase, principal, context, params.vaultId, params.relationId, event) },
  { method: "DELETE", path: "/vaults/:vaultId/relations/:relationId", enforce: true, ...relationSchemas.deleteRelation, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, params }) => handleDeleteRelation(supabase, principal, context, params.vaultId, params.relationId) },
  { method: "GET", path: "/vaults/:vaultId/items", enforce: true, ...paperSchemas.listItems, scope: API_SCOPES.READ, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleSearchItems(supabase, principal, context, params.vaultId, event) },
  { method: "GET", path: "/search", enforce: true, ...paperSchemas.searchLibrary, scope: API_SCOPES.READ, rls: true,
    run: ({ supabase, principal, context, event }) => handleSearchLibrary(supabase, principal, context, event) },
  { method: "GET", path: "/vaults/:vaultId/search", enforce: true, ...paperSchemas.searchItems, scope: API_SCOPES.READ, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleSearchItems(supabase, principal, context, params.vaultId, event) },
  EXPAND_ROUTE,
  { method: "GET", path: "/vaults/:vaultId/stats", enforce: true, ...paperSchemas.vaultStats, scope: API_SCOPES.READ, rls: true,
    run: ({ supabase, principal, context, params }) => handleGetVaultStats(supabase, principal, context, params.vaultId) },
  { method: "GET", path: "/vaults/:vaultId/changes", enforce: true, ...paperSchemas.vaultChanges, scope: API_SCOPES.READ, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleGetVaultChanges(supabase, principal, context, params.vaultId, event) },
  { method: "POST", path: "/vaults/:vaultId/items/upsert", enforce: true, ...paperSchemas.upsertItems, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleBulkUpsertItems(supabase, principal, context, params.vaultId, event) },
  { method: "POST", path: "/vaults/:vaultId/items/import-preview", enforce: true, ...paperSchemas.importPreview, scope: API_SCOPES.READ, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleImportPreview(supabase, principal, context, params.vaultId, event) },
  { method: "GET", path: "/vaults/:vaultId/items/:itemId", enforce: true, ...paperSchemas.getItem, scope: API_SCOPES.READ, rls: true,
    run: ({ supabase, principal, context, params }) => handleGetItem(supabase, principal, context, params.vaultId, params.itemId) },
  { method: "DELETE", path: "/vaults/:vaultId/items/:itemId", enforce: true, ...paperSchemas.deleteItem, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, params }) => handleDeleteItem(supabase, principal, context, params.vaultId, params.itemId) },
  { method: "POST", path: "/vaults/:vaultId/import/doi", enforce: true, ...paperSchemas.importDoi, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleImportDoi(supabase, principal, context, params.vaultId, event) },
  { method: "POST", path: "/vaults/:vaultId/import/bibtex", enforce: true, ...paperSchemas.importBibtex, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleImportBibtex(supabase, principal, context, params.vaultId, event) },
  { method: "POST", path: "/vaults/:vaultId/import/url", enforce: true, ...paperSchemas.importUrl, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleImportUrl(supabase, principal, context, params.vaultId, event) },
  { method: "GET", path: "/vaults/:vaultId/audit", enforce: true, ...paperSchemas.vaultAudit, serviceRole: "api_request_audit_logs is readable by the service role alone; resolveVaultAccess requires the vault's owner", scope: null, scopeExempt: "owner only: the handler requires vault ownership, stricter than any scope",
    run: ({ supabase, principal, context, event, params }) => handleListVaultAudit(supabase, principal, context, params.vaultId, event) },
  { method: "POST", path: "/pdf-metadata", enforce: true, ...pdfSchemas.pdfMetadata, serviceRole: "fetches a client-supplied URL (safeFetch); reads no vault data", scope: API_SCOPES.READ,
    run: ({ principal, context, event }) => handlePdfMetadataRoute(context, event, principal) },
  { method: "POST", path: "/vaults/:vaultId/items", enforce: true, ...paperSchemas.addItems, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleAddItems(supabase, principal, context, params.vaultId, event) },
  { method: "POST", path: "/vaults/:vaultId/items/:itemId/pdf", enforce: true, ...pdfSchemas.uploadItemPdf, serviceRole: "uses the caller's stored Google Drive tokens server-side; vault access is checked by resolveVaultAccess", scope: API_SCOPES.WRITE,
    run: ({ supabase, principal, context, event, params }) => handleUploadItemPdf(supabase, principal, context, event, params.vaultId, params.itemId) },
  { method: "POST", path: "/vaults/:vaultId/items/:itemId/pdf/session", enforce: true, ...pdfSchemas.createPdfSession, serviceRole: "uses the caller's stored Google Drive tokens server-side; vault access is checked by resolveVaultAccess", scope: API_SCOPES.WRITE,
    run: ({ supabase, principal, context, params }) => handleCreatePdfDriveSession(supabase, principal, context, params.vaultId, params.itemId) },
  { method: "POST", path: "/vaults/:vaultId/items/:itemId/pdf/complete", enforce: true, ...pdfSchemas.completePdfUpload, serviceRole: "uses the caller's stored Google Drive tokens server-side; vault access is checked by resolveVaultAccess", scope: API_SCOPES.WRITE,
    run: ({ supabase, principal, context, event, params }) => handleCompletePdfDriveUpload(supabase, principal, context, event, params.vaultId, params.itemId) },
  { method: "GET", path: "/vaults/:vaultId/items/:itemId/pdf/content", enforce: true, ...pdfSchemas.pdfContent, serviceRole: "uses the caller's stored Google Drive tokens server-side; vault access is checked by resolveVaultAccess", scope: API_SCOPES.READ,
    run: ({ supabase, principal, context, params }) => handleGetItemPdfContent(supabase, principal, context, params.vaultId, params.itemId) },
  // bibbi reads PDFs (refhub-io/refhub.io#447): a paper's outline, a section of its text, its references.
  { method: "GET", path: "/vaults/:vaultId/items/:itemId/pdf/outline", enforce: true, ...pdfSchemas.pdfOutline, serviceRole: "reads the caller's own Google Drive copy with their stored tokens and keeps the text in bibbi_pdf_texts, both the service role's; vault access is checked by resolveVaultAccess", scope: API_SCOPES.READ,
    run: ({ supabase, principal, context, params }) => handlePdfOutline(supabase, principal, context, params.vaultId, params.itemId) },
  { method: "GET", path: "/vaults/:vaultId/items/:itemId/pdf/text", enforce: true, ...pdfSchemas.pdfText, serviceRole: "reads the caller's own Google Drive copy with their stored tokens and keeps the text in bibbi_pdf_texts, both the service role's; vault access is checked by resolveVaultAccess", scope: API_SCOPES.READ,
    run: ({ supabase, principal, context, params, event }) => handlePdfText(supabase, principal, context, params.vaultId, params.itemId, event) },
  { method: "GET", path: "/vaults/:vaultId/items/:itemId/references", enforce: true, ...pdfSchemas.paperReferences, serviceRole: "Semantic Scholar keys and rate limits, the caller's own Drive copy and bibbi_pdf_texts are the service role's; vault access is checked by resolveVaultAccess", scope: API_SCOPES.READ,
    run: ({ supabase, principal, context, params }) => handlePaperReferences(supabase, principal, context, params.vaultId, params.itemId) },
  // before /items/:itemId, so "state" isn't read as a paper id
  { method: "PATCH", path: "/vaults/:vaultId/items/state", enforce: true, ...paperSchemas.updateItemStates, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleUpdateItemStates(supabase, principal, context, params.vaultId, event) },
  { method: "PATCH", path: "/vaults/:vaultId/items/:itemId", enforce: true, ...paperSchemas.updateItem, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleUpdateItem(supabase, principal, context, params.vaultId, params.itemId, event) },
  { method: "GET", path: "/vaults/:vaultId/export", enforce: true, ...paperSchemas.exportVault, scope: API_SCOPES.EXPORT, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleExportVault(supabase, principal, context, params.vaultId, event) },
  { method: "GET", path: "/extension/google-drive-status", enforce: true, ...pdfSchemas.extensionDriveStatus, serviceRole: "reports the caller's own Google Drive link, kept server-side", scope: API_SCOPES.READ,
    run: ({ supabase, principal, context }) => handleExtensionGoogleDriveStatus(supabase, principal, context) },
  { method: "GET", path: "/inbox", enforce: true, ...inboxSchemas.listInbox, scope: API_SCOPES.READ, rls: true,
    run: ({ supabase, principal, context, event }) => handleListInboxItems(supabase, principal, context, event) },
  { method: "POST", path: "/inbox", enforce: true, ...inboxSchemas.captureInbox, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event }) => handleCreateInboxItem(supabase, principal, context, event) },
  { method: "POST", path: "/inbox/:itemId/accept", enforce: true, ...inboxSchemas.acceptInbox, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, event, params }) => handleAcceptInboxItem(supabase, principal, context, params.itemId, event) },
  { method: "POST", path: "/inbox/:itemId/reject", enforce: true, ...inboxSchemas.rejectInbox, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, params }) => handleRejectInboxItem(supabase, principal, context, params.itemId) },
  { method: "POST", path: "/inbox/:itemId/merge", enforce: true, ...inboxSchemas.mergeInbox, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, params }) => handleMergeInboxItem(supabase, principal, context, params.itemId) },
  { method: "POST", path: "/inbox/:itemId/postpone", enforce: true, ...inboxSchemas.postponeInbox, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, params }) => handlePostponeInboxItem(supabase, principal, context, params.itemId) },
  { method: "DELETE", path: "/inbox/:itemId", enforce: true, ...inboxSchemas.deleteInbox, scope: API_SCOPES.WRITE, rls: true,
    run: ({ supabase, principal, context, params }) => handleDeleteInboxItem(supabase, principal, context, params.itemId) },
];

/**
 * The 400 for an enforced route's input that doesn't match its schema, or null (#101). The router and
 * bibbi's internal calls (src/bibbi/callRoute.js) both check through here, so a route is checked
 * however it's reached.
 * @param {Route} route
 * @param {Record<string, string>} params
 * @param {import('./types.js').NetlifyEvent} event
 * @param {string} requestId
 * @returns {import('./types.js').NetlifyResponse | null}
 */
export function refuseInvalidInput(route, params, event, requestId) {
  if (!route.enforce) return null;
  const problem = validateRequest(route, { params, event });
  return problem ? errorResponse(problem.status, problem.code, problem.message, requestId, problem.details) : null;
}

/**
 * The first route in `routes` for this method and these path segments, and its parameters.
 * @param {Route[]} routes
 * @param {string | undefined} method
 * @param {string[]} segments
 * @returns {RouteMatch | null}
 */
export function matchRoute(routes, method, segments) {
  for (const route of routes) {
    if (route.method !== method) continue;
    const pattern = route.path.split("/").filter(Boolean);
    if (pattern.length !== segments.length) continue;
    /** @type {Record<string, string>} */
    const params = {};
    if (pattern.every((part, i) => (part.startsWith(":") ? ((params[part.slice(1)] = segments[i]), true) : part === segments[i]))) {
      return { route, params };
    }
  }
  return null;
}

/**
 * Runs the matched route after checking its scope, or answers 404 when nothing matched.
 *
 * A route marked `rls: true` queries as the principal's user, so the
 * database's RLS policies decide what it may read (#49); its handler gets that client as
 * `supabase`. Every other route, and every route when the server isn't set up for it, gets the
 * service role.
 * @param {RouteMatch | null} match
 * @param {Omit<RouteArgs, 'params'>} request
 * @returns {Promise<import('./types.js').NetlifyResponse>}
 */
export async function runRoute(match, { supabase, principal, context, event }) {
  if (!match) return errorResponse(404, "route_not_found", "Route not found", context.requestId);
  const { route, params } = match;
  if (route.scope && !requireScope(principal, route.scope)) {
    return errorResponse(403, "missing_scope", `Scope ${route.scope} is required`, context.requestId);
  }
  const refused = refuseInvalidInput(route, params, event, context.requestId);
  if (refused) return refused;
  const client = route.rls ? (getUserSupabase(principal) ?? supabase) : supabase;
  return route.run({ supabase: client, principal, context, event, params });
}
