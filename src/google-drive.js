import crypto from "node:crypto";
import { getConfig } from "./config.js";
import { assertPublicUrl, readBodyCapped, redactUrl, safeFetch } from "./safeFetch.js";

/** @typedef {import("./types.js").CodedError} CodedError */
/** @typedef {import("./types.js").Supabase} Supabase */
/** @typedef {import("./types.js").Row<'user_google_drive_links'>} DriveLink */
/** @typedef {import("./types.js").Insert<'publication_pdf_assets'> & { storage_provider: string }} PdfAssetRecord */
/**
 * The API's config once requireGoogleDriveConfig() has checked the Google Drive settings are there.
 * @typedef {ReturnType<typeof getConfig> & {
 *   googleDriveClientId: string;
 *   googleDriveClientSecret: string;
 *   googleDriveRedirectUri: string;
 *   googleDriveStateSecret: string;
 *   googleDriveTokenSecret: string;
 * }} GoogleDriveConfig
 */
/** Google's token endpoint response. @typedef {{ access_token: string; refresh_token?: string; scope?: string }} GoogleTokens */
/** A Drive file or folder, with the fields asked for. @typedef {{ id: string; name: string; mimeType?: string; trashed?: boolean; size?: string; webViewLink?: string; webContentLink?: string }} DriveFile */
/** What a Google Drive link looks like to clients. @typedef {ReturnType<typeof toDriveStatus>} DriveStatus */

const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const GOOGLE_DRIVE_FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const GOOGLE_DRIVE_API_URL = "https://www.googleapis.com/drive/v3";
const GOOGLE_DRIVE_UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files";
const OAUTH_STATE_MAX_AGE_MS = 15 * 60 * 1000;

// SSRF protection: only allow http/https URLs pointing to public IP ranges.
/** @returns {GoogleDriveConfig} */
function requireGoogleDriveConfig() {
  const config = getConfig();
  const missingEnv = [];

  if (!config.googleDriveClientId) missingEnv.push("GOOGLE_DRIVE_CLIENT_ID");
  if (!config.googleDriveClientSecret) missingEnv.push("GOOGLE_DRIVE_CLIENT_SECRET");
  if (!config.googleDriveRedirectUri) missingEnv.push("GOOGLE_DRIVE_REDIRECT_URI");
  if (!config.googleDriveStateSecret) missingEnv.push("GOOGLE_DRIVE_STATE_SECRET");
  if (!config.googleDriveTokenSecret) missingEnv.push("GOOGLE_DRIVE_TOKEN_SECRET");

  if (missingEnv.length > 0) {
    const error = /** @type {CodedError} */ (new Error("Google Drive integration is not configured on the backend."));
    error.code = "google_drive_not_configured";
    error.status = 503;
    // Which variables are missing is for the logs, not for API clients (#12).
    console.error("Google Drive integration is not configured", { missing_env: missingEnv });
    throw error;
  }

  return /** @type {GoogleDriveConfig} */ (config);
}

/** @param {string | Buffer} value */
function base64UrlEncode(value) {
  return Buffer.from(value)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/** @param {string} value */
function base64UrlDecode(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return Buffer.from(`${normalized}${padding}`, "base64");
}

/** @param {string} secret */
function getKey(secret) {
  return crypto.createHash("sha256").update(secret, "utf8").digest();
}

/** @param {string} payload */
function signStatePayload(payload) {
  const config = requireGoogleDriveConfig();
  return crypto
    .createHmac("sha256", getKey(config.googleDriveStateSecret))
    .update(payload)
    .digest();
}

/** @param {GoogleDriveConfig} config */
function getDefaultReturnTo(config) {
  return `${config.appBaseUrl || config.allowedOrigins[0] || "https://refhub.io"}/profile-edit?tab=storage`;
}

/** @param {string | null | undefined} returnTo */
function normalizeReturnTo(returnTo) {
  const config = requireGoogleDriveConfig();
  const fallback = getDefaultReturnTo(config);
  if (!returnTo) {
    return fallback;
  }

  try {
    const parsed = new URL(returnTo);
    if (!config.allowedOrigins.includes(parsed.origin)) {
      return fallback;
    }
    return parsed.toString();
  } catch {
    return fallback;
  }
}

/** @param {string} secret */
function encryptSecret(secret) {
  const config = requireGoogleDriveConfig();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getKey(config.googleDriveTokenSecret), iv);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [iv, encrypted, tag].map((part) => base64UrlEncode(part)).join(".");
}

/** @param {string | null | undefined} value */
function decryptSecret(value) {
  const [ivPart, encryptedPart, tagPart] = String(value || "").split(".");
  if (!ivPart || !encryptedPart || !tagPart) {
    const error = /** @type {CodedError} */ (new Error("Stored Google Drive token is invalid."));
    error.code = "invalid_google_drive_token";
    throw error;
  }

  const config = requireGoogleDriveConfig();
  const decipher = crypto.createDecipheriv("aes-256-gcm", getKey(config.googleDriveTokenSecret), base64UrlDecode(ivPart));
  decipher.setAuthTag(base64UrlDecode(tagPart));
  const decrypted = Buffer.concat([
    decipher.update(base64UrlDecode(encryptedPart)),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
}

/**
 * The error code for a failed Google request. OAuth endpoints answer an error as a string
 * (`invalid_grant`), which is kept; the Drive API answers an object ({ code, message, ... }),
 * which has no code of ours, so that becomes `<requestLabel>_failed`.
 * @param {unknown} payload
 * @param {string} requestLabel
 */
export function googleErrorCode(payload, requestLabel) {
  const error = /** @type {{ error?: unknown } | null} */ (payload)?.error;
  return typeof error === "string" && error ? error : `${requestLabel}_failed`;
}

/**
 * Google's JSON response; each caller declares the shape it asked for.
 * @param {string} url
 * @param {RequestInit} init
 * @param {string} requestLabel
 * @returns {Promise<any>}
 */
async function fetchGoogleJson(url, init, requestLabel) {
  let response;
  try {
    response = await fetch(url, init);
  } catch (caught) {
    const cause = /** @type {Error | null} */ (caught);
    const error = /** @type {CodedError} */ (new Error(`${requestLabel} network request failed: ${cause?.message || "fetch failed"}`));
    error.code = `${requestLabel}_network_error`;
    error.status = 502;
    error.cause = cause;
    throw error;
  }
  // OAuth endpoints answer an error as a string (`invalid_grant`), the Drive API as an object
  // ({ code, message, ... }), so `error` is either.
  const payload = /** @type {{ error?: any; error_description?: string } | null} */ (await response.json().catch(() => null));

  if (!response.ok) {
    const error = /** @type {CodedError} */ (new Error(
      payload?.error_description || payload?.error?.message || `${requestLabel} failed (${response.status}).`,
    ));
    error.code = googleErrorCode(payload, requestLabel);
    error.status = response.status;
    throw error;
  }

  return payload;
}

/**
 * @param {string} code
 * @returns {Promise<GoogleTokens>}
 */
async function exchangeCodeForTokens(code) {
  const config = requireGoogleDriveConfig();

  return fetchGoogleJson(
    GOOGLE_TOKEN_URL,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: config.googleDriveClientId,
        client_secret: config.googleDriveClientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: config.googleDriveRedirectUri,
      }),
    },
    "google_drive_token_exchange",
  );
}

