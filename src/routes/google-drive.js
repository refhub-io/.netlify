// @ts-check
import { getSupabaseAdmin } from "../auth.js";
import { getConfig } from "../config.js";
import { completeGoogleDriveLink, createGoogleDriveAuthorizationUrl, disconnectGoogleDriveForUser, ensureGoogleDriveFolderForUser, getGoogleDriveStatus } from "../google-drive.js";
import { errorResponse, json, parseJsonBody, text } from "../http.js";

function getGoogleDriveCallbackFallbackUrl() {
  return `${getConfig().appBaseUrl || getConfig().allowedOrigins[0] || "https://refhub.io"}/profile-edit?tab=storage`;
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 */
export async function handleGetGoogleDriveStatus(supabase, principal, context) {
  return json(200, {
    data: await getGoogleDriveStatus(supabase, principal.userId),
    meta: {
      request_id: context.requestId,
    },
  });
}

/**
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleStartGoogleDriveLink(principal, context, event) {
  const parsedBody = parseJsonBody(event);
  if (!parsedBody.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const { authorizationUrl, returnTo, scope } = createGoogleDriveAuthorizationUrl({
    userId: principal.userId,
    returnTo: parsedBody.value?.return_to,
  });

  return json(200, {
    data: {
      authorization_url: authorizationUrl,
      return_to: returnTo,
      scope,
    },
    meta: {
      request_id: context.requestId,
    },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 */
export async function handleEnsureGoogleDriveFolder(supabase, principal, context) {
  return json(200, {
    data: await ensureGoogleDriveFolderForUser(supabase, principal.userId),
    meta: {
      request_id: context.requestId,
    },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 */
export async function handleDisconnectGoogleDrive(supabase, principal, context) {
  return json(200, {
    data: await disconnectGoogleDriveForUser(supabase, principal.userId),
    meta: {
      request_id: context.requestId,
    },
  });
}

/**
 * @param {import('../types.js').RequestContext} _context
 * @param {import('../types.js').NetlifyEvent} event
 */
export async function handleGoogleDriveCallback(_context, event) {
  const params = event.queryStringParameters || {};
  const state = params.state || null;
  const code = params.code || null;
  const oauthError = params.error || null;

  if (!state) {
    return text(400, "Missing Google Drive OAuth state.");
  }

  if (!code && !oauthError) {
    return text(400, "Missing Google Drive OAuth code.");
  }

  try {
    const { redirectUrl } = await completeGoogleDriveLink(getSupabaseAdmin(), {
      state,
      code,
      error: oauthError,
    });

    return {
      statusCode: 302,
      headers: {
        location: redirectUrl,
        "cache-control": "no-store",
      },
      body: "",
    };
  } catch (caught) {
    const error = /** @type {import('../types.js').CodedError | null | undefined} */ (caught);
    const redirectUrl = new URL(getGoogleDriveCallbackFallbackUrl());
    redirectUrl.searchParams.set("gdrive", "error");
    // A code the web app knows (its gdrive_message whitelist), never the error's text: the URL ends up
    // in browser history and logs.
    console.error("Google Drive link callback failed", { code: error?.code, message: error?.message });
    const code = error?.code === "access_denied" ? "access_denied"
      : /token/i.test(String(error?.code ?? "")) ? "token_error"
        : "oauth_error";
    redirectUrl.searchParams.set("gdrive_message", code);
    return {
      statusCode: 302,
      headers: {
        location: redirectUrl.toString(),
        "cache-control": "no-store",
      },
      body: "",
    };
  }
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 */
export async function handleExtensionGoogleDriveStatus(supabase, principal, context) {
  const status = await getGoogleDriveStatus(supabase, principal.userId);
  return json(200, {
    data: {
      linked: status.linked,
      folder_status: status.folderStatus,
      folder_name: status.folderName,
      folder_id: status.folderId,
    },
    meta: {
      request_id: context.requestId,
    },
  });
}
