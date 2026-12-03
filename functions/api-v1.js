import {
  authenticateApiKey,
  authenticateManagementUser,
} from "../src/auth.js";
import { getConfig } from "../src/config.js";
import {
  createCorsHeaders,
  createRequestContext,
  errorResponse,
  getRequestBodySize,
  getRouteSegments,
  withCors,
} from "../src/http.js";
import {
  isRefHubApiKeyValue,
} from "../src/semantic-scholar.js";

// ── V2 route modules ──────────────────────────────────────────────────────────
import {
  handleCreateVault,
  handleUpdateVault,
  handleDeleteVault,
  handleArchiveVault,
  handleUpdateVaultVisibility,
  handleListVaultShares,
  handleCreateVaultShare,
  handleUpdateVaultShare,
  handleDeleteVaultShare,
} from "../src/routes/vaults.js";
import {
  handleListTags,
  handleCreateTag,
  handleUpdateTag,
  handleDeleteTag,
  handleAttachTags,
  handleDetachTags,
} from "../src/routes/tags.js";
import {
  handleListSections,
  handleCreateSection,
  handleUpdateSection,
  handleDeleteSection,
} from "../src/routes/sections.js";
import {
  handleListRelations,
  handleCreateRelation,
  handleUpdateRelation,
  handleDeleteRelation,
} from "../src/routes/relations.js";
import {
  handleSearchItems,
  handleGetVaultStats,
  handleGetVaultChanges,
} from "../src/routes/search.js";
import {
  handleGetItem,
  handleDeleteItem,
  handleBulkUpsertItems,
  handleImportPreview,
} from "../src/routes/items.js";
import { pickPublicationFields } from "../src/routes/utils.js";
import {
  handleImportDoi,
  handleImportBibtex,
  handleImportUrl,
} from "../src/routes/import.js";
import {
  handleListVaultAudit,
  handleListGlobalAudit,
} from "../src/routes/audit.js";
import {
  handleListInboxItems,
  handleCreateInboxItem,
  handleAcceptInboxItem,
  handleRejectInboxItem,
  handleMergeInboxItem,
  handlePostponeInboxItem,
  handleDeleteInboxItem,
} from "../src/routes/inbox.js";
import { handleCreateApiKey, handleDeleteApiKey, handleListApiKeys, handleRevokeApiKey } from "../src/routes/keys.js";
import { handleListVaults, handleReadVault } from "../src/routes/vaults.js";
import { handleAddItems, handleUpdateItem } from "../src/routes/items.js";
import { handleExportVault } from "../src/routes/export.js";
import {
  handleDisconnectGoogleDrive,
  handleEnsureGoogleDriveFolder,
  handleExtensionGoogleDriveStatus,
  handleGetGoogleDriveStatus,
  handleGoogleDriveCallback,
  handleStartGoogleDriveLink,
} from "../src/routes/google-drive.js";
import {
  handleCompletePdfDriveUpload,
  handleCompletePublicationPdfDriveUpload,
  handleCreatePdfDriveSession,
  handleCreatePublicationPdfDriveSession,
  handlePdfMetadataRoute,
  handleUploadItemPdf,
  isVaultItemPdfUploadRoute,
  rejectRawPdfBodyIfPresent,
} from "../src/routes/pdf.js";
import { handleSemanticScholarRoute, isApiKeySemanticScholarRoute, isLegacySemanticScholarRoute } from "../src/routes/semantic-scholar.js";

function getSafeCorsHeaders(event) {
  try {
    return createCorsHeaders(event, getConfig().allowedOrigins);
  } catch (error) {
    console.error("RefHub API config error while building CORS headers", {
      code: error?.code,
      message: error?.message,
    });
    return createCorsHeaders(event, ["https://refhub.io", "http://localhost:3000"]);
  }
}

function toSafeErrorResponse(error, requestId) {
  if (error?.code === "google_drive_not_configured") {
    return errorResponse(
      error.status || 503,
      error.code,
      error.message,
      requestId,
      error.details,
    );
  }

  if (error?.code === "invalid_tag_ids") {
    return errorResponse(400, "invalid_tag_ids", error.message, requestId);
  }

  if (error?.code === "paper_not_found") {
    return errorResponse(error.status || 404, error.code, error.message, requestId, error.details);
  }

  if (["semantic_scholar_rate_limited", "semantic_scholar_error", "semantic_scholar_timeout", "semantic_scholar_unreachable"]
    .includes(error?.code)) {
    return errorResponse(error.status || 502, error.code, error.message, requestId, error.details);
  }

  return errorResponse(500, "internal_error", "Unexpected server error", requestId);
}