/**
 * @param {string} refreshToken
 * @returns {Promise<GoogleTokens>}
 */
async function refreshAccessToken(refreshToken) {
  const config = requireGoogleDriveConfig();

  return fetchGoogleJson(
    GOOGLE_TOKEN_URL,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: config.googleDriveClientId,
        client_secret: config.googleDriveClientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
    },
    "google_drive_token_refresh",
  );
}

/** @param {string} token */
async function revokeGoogleToken(token) {
  if (!token) return;

  const response = await fetch(GOOGLE_REVOKE_URL, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ token }),
  });

  if (!response.ok) {
    const error = /** @type {CodedError} */ (new Error(`Google token revoke failed (${response.status}).`));
    error.code = "google_drive_revoke_failed";
    error.status = response.status;
    throw error;
  }
}

/**
 * @param {string} accessToken
 * @param {string} path
 * @param {RequestInit} [init]
 * @returns {Promise<any>}
 */
async function driveRequest(accessToken, path, init = {}) {
  const url = path.startsWith("http") ? path : `${GOOGLE_DRIVE_API_URL}${path}`;
  return fetchGoogleJson(
    url,
    {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers || {}),
      },
    },
    "google_drive_request",
  );
}

/**
 * @param {Supabase} supabase
 * @param {string} userId
 * @returns {Promise<DriveLink | null>}
 */
async function getStoredLink(supabase, userId) {
  const result = await supabase
    .from("user_google_drive_links")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();

  if (result.error) {
    throw result.error;
  }

  return result.data;
}

/**
 * @param {Supabase} supabase
 * @param {import('./types.js').Insert<'user_google_drive_links'>} row
 */
async function upsertStoredLink(supabase, row) {
  const result = await supabase
    .from("user_google_drive_links")
    .upsert(row, {
      onConflict: "user_id",
    })
    .select("*")
    .single();
  if (result.error) {
    throw result.error;
  }
  return result.data;
}

/** @param {DriveLink | null} link */
function toDriveStatus(link) {
  if (!link) {
    return {
      linked: false,
      scope: GOOGLE_DRIVE_SCOPE,
      folderStatus: "unlinked",
      folderId: null,
      folderName: null,
      googleDriveEmail: null,
      lastLinkedAt: null,
      lastCheckedAt: null,
      lastError: null,
    };
  }

  return {
    linked: true,
    scope: link.scope || GOOGLE_DRIVE_SCOPE,
    folderStatus: link.drive_folder_status || (link.drive_folder_id ? "ready" : "pending_creation"),
    folderId: link.drive_folder_id || null,
    folderName: link.drive_folder_name || null,
    googleDriveEmail: link.google_drive_email || null,
    lastLinkedAt: link.last_linked_at || null,
    lastCheckedAt: link.last_checked_at || null,
    lastError: link.last_error || null,
  };
}

/** @param {string} folderName */
function buildFolderSearchUrl(folderName) {
  const url = new URL(`${GOOGLE_DRIVE_API_URL}/files`);
  url.searchParams.set("q", `mimeType='${GOOGLE_DRIVE_FOLDER_MIME_TYPE}' and name='${folderName}' and trashed=false`);
  url.searchParams.set("spaces", "drive");
  url.searchParams.set("pageSize", "1");
  url.searchParams.set("fields", "files(id,name)");
  return url.toString();
}

/**
 * @param {string} accessToken
 * @param {string} folderName
 * @returns {Promise<DriveFile>}
 */
async function createFolder(accessToken, folderName) {
  return driveRequest(accessToken, "/files?fields=id,name", {
    method: "POST",
    body: JSON.stringify({
      name: folderName,
      mimeType: GOOGLE_DRIVE_FOLDER_MIME_TYPE,
    }),
  });
}

/**
 * @param {DriveLink} link
 * @param {Supabase} supabase
 */
async function getFreshDriveAccess(link, supabase) {
  const refreshToken = decryptSecret(link.encrypted_refresh_token);
  const tokens = await refreshAccessToken(refreshToken);

  // If Google rotated the refresh token, persist the new one immediately.
  if (tokens.refresh_token && tokens.refresh_token !== refreshToken && supabase) {
    const update = await supabase
      .from("user_google_drive_links")
      .update({ encrypted_refresh_token: encryptSecret(tokens.refresh_token) })
      .eq("user_id", link.user_id);
    if (update.error) {
      // Log but don't fail the request — the upload can still proceed with the new access token.
      console.error("Failed to persist rotated Google refresh token", {
        userId: link.user_id,
        message: update.error.message,
      });
    }
  }

  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token || refreshToken,
  };
}

/**
 * @param {Supabase} supabase
 * @param {string} userId
 * @param {string} accessToken
 */
