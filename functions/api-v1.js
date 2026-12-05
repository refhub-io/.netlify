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
  handleGoogleDriveCallback,
} from "../src/routes/google-drive.js";
import {
  isVaultItemPdfUploadRoute,
  rejectRawPdfBodyIfPresent,
} from "../src/routes/pdf.js";
import { isLegacySemanticScholarRoute } from "../src/routes/semantic-scholar.js";
import { API_KEY_ROUTES, SESSION_ROUTES, matchRoute, runRoute } from "../src/router.js";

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
      route[0] === "provider-keys" ||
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

      response = await runRoute(matchRoute(SESSION_ROUTES, event.httpMethod, route), { supabase, principal, context, event });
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

      response = await runRoute(matchRoute(API_KEY_ROUTES, event.httpMethod, route), { supabase, principal, context, event });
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