function getAuthFailureMessage(code) {
  if (code === "missing_api_key") {
    return "API key is required";
  }
  if (code === "invalid_api_key_format") {
    return "API key format is invalid";
  }
  if (code === "expired_api_key") {
    return "API key has expired";
  }
  if (code === "revoked_api_key") {
    return "API key has been revoked";
  }

  return "API key authentication failed";
}

function getManagementAuthFailureMessage(code) {
  if (code === "missing_bearer_token") {
    return "Bearer token is required";
  }

  if (code === "refhub_api_key_not_supported") {
    return "RefHub API keys are not supported for this route";
  }

  if (code === "invalid_bearer_token") {
    return "Bearer token is invalid";
  }

  return "Bearer token authentication failed";
}

/**
 * Same field allow-list as pickPublicationFields, but for partial updates:
 * only fields actually present in the input are included, with no defaults
 * applied. pickPublicationFields' defaults (empty arrays, 'article' type)
 * are correct for creating a new row but wipe existing values when reused
 * for PATCH, since any field the caller omits should stay untouched.
 */
async function writeAuditLog(supabase, context, principal, response, metadata = {}) {
  const { auditDisabled } = getConfig();
  if (auditDisabled || !supabase || !principal || principal.authType !== "api_key") {
    return;
  }

  const durationMs = Date.now() - context.startedAt;

  const auditResult = await supabase.from("api_request_audit_logs").insert({
    api_key_id: principal.keyId,
    owner_user_id: principal.userId,
    request_id: context.requestId,
    method: context.method,
    path: context.path,
    response_status: response.statusCode,
    ip_address: context.ipAddress,
    user_agent: context.userAgent,
    duration_ms: durationMs,
    metadata,
  });

  if (auditResult.error) {
    throw auditResult.error;
  }
}