async function ensureGoogleDriveFolderWithAccessToken(supabase, userId, accessToken) {
  const link = await getStoredLink(supabase, userId);
  if (!link) {
    const error = /** @type {CodedError} */ (new Error("Google Drive is not linked for this account."));
    error.code = "google_drive_not_linked";
    throw error;
  }

  const config = requireGoogleDriveConfig();
  /** @type {DriveFile | null} */
  let folder = null;

  if (link.drive_folder_id) {
    try {
      folder = await driveRequest(
        accessToken,
        `/files/${encodeURIComponent(link.drive_folder_id)}?fields=id,name,mimeType,trashed`,
        { method: "GET" },
      );
      if (folder?.mimeType !== GOOGLE_DRIVE_FOLDER_MIME_TYPE || folder?.trashed) {
        folder = null;
      }
    } catch (caught) {
      const error = /** @type {import('./types.js').CodedError} */ (caught);
      if (error.status !== 404) {
        throw error;
      }
    }
  }

  if (!folder) {
    const searchResult = await driveRequest(accessToken, buildFolderSearchUrl(config.googleDriveFolderName), {
      method: "GET",
    });
    folder = searchResult?.files?.[0] || null;
  }

  if (!folder) {
    folder = await createFolder(accessToken, config.googleDriveFolderName);
  }

  const updated = await upsertStoredLink(supabase, {
    user_id: userId,
    google_drive_email: link.google_drive_email,
    encrypted_refresh_token: link.encrypted_refresh_token,
    scope: link.scope || GOOGLE_DRIVE_SCOPE,
    drive_folder_id: folder.id,
    drive_folder_name: folder.name,
    drive_folder_status: "ready",
    last_linked_at: link.last_linked_at || new Date().toISOString(),
    last_checked_at: new Date().toISOString(),
    last_error: null,
  });

  return toDriveStatus(updated);
}

/** @param {{ userId: string; returnTo?: string | null }} options */
export function createGoogleDriveAuthorizationUrl({ userId, returnTo }) {
  const config = requireGoogleDriveConfig();
  const payload = JSON.stringify({
    userId,
    returnTo: normalizeReturnTo(returnTo),
    issuedAt: Date.now(),
    nonce: crypto.randomBytes(16).toString("hex"),
  });
  const encodedPayload = base64UrlEncode(payload);
  const encodedSignature = base64UrlEncode(signStatePayload(encodedPayload));
  const state = `${encodedPayload}.${encodedSignature}`;

  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set("client_id", config.googleDriveClientId);
  url.searchParams.set("redirect_uri", config.googleDriveRedirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_DRIVE_SCOPE);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);

  return {
    authorizationUrl: url.toString(),
    returnTo: normalizeReturnTo(returnTo),
    scope: GOOGLE_DRIVE_SCOPE,
  };
}

/**
 * @param {string | null | undefined} state
 * @returns {{ userId: string; returnTo?: string; issuedAt: number; nonce: string }}
 */
function parseGoogleDriveState(state) {
  if (!state || !state.includes(".")) {
    const error = /** @type {CodedError} */ (new Error("Missing or invalid Google Drive OAuth state."));
    error.code = "invalid_google_drive_state";
    throw error;
  }

  const [encodedPayload, encodedSignature] = state.split(".");
  const expected = signStatePayload(encodedPayload);
  const actual = base64UrlDecode(encodedSignature);

  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    const error = /** @type {CodedError} */ (new Error("Google Drive OAuth state verification failed."));
    error.code = "invalid_google_drive_state";
    throw error;
  }

  const payload = JSON.parse(base64UrlDecode(encodedPayload).toString("utf8"));
  if (!payload?.userId || !payload?.issuedAt) {
    const error = /** @type {CodedError} */ (new Error("Google Drive OAuth state payload is incomplete."));
    error.code = "invalid_google_drive_state";
    throw error;
  }

  if (Date.now() - payload.issuedAt > OAUTH_STATE_MAX_AGE_MS) {
    const error = /** @type {CodedError} */ (new Error("Google Drive OAuth state has expired."));
    error.code = "expired_google_drive_state";
    throw error;
  }

  return payload;
}

/**
 * @param {import('./types.js').Supabase} supabase
 * @param {string} userId
 */
export async function getGoogleDriveStatus(supabase, userId) {
  return toDriveStatus(await getStoredLink(supabase, userId));
}

/**
 * @param {import('./types.js').Supabase} supabase
 * @param {string} userId
 */
export async function ensureGoogleDriveFolderForUser(supabase, userId) {
  const link = await getStoredLink(supabase, userId);
  if (!link) {
    const error = /** @type {CodedError} */ (new Error("Google Drive is not linked for this account."));
    error.code = "google_drive_not_linked";
    throw error;
  }

  const { accessToken } = await getFreshDriveAccess(link, supabase);
  return ensureGoogleDriveFolderWithAccessToken(supabase, userId, accessToken);
}

/** @param {string | null | undefined} origin */
export function getAllowedBrowserOrigin(origin) {
  if (!origin || !getConfig().allowedOrigins.includes(origin)) {
    return null;
  }

  return origin;
}

/**
 * @param {Supabase} supabase
 * @param {{ state?: string | null; code?: string | null; error?: string | null }} callback
 */
