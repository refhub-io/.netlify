import {
  authenticateApiKey,
  authenticateManagementUser,
} from "./auth.js";
import { getConfig } from "./config.js";
import {
  createCorsHeaders,
  createRequestContext,
  errorResponse,
  getRequestBodySize,
  getRouteSegments,
  json,
  withCors,
} from "./http.js";
import {
  isRefHubApiKeyValue,
} from "./semantic-scholar.js";

// ── V2 route modules ──────────────────────────────────────────────────────────
import {
  handleGoogleDriveCallback,
} from "./routes/google-drive.js";
import {
  isVaultItemPdfUploadRoute,
  rejectRawPdfBodyIfPresent,
} from "./routes/pdf.js";
import { isLegacySemanticScholarRoute } from "./routes/semantic-scholar.js";
import { API_KEY_ROUTES, SESSION_ROUTES, matchRoute, runRoute } from "./router.js";
import { buildRouteList } from "./routeList.js";
import { buildOpenApi } from "./openapi.js";
import { checkRateLimit } from "./rateLimit.js";

/** @param {import('./types.js').NetlifyEvent} event */
function getSafeCorsHeaders(event) {
  try {
    return createCorsHeaders(event, getConfig().allowedOrigins);
  } catch (caught) {
    const error = /** @type {import('./types.js').CodedError} */ (caught);
    console.error("RefHub API config error while building CORS headers", {
      code: error?.code,
      message: error?.message,
    });
    return createCorsHeaders(event, ["https://refhub.io", "http://localhost:3000"]);
  }
}

/**
 * @param {unknown} caught
 * @param {string} requestId
 */
export function toSafeErrorResponse(caught, requestId) {
  const error = /** @type {import('./types.js').CodedError | null | undefined} */ (caught);
  if (error?.code === "google_drive_not_configured") {
    return errorResponse(
      error.status || 503,
      error.code,
      error.message,
      requestId,
      error.details,
    );
  }

  // A Google Drive action for an account that hasn't linked Drive, from any route.
  if (error?.code === "google_drive_not_linked") {
    return errorResponse(409, error.code, error.message, requestId);
  }

  if (error?.code === "invalid_tag_ids") {
    return errorResponse(400, "invalid_tag_ids", error.message, requestId);
  }

  if (error?.code === "paper_not_found") {
    return errorResponse(error.status || 404, error.code, error.message, requestId, error.details);
  }

  if (error?.code && ["semantic_scholar_rate_limited", "semantic_scholar_error", "semantic_scholar_timeout", "semantic_scholar_unreachable"]
    .includes(error.code)) {
    return errorResponse(error.status || 502, error.code, error.message, requestId, error.details);
  }

  return errorResponse(500, "internal_error", "Unexpected server error", requestId);
}

/** @param {string} code */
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

/** @param {string} code */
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
 * @param {import('./types.js').Supabase | null} supabase
 * @param {import('./types.js').RequestContext} context
 * @param {import('./types.js').Principal | null} principal
 * @param {import('./types.js').NetlifyResponse} response
 * @param {{ [key: string]: import('./types.js').Json | undefined }} [metadata] A JSON object (the column is non-null JSON).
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

/**
 * @param {import('./types.js').NetlifyEvent} event
 * @returns {Promise<import('./types.js').NetlifyResponse>}
 */
export async function handler(event) {
  const context = createRequestContext(event);
  const corsHeaders = getSafeCorsHeaders(event);
  /** @type {import('./types.js').Supabase | null} */
  let supabase = null;
  /** @type {import('./types.js').Principal | null} */
  let principal = null;
  /** @type {import('./types.js').NetlifyResponse} */
  let response;

  try {
    if (event.httpMethod === "OPTIONS") {
      return withCors({
        statusCode: 204,
        headers: {
          allow: "GET,POST,PUT,PATCH,DELETE,OPTIONS",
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

    // The route list (src/routeList.js): public, nothing user-specific, so before any auth.
    if (route.length === 1 && route[0] === "routes" && event.httpMethod === "GET") {
      return withCors(json(200, buildRouteList(), { "cache-control": "public, max-age=300" }), corsHeaders);
    }

    // The OpenAPI description (src/openapi.js, #101): public too, built from the same tables.
    if (route.length === 1 && route[0] === "openapi.json" && event.httpMethod === "GET") {
      return withCors(json(200, buildOpenApi(), { "cache-control": "public, max-age=300" }), corsHeaders);
    }

    if (route.length === 2 && route[0] === "google-drive" && route[1] === "callback" && event.httpMethod === "GET") {
      return withCors(await handleGoogleDriveCallback(context, event), corsHeaders);
    }

    // The legacy root discovery routes went in 3.0.0 (refhub.io#268). Before any auth, so a page
    // still running an older web app, or any other old client, is told where they moved. They were
    // all POST: GET /search is the search across all papers (src/routes/library-search.js).
    if (isLegacySemanticScholarRoute(route) && event.httpMethod !== "GET") {
      const replacement = `/api/v1/semantic-scholar/${route[0]}`;
      return withCors(
        errorResponse(410, "route_removed", `POST /api/v1/${route[0]} was removed in API 3.0.0; use POST ${replacement}`, context.requestId, { use: replacement }),
        corsHeaders,
      );
    }

    const authorization = event.headers?.authorization || event.headers?.Authorization || null;
    const presentedApiKey = event.headers?.["x-api-key"] || event.headers?.["X-API-Key"] || null;
    const bearerToken = typeof authorization === "string" && authorization.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length).trim()
      : null;
    const presentsApiKey = isRefHubApiKeyValue(bearerToken) || isRefHubApiKeyValue(presentedApiKey);
    // Discovery (/semantic-scholar/*) takes either credential (refhub.io#268): an API key, or a
    // signed-in session, which the web app uses. Anything that looks like a key (rhk_…, or an
    // X-API-Key header) stays on the API-key path, so a malformed one still gets the key's error;
    // with no credentials at all it's an API-key route, as before.
    const isSessionDiscovery = route[0] === "semantic-scholar" && !!bearerToken && !bearerToken.startsWith("rhk_") && !presentedApiKey;

    const isManagementRoute =
      isSessionDiscovery ||
      route[0] === "keys" ||
      route[0] === "google-drive" ||
      route[0] === "provider-keys" ||
      route[0] === "publications" ||
      route[0] === "audit" ||
      route[0] === "bibbi";

    if (isManagementRoute) {
      if (presentsApiKey) {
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

      response = await checkRateLimit(principal, event.httpMethod, route, context.requestId)
        ?? await runRoute(matchRoute(SESSION_ROUTES, event.httpMethod, route), { supabase, principal, context, event });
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

      response = await checkRateLimit(principal, event.httpMethod, route, context.requestId)
        ?? await runRoute(matchRoute(API_KEY_ROUTES, event.httpMethod, route), { supabase, principal, context, event });
    }
  } catch (caught) {
    const error = /** @type {import('./types.js').CodedError | null | undefined} */ (caught);
    const isExpectedSemanticScholarError = !!error?.code && [
      "semantic_scholar_rate_limited",
      "semantic_scholar_error",
      "semantic_scholar_timeout",
      "semantic_scholar_unreachable",
    ].includes(error.code);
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

    response = toSafeErrorResponse(caught, context.requestId);
  }

  try {
    await writeAuditLog(supabase, context, principal, response, {
      route: event.path || "/",
    });
  } catch (caught) {
    const error = /** @type {import('./types.js').CodedError | null | undefined} */ (caught);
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