export async function handler(event) {
  const context = createRequestContext(event);
  const corsHeaders = getSafeCorsHeaders(event);
  let supabase = null;
  let principal = null;
  let response;

  try {
    if (event.httpMethod === "OPTIONS") {
      return withCors({
        statusCode: 204,
        headers: {
          allow: "GET,POST,PATCH,DELETE,OPTIONS",
        },
      }, corsHeaders);
    }

    const route = getRouteSegments(event.path || "/");
    if (isVaultItemPdfUploadRoute(route, event.httpMethod)) {
      const rawBodyRejection = rejectRawPdfBodyIfPresent(event, context);
      if (rawBodyRejection) {
        return withCors(rawBodyRejection, corsHeaders);
      }
    }

    const { maxBodyBytes } = getConfig();
    if (getRequestBodySize(event) > maxBodyBytes) {
      return withCors(
        errorResponse(413, "request_too_large", `Request body exceeds ${maxBodyBytes} bytes`, context.requestId),
        corsHeaders,
      );
    }

    if (route.length === 2 && route[0] === "google-drive" && route[1] === "callback" && event.httpMethod === "GET") {
      return withCors(await handleGoogleDriveCallback(context, event), corsHeaders);
    }

    const isManagementRoute =
      route[0] === "keys" ||
      isLegacySemanticScholarRoute(route) ||
      route[0] === "google-drive" ||
      route[0] === "publications" ||
      route[0] === "audit";

    if (isManagementRoute) {
      const authorization = event.headers?.authorization || event.headers?.Authorization || null;
      const presentedApiKey = event.headers?.["x-api-key"] || event.headers?.["X-API-Key"] || null;
      const bearerToken = typeof authorization === "string" && authorization.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length).trim()
        : null;
      if (isRefHubApiKeyValue(bearerToken) || isRefHubApiKeyValue(presentedApiKey)) {
        return withCors(
          errorResponse(
            401,
            "refhub_api_key_not_supported",
            getManagementAuthFailureMessage("refhub_api_key_not_supported"),
            context.requestId,
            { auth_scheme: "Bearer" },
          ),
          corsHeaders,
        );
      }

      const authResult = await authenticateManagementUser(event);
      if (authResult.error) {
        return withCors(
          errorResponse(401, authResult.error, getManagementAuthFailureMessage(authResult.error), context.requestId, {
            auth_scheme: "Bearer",
          }),
          corsHeaders,
        );
      }

      supabase = authResult.supabase;
      principal = authResult.principal;

      if (isLegacySemanticScholarRoute(route) && event.httpMethod === "POST") {
        response = await handleSemanticScholarRoute(context, event, principal, supabase, route[0]);
      } else if (route.length === 1 && route[0] === "keys" && event.httpMethod === "GET") {
        response = await handleListApiKeys(supabase, principal, context);
      } else if (route.length === 1 && route[0] === "keys" && event.httpMethod === "POST") {
        response = await handleCreateApiKey(supabase, principal, context, event);
      } else if (route.length === 2 && route[0] === "keys" && event.httpMethod === "DELETE") {
        response = await handleDeleteApiKey(supabase, principal, context, route[1]);
      } else if (route.length === 3 && route[0] === "keys" && route[2] === "revoke" && event.httpMethod === "POST") {
        response = await handleRevokeApiKey(supabase, principal, context, route[1]);
      } else if (route.length === 1 && route[0] === "google-drive" && event.httpMethod === "GET") {
        response = await handleGetGoogleDriveStatus(supabase, principal, context);
      } else if (route.length === 2 && route[0] === "google-drive" && route[1] === "connect" && event.httpMethod === "POST") {
        response = await handleStartGoogleDriveLink(principal, context, event);
      } else if (route.length === 2 && route[0] === "google-drive" && route[1] === "folder" && event.httpMethod === "POST") {
        response = await handleEnsureGoogleDriveFolder(supabase, principal, context);
      } else if (route.length === 1 && route[0] === "google-drive" && event.httpMethod === "DELETE") {
        response = await handleDisconnectGoogleDrive(supabase, principal, context);
      } else if (route.length === 6 && route[0] === "google-drive" && route[1] === "vaults" && route[3] === "items" && route[5] === "pdf" && event.httpMethod === "POST") {
        response = await handleUploadItemPdf(supabase, principal, context, event, route[2], route[4]);
      } else if (route.length === 7 && route[0] === "google-drive" && route[1] === "vaults" && route[3] === "items" && route[5] === "pdf" && route[6] === "session" && event.httpMethod === "POST") {
        response = await handleCreatePdfDriveSession(supabase, principal, context, route[2], route[4]);
      } else if (route.length === 7 && route[0] === "google-drive" && route[1] === "vaults" && route[3] === "items" && route[5] === "pdf" && route[6] === "complete" && event.httpMethod === "POST") {
        response = await handleCompletePdfDriveUpload(supabase, principal, context, event, route[2], route[4]);
      } else if (route.length === 4 && route[0] === "publications" && route[2] === "pdf" && route[3] === "session" && event.httpMethod === "POST") {
        response = await handleCreatePublicationPdfDriveSession(supabase, principal, context, route[1]);
      } else if (route.length === 4 && route[0] === "publications" && route[2] === "pdf" && route[3] === "complete" && event.httpMethod === "POST") {
        response = await handleCompletePublicationPdfDriveUpload(supabase, principal, context, event, route[1]);
      // ── V2 management routes ────────────────────────────────────────────────
      } else if (route.length === 1 && route[0] === "audit" && event.httpMethod === "GET") {
        response = await handleListGlobalAudit(supabase, principal, context, event);
      } else {
        response = errorResponse(404, "route_not_found", "Route not found", context.requestId);
      }
    } else {
      const authResult = await authenticateApiKey(event);
      if (authResult.error) {
        return withCors(
          errorResponse(401, authResult.error, getAuthFailureMessage(authResult.error), context.requestId, {
            auth_scheme: "Bearer",
          }),
          corsHeaders,
        );
      }

      supabase = authResult.supabase;
      principal = authResult.principal;

      if (isApiKeySemanticScholarRoute(route) && event.httpMethod === "POST") {
        response = await handleSemanticScholarRoute(context, event, principal, supabase, route[1]);
      } else if (route.length === 1 && route[0] === "vaults" && event.httpMethod === "GET") {
        response = await handleListVaults(supabase, principal, context);
      // ── V2: vault CRUD ──────────────────────────────────────────────────────
      } else if (route.length === 1 && route[0] === "vaults" && event.httpMethod === "POST") {
        response = await handleCreateVault(supabase, principal, context, event);
      } else if (route.length === 2 && route[0] === "vaults" && event.httpMethod === "GET") {
        response = await handleReadVault(supabase, principal, context, route[1]);
      } else if (route.length === 2 && route[0] === "vaults" && event.httpMethod === "PATCH") {
        response = await handleUpdateVault(supabase, principal, context, route[1], event);
      } else if (route.length === 2 && route[0] === "vaults" && event.httpMethod === "DELETE") {
        response = await handleDeleteVault(supabase, principal, context, route[1]);
      // ── V2: archive ────────────────────────────────────────────────────────
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "archive" && event.httpMethod === "POST") {
        response = await handleArchiveVault(supabase, principal, context, route[1]);
      // ── V2: visibility ──────────────────────────────────────────────────────
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "visibility" && event.httpMethod === "PATCH") {
        response = await handleUpdateVaultVisibility(supabase, principal, context, route[1], event);
      // ── V2: shares ──────────────────────────────────────────────────────────
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "shares" && event.httpMethod === "GET") {
        response = await handleListVaultShares(supabase, principal, context, route[1]);
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "shares" && event.httpMethod === "POST") {
        response = await handleCreateVaultShare(supabase, principal, context, route[1], event);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "shares" && event.httpMethod === "PATCH") {
        response = await handleUpdateVaultShare(supabase, principal, context, route[1], route[3], event);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "shares" && event.httpMethod === "DELETE") {
        response = await handleDeleteVaultShare(supabase, principal, context, route[1], route[3]);
      // ── V2: tags ────────────────────────────────────────────────────────────
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "tags" && event.httpMethod === "GET") {
        response = await handleListTags(supabase, principal, context, route[1]);
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "tags" && event.httpMethod === "POST") {
        response = await handleCreateTag(supabase, principal, context, route[1], event);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "tags" && route[3] === "attach" && event.httpMethod === "POST") {
        response = await handleAttachTags(supabase, principal, context, route[1], event);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "tags" && route[3] === "detach" && event.httpMethod === "POST") {
        response = await handleDetachTags(supabase, principal, context, route[1], event);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "tags" && event.httpMethod === "PATCH") {
        response = await handleUpdateTag(supabase, principal, context, route[1], route[3], event);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "tags" && event.httpMethod === "DELETE") {
        response = await handleDeleteTag(supabase, principal, context, route[1], route[3]);
      // ── V2: sections ────────────────────────────────────────────────────────
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "sections" && event.httpMethod === "GET") {
        response = await handleListSections(supabase, principal, context, route[1]);
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "sections" && event.httpMethod === "POST") {
        response = await handleCreateSection(supabase, principal, context, route[1], event);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "sections" && event.httpMethod === "PATCH") {
        response = await handleUpdateSection(supabase, principal, context, route[1], route[3], event);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "sections" && event.httpMethod === "DELETE") {
        response = await handleDeleteSection(supabase, principal, context, route[1], route[3]);
      // ── V2: relations ───────────────────────────────────────────────────────
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "relations" && event.httpMethod === "GET") {
        response = await handleListRelations(supabase, principal, context, route[1], event);
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "relations" && event.httpMethod === "POST") {
        response = await handleCreateRelation(supabase, principal, context, route[1], event);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "relations" && event.httpMethod === "PATCH") {
        response = await handleUpdateRelation(supabase, principal, context, route[1], route[3], event);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "relations" && event.httpMethod === "DELETE") {
        response = await handleDeleteRelation(supabase, principal, context, route[1], route[3]);
      // ── V2: search / stats / changes ────────────────────────────────────────
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "items" && event.httpMethod === "GET") {
        response = await handleSearchItems(supabase, principal, context, route[1], event);
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "search" && event.httpMethod === "GET") {
        response = await handleSearchItems(supabase, principal, context, route[1], event);
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "stats" && event.httpMethod === "GET") {
        response = await handleGetVaultStats(supabase, principal, context, route[1]);
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "changes" && event.httpMethod === "GET") {
        response = await handleGetVaultChanges(supabase, principal, context, route[1], event);
      // ── V2: item delete / upsert / preview ──────────────────────────────────
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "items" && route[3] === "upsert" && event.httpMethod === "POST") {
        response = await handleBulkUpsertItems(supabase, principal, context, route[1], event);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "items" && route[3] === "import-preview" && event.httpMethod === "POST") {
        response = await handleImportPreview(supabase, principal, context, route[1], event);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "items" && event.httpMethod === "GET") {
        response = await handleGetItem(supabase, principal, context, route[1], route[3]);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "items" && event.httpMethod === "DELETE") {
        response = await handleDeleteItem(supabase, principal, context, route[1], route[3]);
      // ── V2: import ──────────────────────────────────────────────────────────
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "import" && route[3] === "doi" && event.httpMethod === "POST") {
        response = await handleImportDoi(supabase, principal, context, route[1], event);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "import" && route[3] === "bibtex" && event.httpMethod === "POST") {
        response = await handleImportBibtex(supabase, principal, context, route[1], event);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "import" && route[3] === "url" && event.httpMethod === "POST") {
        response = await handleImportUrl(supabase, principal, context, route[1], event);
      // ── V2: audit ───────────────────────────────────────────────────────────
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "audit" && event.httpMethod === "GET") {
        response = await handleListVaultAudit(supabase, principal, context, route[1], event);
      // ── existing routes ─────────────────────────────────────────────────────
      } else if (route.length === 1 && route[0] === "pdf-metadata" && event.httpMethod === "POST") {
        response = await handlePdfMetadataRoute(context, event, principal);
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "items" && event.httpMethod === "POST") {
        response = await handleAddItems(supabase, principal, context, route[1], event);
      } else if (route.length === 5 && route[0] === "vaults" && route[2] === "items" && route[4] === "pdf" && event.httpMethod === "POST") {
        response = await handleUploadItemPdf(supabase, principal, context, event, route[1], route[3]);
      } else if (route.length === 6 && route[0] === "vaults" && route[2] === "items" && route[4] === "pdf" && route[5] === "session" && event.httpMethod === "POST") {
        response = await handleCreatePdfDriveSession(supabase, principal, context, route[1], route[3]);
      } else if (route.length === 6 && route[0] === "vaults" && route[2] === "items" && route[4] === "pdf" && route[5] === "complete" && event.httpMethod === "POST") {
        response = await handleCompletePdfDriveUpload(supabase, principal, context, event, route[1], route[3]);
      } else if (route.length === 4 && route[0] === "vaults" && route[2] === "items" && event.httpMethod === "PATCH") {
        response = await handleUpdateItem(supabase, principal, context, route[1], route[3], event);
      } else if (route.length === 3 && route[0] === "vaults" && route[2] === "export" && event.httpMethod === "GET") {
        response = await handleExportVault(supabase, principal, context, route[1], event);
      } else if (route.length === 2 && route[0] === "extension" && route[1] === "google-drive-status" && event.httpMethod === "GET") {
        response = await handleExtensionGoogleDriveStatus(supabase, principal, context);
      // ── V2: inbox ─────────────────────────────────────────────────────────
      } else if (route.length === 1 && route[0] === "inbox" && event.httpMethod === "GET") {
        response = await handleListInboxItems(supabase, principal, context, event);
      } else if (route.length === 1 && route[0] === "inbox" && event.httpMethod === "POST") {
        response = await handleCreateInboxItem(supabase, principal, context, event);
      } else if (route.length === 3 && route[0] === "inbox" && route[2] === "accept" && event.httpMethod === "POST") {
        response = await handleAcceptInboxItem(supabase, principal, context, route[1], event);
      } else if (route.length === 3 && route[0] === "inbox" && route[2] === "reject" && event.httpMethod === "POST") {
        response = await handleRejectInboxItem(supabase, principal, context, route[1]);
      } else if (route.length === 3 && route[0] === "inbox" && route[2] === "merge" && event.httpMethod === "POST") {
        response = await handleMergeInboxItem(supabase, principal, context, route[1]);
      } else if (route.length === 3 && route[0] === "inbox" && route[2] === "postpone" && event.httpMethod === "POST") {
        response = await handlePostponeInboxItem(supabase, principal, context, route[1]);
      } else if (route.length === 2 && route[0] === "inbox" && event.httpMethod === "DELETE") {
        response = await handleDeleteInboxItem(supabase, principal, context, route[1]);
      } else {
        response = errorResponse(404, "route_not_found", "Route not found", context.requestId);
      }
    }
  } catch (error) {
    const isExpectedSemanticScholarError = [
      "semantic_scholar_rate_limited",
      "semantic_scholar_error",
      "semantic_scholar_timeout",
      "semantic_scholar_unreachable",
    ].includes(error?.code);
    const logPayload = {
      requestId: context.requestId,
      path: context.path,
      method: context.method,
      code: error?.code,
      message: error?.message,
    };

    if (isExpectedSemanticScholarError) {
      console.warn("RefHub upstream Semantic Scholar error", logPayload);
    } else {
      console.error("Unhandled RefHub API error", logPayload);
    }

    response = toSafeErrorResponse(error, context.requestId);
  }

  try {
    await writeAuditLog(supabase, context, principal, response, {
      route: event.path || "/",
    });
  } catch (error) {
    console.error("Audit log write failed", {
      requestId: context.requestId,
      path: context.path,
      method: context.method,
      code: error?.code,
      message: error?.message,
    });
  }

  return withCors(response, corsHeaders);
}