export async function completeGoogleDriveLink(supabase, { state, code, error: oauthError }) {
  const payload = parseGoogleDriveState(state);
  const redirectUrl = new URL(normalizeReturnTo(payload.returnTo));

  if (oauthError) {
    redirectUrl.searchParams.set("gdrive", "error");
    redirectUrl.searchParams.set("gdrive_message", oauthError);
    return { redirectUrl: redirectUrl.toString() };
  }

  // The callback route answers 400 when there's neither a code nor an OAuth error.
  const tokenPayload = await exchangeCodeForTokens(/** @type {string} */ (code));
  if (!tokenPayload.refresh_token) {
    const error = /** @type {CodedError} */ (new Error("Google did not return a refresh token; relink with consent."));
    error.code = "missing_google_drive_refresh_token";
    throw error;
  }

  await upsertStoredLink(supabase, {
    user_id: payload.userId,
    google_drive_email: null,
    encrypted_refresh_token: encryptSecret(tokenPayload.refresh_token),
    scope: tokenPayload.scope || GOOGLE_DRIVE_SCOPE,
    drive_folder_id: null,
    drive_folder_name: null,
    drive_folder_status: "pending_creation",
    last_linked_at: new Date().toISOString(),
    last_checked_at: null,
    last_error: null,
  });

  try {
    await ensureGoogleDriveFolderWithAccessToken(supabase, payload.userId, tokenPayload.access_token);
    redirectUrl.searchParams.set("gdrive", "connected");
  } catch (caught) {
    const error = /** @type {import('./types.js').CodedError} */ (caught);
    await upsertStoredLink(supabase, {
      user_id: payload.userId,
      google_drive_email: null,
      encrypted_refresh_token: encryptSecret(tokenPayload.refresh_token),
      scope: tokenPayload.scope || GOOGLE_DRIVE_SCOPE,
      drive_folder_id: null,
      drive_folder_name: null,
      drive_folder_status: "error",
      last_linked_at: new Date().toISOString(),
      last_checked_at: new Date().toISOString(),
      last_error: error.message,
    });
    redirectUrl.searchParams.set("gdrive", "connected");
    redirectUrl.searchParams.set("gdrive_folder", "pending");
    // The folder error stays in last_error (shown in the user's settings); the URL carries no text.
  }

  return { redirectUrl: redirectUrl.toString() };
}

/**
 * @param {import('./types.js').Supabase} supabase
 * @param {string} userId
 */
export async function disconnectGoogleDriveForUser(supabase, userId) {
  const link = await getStoredLink(supabase, userId);
  if (!link) {
    return toDriveStatus(null);
  }

  try {
    await revokeGoogleToken(decryptSecret(link.encrypted_refresh_token));
  } catch (caught) {
    const error = /** @type {import('./types.js').CodedError} */ (caught);
    console.error("Google Drive token revoke failed", {
      userId,
      code: error.code,
      message: error.message,
    });
  }

  const result = await supabase.from("user_google_drive_links").delete().eq("user_id", userId);
  if (result.error) {
    throw result.error;
  }

  return toDriveStatus(null);
}

/** @param {string} input */
function sanitizeFileName(input) {
  return input
    // eslint-disable-next-line no-control-regex -- stripping control characters from a file name is the point
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

/**
 * @param {string | null | undefined} title
 * @param {number | string | null | undefined} year
 */
function buildPdfName(title, year) {
  const base = sanitizeFileName(`${title || "refhub-paper"}${year ? ` ${year}` : ""}`);
  return `${base || "refhub-paper"}.pdf`;
}

/**
 * @param {string} url
 * @param {string} via
 * @param {number} maxBytes
 * @param {string | null | undefined} sourceUrl
 * @param {Record<string, string>} [requestHeaders]
 * @returns {Promise<Buffer>}
 */
async function fetchPdfBufferForDrive(url, via, maxBytes, sourceUrl, requestHeaders = {}) {
  console.log("[drive] fetching PDF server-side", { fetchUrl: redactUrl(url), via });
  // Use a browser-like User-Agent when forwarding session headers (cookies/referer).
  // Some CDNs (e.g. ScienceDirect S3 presigned URLs) return an HTML gate page
  // to bot-identified User-Agents regardless of the auth token in the URL.
  const userAgent = Object.keys(requestHeaders).length > 0
    ? "Mozilla/5.0 (compatible; RefHub/1.0; +https://refhub.io)"
    : "RefHubBot/1.0 (+https://refhub.io)";
  // Every hop, redirects included, must be on the public internet (src/safeFetch.js).
  const response = await safeFetch(url, {
    method: "GET",
    headers: {
      "accept": "application/pdf,application/octet-stream,*/*;q=0.8",
      "user-agent": userAgent,
      ...requestHeaders,
    },
  });

  const contentType = response.headers.get("content-type") || "";
  const contentLength = response.headers.get("content-length") || "unknown";
  console.log("[drive] PDF fetch response", { status: response.status, contentType, contentLength, finalUrl: redactUrl(response.finalUrl), via });

  if (!response.ok) {
    throw new Error(`Failed to fetch PDF source (${response.status})${via === "unpaywall" ? " via Unpaywall" : ""}.`);
  }

  if (Number(contentLength) && Number(contentLength) > maxBytes) {
    throw new Error(`PDF exceeds upload limit (${maxBytes} bytes).`);
  }

  const isPdfContentType = /pdf|octet-stream/i.test(contentType);
  const isPdfUrl = /\.pdf(\?|$)|\/e?pdf(direct|ft)?[/?]/i.test(sourceUrl || url);
  if (/text\/html/i.test(contentType)) {
    const html = (await readBodyCapped(response, 5 * 1024 * 1024)).toString("utf8");
    const resolvedPdfUrl = resolvePdfUrlFromHtml(html, response.finalUrl || url);
    if (resolvedPdfUrl && resolvedPdfUrl !== url) {
      console.log("[drive] resolved PDF from HTML wrapper", { wrapperUrl: redactUrl(url), resolvedPdfUrl: redactUrl(resolvedPdfUrl) });
      return fetchPdfBufferForDrive(resolvedPdfUrl, `${via}:resolved-wrapper`, maxBytes, resolvedPdfUrl, requestHeaders);
    }
    throw new Error("RefHub could not confirm that the source URL returned a PDF.");
  }

  if (!isPdfContentType && !isPdfUrl) {
    throw new Error("RefHub could not confirm that the source URL returned a PDF.");
  }

  const pdfBuffer = await readBodyCapped(response, maxBytes);
  console.log("[drive] PDF buffered", { bytes: pdfBuffer.length });
  return pdfBuffer;
}

/**
 * @param {string | null | undefined} cookieHeader
 * @param {string | null | undefined} referer
 * @returns {Record<string, string>}
 */
function buildSourceRequestHeaders(cookieHeader, referer) {
  return {
    ...(cookieHeader ? { cookie: cookieHeader } : {}),
    ...(referer ? { referer } : {}),
  };
}

/**
 * @param {string} html
 * @param {string} baseUrl
 */
function resolvePdfUrlFromHtml(html, baseUrl) {
  const patterns = [
    /<iframe[^>]+src=["']([^"'#?]+\.pdf(?:\?[^"']*)?)["']/i,
    /<(?:embed|object)[^>]+(?:src|data)=["']([^"'#?]+\.pdf(?:\?[^"']*)?)["']/i,
    /["'](https?:\/\/[^"'#?]+\.pdf(?:\?[^"']*)?)["']/i,
    /["'](\/[^"'#?]+\.pdf(?:\?[^"']*)?)["']/i,
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (!match?.[1]) {
      continue;
    }

    try {
      return new URL(match[1], baseUrl).toString();
    } catch {
      continue;
    }
  }

  return "";
}


/** @param {unknown} text */
function extractDoiFromText(text) {
  const str = String(text || "");
  // Prefer the explicit "Digital Object Identifier" label which is the paper's own DOI
  const explicit = str.match(/digital\s+object\s+identifier\s+(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)/i);
  if (explicit) return explicit[1].replace(/[)>.,;]+$/, "").toLowerCase();
  // DOI: label
  const doiLabel = str.match(/\bDOI:\s*(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)/i);
  if (doiLabel) return doiLabel[1].replace(/[)>.,;]+$/, "").toLowerCase();
  // Fallback: first match anywhere
  const match = str.match(/\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+\b/i);
  return match ? match[0].replace(/[)>.,;]+$/, "").toLowerCase() : "";
}

/** @param {unknown} text */
function guessTitleFromPdfText(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .filter((line) =>
      !/^(abstract|index terms|keywords)\b/i.test(line) &&
      !/(authorized licensed use limited to|personal use is permitted|ieee xplore|digital object identifier|doi:|©|\bcopyright\b)/i.test(line) &&
      !/^(?:\d+\s+)?(?:IEEE|ACM)\s+(?:TRANSACTIONS|JOURNAL|LETTERS|ACCESS|MAGAZINE|SENSORS)/i.test(line) &&
      !/^(?:vol\.|proceedings|proc\.)\b/i.test(line)
    )
    .slice(0, 12);

  const candidates = lines.filter((line) => line.length >= 20 && line.length <= 250);
  candidates.sort((left, right) => right.length - left.length);
  return candidates[0] || "";
}

/** @param {unknown} text */
function extractAuthorsFromText(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const abstractIdx = lines.findIndex((l) => /^abstract[—–\-:]/i.test(l));
  const searchLines = abstractIdx > 0 ? lines.slice(0, abstractIdx) : lines.slice(0, 20);

  for (const line of searchLines) {
    if (line.length < 5 || line.length > 300) continue;
    if (/\b(abstract|introduction|keywords|index|vol\.|ieee|acm|transactions|journal|conference|copyright|received|accepted|doi:|©)\b/i.test(line)) continue;
    if (/^\d/.test(line)) continue;

    const normalized = line.replace(/,?\s+and\s+/gi, ", ");
    const parts = normalized.split(/,\s+/).map((p) => p.trim()).filter(Boolean);
    // Each part should look like a proper name: 1–4 capitalized words (with optional periods for initials)
    const nameRegex = /^[A-Z][a-zÀ-ÖØ-öø-ÿ]+(\s+[A-Z][a-zÀ-ÖØ-öø-ÿ.]+){0,3}$/;
    if (parts.length >= 2 && parts.every((p) => nameRegex.test(p))) {
      return parts;
    }
  }

  return [];
}

/** @param {unknown} text */
function extractYearFromText(text) {
  const str = String(text || "");
  // Year embedded in DOI (e.g. 10.1109/TVCG.2024.3514858)
  const doi = extractDoiFromText(str);
  if (doi) {
    const doiYear = doi.match(/\.(20\d{2}|19\d{2})\./);
    if (doiYear) return parseInt(doiYear[1], 10);
  }
  // Journal header: "VOL. X, NO. X, MONTH YEAR"
  const volMatch = str.match(/VOL\.\s*\d+[^)]*?(20\d{2}|19\d{2})/i);
  if (volMatch) return parseInt(volMatch[1], 10);
  // "MONTH YEAR" in first few lines
  const monthYear = str.match(/\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2}|19\d{2})\b/i);
  if (monthYear) return parseInt(monthYear[1], 10);
  // Copyright line
  const copyright = str.match(/©\s*(20\d{2}|19\d{2})/);
  if (copyright) return parseInt(copyright[1], 10);
  return null;
}

/** @param {unknown} text */
function extractJournalFromText(text) {
  const lines = String(text || "").split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);

  for (const line of lines.slice(0, 8)) {
    // Strip leading page number (e.g. "1932 IEEE TRANSACTIONS...")
    const stripped = line.replace(/^\d+\s+/, "");
    if (/^(?:IEEE|ACM)\s+(?:TRANSACTIONS|JOURNAL|LETTERS|ACCESS|MAGAZINE|SENSORS)/i.test(stripped)) {
      return stripped.replace(/,?\s+VOL\..*$/i, "").trim();
    }
    if (/^(?:PROCEEDINGS|PROC\.)\s+OF\b/i.test(line)) {
      return line.replace(/,?\s*\d{4}.*$/, "").trim();
    }
  }

  return "";
}

/** @param {Buffer} pdfBuffer */
export async function extractPdfMetadataFromBuffer(pdfBuffer) {
  // Lazy dynamic import: esbuild compiles this function as CJS, and a dynamic import() inside an
  // async function becomes Promise.resolve(require("pdf-parse")) there. pdf-parse is external (it
  // loads pdf.js's worker file at runtime), so it resolves from node_modules.
  // pdf-parse 2's API is the PDFParse class; calling the module as a function (pdf-parse 1) throws,
  // and the catch below would turn that into empty metadata without a word: the test reads a real PDF.
  let text = "";
  /** @type {import("pdf-parse").PDFParse | null} */
  let parser = null;
  try {
    const { PDFParse } = await import("pdf-parse");
    parser = new PDFParse({ data: pdfBuffer });
    const result = await parser.getText({ first: 1 });
    text = result.text || "";
  } catch {
    // Malformed, encrypted, or parsing unavailable — return what we can.
  } finally {
    await parser?.destroy().catch(() => {});
  }

  return {
    doi: extractDoiFromText(text),
    title: guessTitleFromPdfText(text),
    authors: extractAuthorsFromText(text),
    year: extractYearFromText(text),
    journal: extractJournalFromText(text),
    firstPageText: text,
  };
}

/** @param {{ sourceUrl: string; cookieHeader?: string | null; referer?: string | null; maxBytes?: number }} options */
export async function fetchPdfSourceBuffer({ sourceUrl, cookieHeader, referer, maxBytes }) {
  await assertPublicUrl(sourceUrl);
  return fetchPdfBufferForDrive(
    sourceUrl,
    "source",
    maxBytes || getConfig().googleDriveMaxUploadBytes,
    sourceUrl,
    buildSourceRequestHeaders(cookieHeader, referer),
  );
}

/**
 * @param {string} accessToken
 * @param {string | null} folderId
 * @param {string} filename
 * @param {Buffer} pdfBuffer
 * @returns {Promise<DriveFile>}
 */
async function uploadDriveFile(accessToken, folderId, filename, pdfBuffer) {
  const boundary = `refhub-${crypto.randomBytes(12).toString("hex")}`;
  const metadata = JSON.stringify({
    name: filename,
    parents: [folderId],
  });
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`, "utf8"),
    Buffer.from(`--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`, "utf8"),
    pdfBuffer,
    Buffer.from(`\r\n--${boundary}--`, "utf8"),
  ]);

  return fetchGoogleJson(
    `${GOOGLE_DRIVE_UPLOAD_URL}?uploadType=multipart&fields=id,name,webViewLink,webContentLink,mimeType,parents`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "content-type": `multipart/related; boundary=${boundary}`,
      },
      body,
    },
    "google_drive_upload",
  );
}

/**
 * @param {Supabase} supabase
 * @param {PdfAssetRecord} record
 */
async function upsertPdfAssetRecord(supabase, record) {
  // Vault-level records have a full unique constraint on (vault_publication_id, storage_provider)
  // and can use the standard upsert path.
  if (record.vault_publication_id) {
    const result = await supabase
      .from("publication_pdf_assets")
      .upsert(record, { onConflict: "vault_publication_id,storage_provider" })
      .select("*")
      .single();

    if (result.error) throw result.error;
    return result.data;
  }

  // Publication-level records use a partial unique index
  // (publication_id, storage_provider) WHERE vault_publication_id IS NULL.
  // PostgREST can't reference partial indexes by column names in ON CONFLICT,
  // so we do a manual select → update/insert instead.
  const { data: existing, error: selectError } = await supabase
    .from("publication_pdf_assets")
    .select("id")
    // Only publication-level records get here, and upsertPublicationLevelPdfAssetRecord() requires an id.
    .eq("publication_id", /** @type {string} */ (record.publication_id))
    .eq("storage_provider", record.storage_provider)
    .is("vault_publication_id", null)
    .maybeSingle();

  if (selectError) throw selectError;

  if (existing) {
    const { data, error } = await supabase
      .from("publication_pdf_assets")
      .update(record)
      .eq("id", existing.id)
      .select("*")
      .single();
    if (error) throw error;
    return data;
  }

  const { data, error } = await supabase
    .from("publication_pdf_assets")
    .insert(record)
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

/**
 * @param {Supabase} supabase
 * @param {PdfAssetRecord} record
 */
async function upsertPublicationLevelPdfAssetRecord(supabase, record) {
  if (!record.publication_id) {
    return null;
  }

  return upsertPdfAssetRecord(supabase, {
    ...record,
    vault_publication_id: null,
  });
}

/**
 * @param {Supabase} supabase
 * @param {PdfAssetRecord} record
 */
async function upsertVaultAndPublicationPdfAssetRecords(supabase, record) {
  const vaultRecord = await upsertPdfAssetRecord(supabase, record);
  const publicationRecord = await upsertPublicationLevelPdfAssetRecord(supabase, record);

  return { vaultRecord, publicationRecord };
}

/**
 * @param {string | null | undefined} doi
 * @param {string} fallbackUrl
 * @returns {Promise<{ url: string; via: string }>}
 */
async function resolveOpenAccessPdfUrl(doi, fallbackUrl) {
  if (!doi) {
    return { url: fallbackUrl, via: "source" };
  }

  try {
    const response = await fetch(
      `https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=refhub-bot@refhub.io`,
      { headers: { "user-agent": "RefHubBot/1.0 (+https://refhub.io)" } },
    );

    if (!response.ok) {
      console.log("[drive] unpaywall lookup failed", { doi, status: response.status });
      return { url: fallbackUrl, via: "source" };
    }

    const data = /** @type {{ is_oa?: boolean; best_oa_location?: { url_for_pdf?: string; url_for_landing_page?: string } } | null} */ (await response.json());
    const oaUrl = data?.best_oa_location?.url_for_pdf || data?.best_oa_location?.url_for_landing_page;
    console.log("[drive] unpaywall result", { doi, isOa: data?.is_oa, oaUrl });

    if (oaUrl && oaUrl !== fallbackUrl) {
      return { url: oaUrl, via: "unpaywall" };
    }
  } catch (caught) {
    const err = /** @type {import('./types.js').CodedError} */ (caught);
    console.log("[drive] unpaywall error", { doi, message: err.message });
  }

  return { url: fallbackUrl, via: "source" };
}

/**
 * @param {{
 *   supabase: Supabase;
 *   userId: string;
 *   publicationId?: string | null;
 *   vaultPublicationId?: string | null;
 *   title?: string | null;
 *   year?: number | string | null;
 *   doi?: string | null;
 *   sourceUrl: string;
 *   cookieHeader?: string | null;
 *   referer?: string | null;
 *   pdfBuffer?: Buffer | null;
 * }} options
 */
export async function uploadPdfToGoogleDriveForUser({
  supabase,
  userId,
  publicationId,
  vaultPublicationId,
  title,
  year,
  doi,
  sourceUrl,
  cookieHeader,
  referer,
  pdfBuffer: suppliedBuffer,
}) {
  const link = await getStoredLink(supabase, userId);
  if (!link) {
    return {
      attempted: false,
      stored: false,
      provider: "google_drive",
      code: "google_drive_not_linked",
      message: "Google Drive is not linked for this user.",
    };
  }

  console.log("[drive] upload attempt", {
    userId,
    doi,
    sourceUrl: sourceUrl ? redactUrl(sourceUrl) : null,
    title,
    year,
    clientSupplied: Boolean(suppliedBuffer),
    hasCookieHeader: Boolean(cookieHeader),
    referer: referer ? redactUrl(referer) : null,
  });

  try {
    const folder = await ensureGoogleDriveFolderForUser(supabase, userId);
    console.log("[drive] folder ready", { folderId: folder.folderId, folderName: folder.folderName });

    const { accessToken } = await getFreshDriveAccess(link, supabase);
    const config = requireGoogleDriveConfig();

    let resolvedSourceUrl = sourceUrl;
    /** @type {Buffer} */
    let pdfBuffer;
    if (suppliedBuffer) {
      // Extension fetched the PDF using the user's browser session (institutional access)
      pdfBuffer = suppliedBuffer;
      console.log("[drive] using client-supplied PDF buffer", { bytes: pdfBuffer.length });
    } else {
      const { url: fetchUrl, via } = await resolveOpenAccessPdfUrl(doi, sourceUrl);
      resolvedSourceUrl = fetchUrl;
      await assertPublicUrl(fetchUrl);
      // Always forward session headers on the first attempt.  Some CDNs
      // (e.g. ScienceDirect S3 presigned URLs) serve an HTML gate page to
      // requests without the originating Referer / cookies even though the
      // AWS signature is present.  Sending them upfront avoids a wasted
      // round-trip and makes the retry path only needed for Unpaywall fallbacks.
      const sourceHeaders = buildSourceRequestHeaders(cookieHeader, referer);
      try {
        pdfBuffer = await fetchPdfBufferForDrive(fetchUrl, via, config.googleDriveMaxUploadBytes, sourceUrl, sourceHeaders);
      } catch (caught) {
        const error = /** @type {import('./types.js').CodedError} */ (caught);
        if (sourceUrl && sourceUrl !== fetchUrl) {
          console.log("[drive] source fetch retry after unpaywall failure", {
            sourceUrl: redactUrl(sourceUrl),
            message: error.message,
            hasCookieHeader: Boolean(cookieHeader),
            referer: referer ? redactUrl(referer) : null,
          });
          await assertPublicUrl(sourceUrl);
          resolvedSourceUrl = sourceUrl;
          pdfBuffer = await fetchPdfBufferForDrive(
            sourceUrl,
            "source-after-unpaywall",
            config.googleDriveMaxUploadBytes,
            sourceUrl,
            sourceHeaders,
          );
        } else {
          throw error;
        }
      }
    }

    if (pdfBuffer.length > config.googleDriveMaxUploadBytes) {
      throw new Error(`PDF exceeds upload limit (${config.googleDriveMaxUploadBytes} bytes).`);
    }

    const filename = buildPdfName(title, year);
    const uploaded = await uploadDriveFile(accessToken, folder.folderId, filename, pdfBuffer);
    console.log("[drive] uploaded to Drive", { fileId: uploaded.id, filename, webViewLink: uploaded.webViewLink });

    const driveUrl = uploaded.webViewLink || uploaded.webContentLink || null;

    await upsertVaultAndPublicationPdfAssetRecords(supabase, {
      user_id: userId,
      publication_id: publicationId,
      vault_publication_id: vaultPublicationId,
      storage_provider: "google_drive",
      source_pdf_url: resolvedSourceUrl,
      stored_pdf_url: driveUrl,
      stored_file_id: uploaded.id,
      status: "stored",
      error_message: null,
    });

    return {
      attempted: true,
      stored: true,
      provider: "google_drive",
      fileId: uploaded.id,
      folderId: folder.folderId,
      folderName: folder.folderName,
      driveUrl,
      sourceUrl: resolvedSourceUrl,
    };
  } catch (caught) {
    const error = /** @type {import('./types.js').CodedError} */ (caught);
    console.error("[drive] upload failed", { userId, sourceUrl, code: error.code, message: error.message });

    await upsertVaultAndPublicationPdfAssetRecords(supabase, {
      user_id: userId,
      publication_id: publicationId,
      vault_publication_id: vaultPublicationId,
      storage_provider: "google_drive",
      source_pdf_url: sourceUrl,
      stored_pdf_url: null,
      stored_file_id: null,
      status: "failed",
      error_message: error.message,
    });

    return {
      attempted: true,
      stored: false,
      provider: "google_drive",
      code: error.code || "google_drive_upload_failed",
      message: error.message,
    };
  }
}

/**
 * Creates a Google Drive resumable upload session and returns the upload URL.
 * The caller will PUT the PDF bytes directly to that URL,
 * bypassing Netlify entirely — no body size limit, no IP-based CDN blocking.
 * @param {Supabase} supabase
 * @param {string} userId
 * @param {{ title?: string | null; year?: number | string | null; origin?: string | null }} [file]
 */
export async function createDriveResumableSession(supabase, userId, { title, year, origin } = {}) {
  const link = await getStoredLink(supabase, userId);
  if (!link) {
    return null;
  }

  const { accessToken } = await getFreshDriveAccess(link, supabase);
  const folder = await ensureGoogleDriveFolderForUser(supabase, userId);
  const filename = buildPdfName(title, year);

  const allowedOrigin = getAllowedBrowserOrigin(origin);
  const response = await fetch(
    `${GOOGLE_DRIVE_UPLOAD_URL}?uploadType=resumable&fields=id,name,webViewLink,webContentLink`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(allowedOrigin ? { Origin: allowedOrigin } : {}),
        "Content-Type": "application/json",
        "X-Upload-Content-Type": "application/pdf",
      },
      body: JSON.stringify({
        name: filename,
        mimeType: "application/pdf",
        parents: [folder.folderId],
      }),
    },
  );

  if (!response.ok) {
    const err = /** @type {CodedError} */ (new Error(`Drive resumable session creation failed (${response.status}).`));
    err.code = "drive_session_failed";
    throw err;
  }

  const uploadUrl = response.headers.get("location");
  if (!uploadUrl) {
    throw new Error("Drive did not return an upload URL.");
  }

  return { upload_url: uploadUrl, file_name: filename };
}

/**
 * Records a browser-completed Drive upload in the database.
 * Called after the client has PUT the bytes directly to the Drive upload URL.
 * @param {Supabase} supabase
 * @param {{ userId: string; publicationId?: string | null; vaultPublicationId?: string | null; fileId: string; webViewLink?: string | null; sourceUrl?: string | null }} upload
 */
export async function recordBrowserDriveUpload(supabase, {
  userId,
  publicationId,
  vaultPublicationId,
  fileId,
  webViewLink,
  sourceUrl,
}) {
  await upsertVaultAndPublicationPdfAssetRecords(supabase, {
    user_id: userId,
    publication_id: publicationId,
    vault_publication_id: vaultPublicationId,
    storage_provider: "google_drive",
    source_pdf_url: sourceUrl || null,
    stored_pdf_url: webViewLink || null,
    stored_file_id: fileId,
    status: "stored",
    error_message: null,
  });

  return {
    attempted: true,
    stored: true,
    provider: "google_drive",
    fileId,
    driveUrl: webViewLink || null,
    sourceUrl: sourceUrl || null,
  };
}

// ─── PDF download (#26) ──────────────────────────────────────────────────────
//
// A client downloads a Drive PDF through the API, never with a Google token of its own: the
// drive.file scope covers every file refhub made in that Drive, read and write, not just one. The
// API route checks access and hands back a short-lived, signed link for one file; the streaming
// function (functions/pdf-content.mjs) checks the link and streams the bytes with the file owner's
// token, which stays on the server.

export const PDF_CONTENT_TICKET_TTL_MS = 60 * 1000;
/** Netlify's limit on a streamed function response. */
export const MAX_STREAMED_PDF_BYTES = 20 * 1024 * 1024;
const DRIVE_FILE_ID = /^[A-Za-z0-9_-]{10,200}$/;

/** @param {string} payload */
function signPdfContentTicket(payload) {
  const config = requireGoogleDriveConfig();
  // Its own key, derived from the state secret, so a ticket can't pass as OAuth state or back.
  return crypto
    .createHmac("sha256", getKey(`pdf-content-ticket:${config.googleDriveStateSecret}`))
    .update(payload)
    .digest();
}

/**
 * A signed link payload for one Drive file of one user, valid for PDF_CONTENT_TICKET_TTL_MS.
 * @param {{ userId: string; fileId: string; filename?: string | null }} target
 * @param {number} [now]
 */
export function createPdfContentTicket({ userId, fileId, filename = null }, now = Date.now()) {
  const payload = base64UrlEncode(JSON.stringify({ u: userId, f: fileId, n: filename, e: now + PDF_CONTENT_TICKET_TTL_MS }));
  return `${payload}.${base64UrlEncode(signPdfContentTicket(payload))}`;
}

/**
 * The ticket's file and user, or null if it's malformed, forged or expired.
 * @param {unknown} ticket
 * @param {number} [now]
 * @returns {{ userId: string; fileId: string; filename: string | null } | null}
 */
export function verifyPdfContentTicket(ticket, now = Date.now()) {
  if (typeof ticket !== "string" || ticket.length > 2000) return null;
  const parts = ticket.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [payload, signature] = parts;
  const expected = signPdfContentTicket(payload);
  const given = base64UrlDecode(signature);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  let data;
  try {
    data = JSON.parse(base64UrlDecode(payload).toString("utf8"));
  } catch {
    return null;
  }
  if (typeof data?.u !== "string" || typeof data?.f !== "string" || !DRIVE_FILE_ID.test(data.f)) return null;
  if (typeof data.e !== "number" || data.e < now) return null;
  return { userId: data.u, fileId: data.f, filename: typeof data.n === "string" ? data.n : null };
}

/**
 * The Drive file id in a stored asset: its stored_file_id, or the id in its Drive URL.
 * @param {{ stored_file_id?: string | null; stored_pdf_url?: string | null } | null | undefined} asset
 */
export function driveFileIdOf(asset) {
  const candidate = asset?.stored_file_id
    || /\/file\/d\/([A-Za-z0-9_-]+)/.exec(asset?.stored_pdf_url ?? "")?.[1]
    || /[?&]id=([A-Za-z0-9_-]+)/.exec(asset?.stored_pdf_url ?? "")?.[1]
    || null;
  return candidate && DRIVE_FILE_ID.test(candidate) ? candidate : null;
}

/**
 * @param {import('./types.js').Supabase} supabase
 * @param {string} userId
 */
async function getDriveAccessTokenForUser(supabase, userId) {
  requireGoogleDriveConfig();
  const link = await getStoredLink(supabase, userId);
  if (!link?.encrypted_refresh_token) {
    const error = /** @type {CodedError} */ (new Error("Google Drive isn't linked for this account."));
    error.code = "google_drive_not_linked";
    error.status = 409;
    throw error;
  }
  const { accessToken } = await getFreshDriveAccess(link, supabase);
  return accessToken;
}

/**
 * The file's name, type, size and whether it's in the trash, read with the user's own token.
 * @param {import('./types.js').Supabase} supabase
 * @param {string} userId
 * @param {string} fileId
 * @returns {Promise<{ id?: string; name?: string; mimeType?: string; size?: string; trashed?: boolean; modifiedTime?: string }>}
 */
export async function getDriveFileMetadataForUser(supabase, userId, fileId) {
  const accessToken = await getDriveAccessTokenForUser(supabase, userId);
  return driveRequest(accessToken, `/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size,trashed,modifiedTime`);
}

/**
 * Google's response for the file's content (alt=media), with a streaming body.
 * @param {Supabase} supabase
 * @param {string} userId
 * @param {string} fileId
 */
export async function openDriveFileForUser(supabase, userId, fileId) {
  const accessToken = await getDriveAccessTokenForUser(supabase, userId);
  return fetch(`${GOOGLE_DRIVE_API_URL}/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}
