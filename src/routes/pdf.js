import { resolveVaultAccess, vaultAccessErrorMessage } from "../auth.js";
import {
  MAX_STREAMED_PDF_BYTES,
  PDF_CONTENT_TICKET_TTL_MS,
  createDriveResumableSession,
  createPdfContentTicket,
  driveFileIdOf,
  extractPdfMetadataFromBuffer,
  fetchPdfSourceBuffer,
  getDriveFileMetadataForUser,
  recordBrowserDriveUpload,
  uploadPdfToGoogleDriveForUser,
} from "../google-drive.js";
import { errorResponse, json, parseJsonBody } from "../http.js";
import { READABLE_PAPERS } from "./utils.js";
import { redactUrl } from "../safeFetch.js";

// Raw application/pdf bodies are no longer accepted anywhere — client-held bytes
// always go through the resumable session flow (PUT directly to Google Drive,
// bypassing this function entirely), regardless of size. This only matches the
// vault-item /pdf route, which still accepts a JSON { source_url } body for
// server-side fetches; the publications/pdf route was raw-bytes-only and has
// been replaced outright by /publications/:publicationId/pdf/session + /complete.
/**
 * @param {string[]} route
 * @param {string | undefined} method
 */
export function isVaultItemPdfUploadRoute(route, method) {
  if (method !== "POST") {
    return false;
  }

  return (
    (route.length === 6 && route[0] === "google-drive" && route[1] === "vaults" && route[3] === "items" && route[5] === "pdf") ||
    (route.length === 5 && route[0] === "vaults" && route[2] === "items" && route[4] === "pdf")
  );
}

/**
 * @param {import('../types.js').NetlifyEvent} event
 * @param {import('../types.js').RequestContext} context
 */
export function rejectRawPdfBodyIfPresent(event, context) {
  const contentType = getHeader(event, "content-type") || "";
  if (!/application\/pdf|application\/octet-stream/i.test(contentType)) {
    return null;
  }

  return errorResponse(
    410,
    "raw_pdf_upload_removed",
    "Raw application/pdf request bodies are no longer accepted on this route. Use the resumable Drive upload flow instead: POST .../pdf/session, PUT the bytes to the returned upload_url, then POST .../pdf/complete.",
    context.requestId,
    { resumable_session_path_suffix: "/pdf/session" },
  );
}

/**
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 * @param {import('../types.js').Principal} _principal The route table passes it; this route reads no vault.
 */
export async function handlePdfMetadataRoute(context, event, _principal) {
  const parsedBody = parseJsonBody(event);
  if (!parsedBody.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const sourceUrl = typeof parsedBody.value?.source_url === "string" ? parsedBody.value.source_url.trim() : "";
  const cookieHeader = typeof parsedBody.value?.cookie_header === "string" ? parsedBody.value.cookie_header.trim() : "";
  const referer = typeof parsedBody.value?.referer === "string" ? parsedBody.value.referer.trim() : "";
  if (!sourceUrl) {
    return errorResponse(400, "invalid_source_url", "Body must include a non-empty source_url", context.requestId);
  }

  let pdfBuffer;
  try {
    pdfBuffer = await fetchPdfSourceBuffer({
      sourceUrl,
      cookieHeader,
      referer,
      maxBytes: 10 * 1024 * 1024,
    });
  } catch (caught) {
    const fetchErr = /** @type {Error} */ (caught);
    // PDF not accessible from the server (e.g. institutional IP auth, 403, etc.).
    // Return empty metadata with a note rather than letting this throw a 500 —
    // the extension already handles null/empty metadata gracefully.
    console.log("[pdf-metadata] PDF fetch failed, returning empty metadata", { sourceUrl: redactUrl(sourceUrl), message: fetchErr.message });
    return json(200, {
      data: { doi: null, title: null, authors: [], year: null, journal: null, text_excerpt: "" },
      meta: { request_id: context.requestId, source_url: sourceUrl, fetch_skipped: true, fetch_error: fetchErr.message },
    });
  }

  const metadata = await extractPdfMetadataFromBuffer(pdfBuffer);

  return json(200, {
    data: {
      doi: metadata.doi || null,
      title: metadata.title || null,
      authors: metadata.authors || [],
      year: metadata.year || null,
      journal: metadata.journal || null,
      text_excerpt: metadata.firstPageText ? metadata.firstPageText.slice(0, 2000) : "",
    },
    meta: {
      request_id: context.requestId,
      source_url: sourceUrl,
    },
  });
}

/**
 * @param {import('../types.js').NetlifyEvent} event
 * @param {string} name
 */
function getHeader(event, name) {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(event.headers || {})) {
    if (key.toLowerCase() === target) return value;
  }
  return null;
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 * @param {string} vaultId
 * @param {string} itemId
 */
export async function handleUploadItemPdf(supabase, principal, context, event, vaultId, itemId) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const { data: vaultPub, error: vpError } = await supabase
    .from("vault_publications")
    .select("id, original_publication_id, title, year, doi")
    .eq("id", itemId)
    .eq("vault_id", vaultId)
    .single();

  if (vpError || !vaultPub) {
    return errorResponse(404, "item_not_found", "Vault item not found", context.requestId);
  }

  const parsedBody = parseJsonBody(event);
  if (!parsedBody.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const sourceUrl = typeof parsedBody.value?.source_url === "string" ? parsedBody.value.source_url.trim() : "";
  const cookieHeader = typeof parsedBody.value?.cookie_header === "string" ? parsedBody.value.cookie_header.trim() : "";
  const referer = typeof parsedBody.value?.referer === "string" ? parsedBody.value.referer.trim() : "";
  if (!sourceUrl) {
    return errorResponse(400, "invalid_source_url", "Body must include a non-empty source_url", context.requestId);
  }

  console.log("[pdf-upload] received source-url PDF request for vault_pub", {
    itemId,
    vaultId,
    sourceUrl: redactUrl(sourceUrl),
    hasCookieHeader: Boolean(cookieHeader),
    referer: referer ? redactUrl(referer) : null,
  });

  const result = await uploadPdfToGoogleDriveForUser({
    supabase,
    userId: principal.userId,
    publicationId: vaultPub.original_publication_id,
    vaultPublicationId: vaultPub.id,
    title: vaultPub.title,
    year: vaultPub.year,
    doi: vaultPub.doi,
    sourceUrl,
    cookieHeader,
    referer,
    pdfBuffer: null,
  });

  if (!result.stored) {
    return errorResponse(
      502,
      result.code || "drive_upload_failed",
      result.message || "PDF upload to Drive failed",
      context.requestId,
    );
  }

  return json(200, {
    data: result,
    meta: { request_id: context.requestId },
  });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} publicationId
 */
export async function handleCreatePublicationPdfDriveSession(supabase, principal, context, publicationId) {
  const { data: publication, error: publicationError } = await supabase
    .from("publications")
    .select("id, title, year")
    .eq("id", publicationId)
    .eq("user_id", principal.userId)
    .single();

  if (publicationError || !publication) {
    return errorResponse(404, "publication_not_found", "Publication not found", context.requestId);
  }

  const session = await createDriveResumableSession(supabase, principal.userId, {
    title: publication.title,
    year: publication.year,
    origin: context.origin,
  });

  if (!session) {
    return errorResponse(503, "drive_not_linked", "Google Drive is not linked for this account", context.requestId);
  }

  return json(200, { data: session, meta: { request_id: context.requestId } });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 * @param {string} publicationId
 */
export async function handleCompletePublicationPdfDriveUpload(supabase, principal, context, event, publicationId) {
  const { data: publication, error: publicationError } = await supabase
    .from("publications")
    .select("id")
    .eq("id", publicationId)
    .eq("user_id", principal.userId)
    .single();

  if (publicationError || !publication) {
    return errorResponse(404, "publication_not_found", "Publication not found", context.requestId);
  }

  const parsedBody = parseJsonBody(event);
  if (!parsedBody.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const { file_id, web_view_link, source_url } = parsedBody.value || {};
  if (!file_id) {
    return errorResponse(400, "missing_file_id", "Body must include file_id", context.requestId);
  }

  const result = await recordBrowserDriveUpload(supabase, {
    userId: principal.userId,
    publicationId: publication.id,
    vaultPublicationId: null,
    fileId: file_id,
    webViewLink: web_view_link || null,
    sourceUrl: source_url || null,
  });

  return json(200, { data: result, meta: { request_id: context.requestId } });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} itemId
 */
export async function handleCreatePdfDriveSession(supabase, principal, context, vaultId, itemId) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const { data: vaultPub, error: vpError } = await supabase
    .from("vault_publications")
    .select("id, title, year")
    .eq("id", itemId)
    .eq("vault_id", vaultId)
    .single();

  if (vpError || !vaultPub) {
    return errorResponse(404, "item_not_found", "Vault item not found", context.requestId);
  }

  const session = await createDriveResumableSession(supabase, principal.userId, {
    title: vaultPub.title,
    year: vaultPub.year,
    origin: context.origin,
  });

  if (!session) {
    return errorResponse(503, "drive_not_linked", "Google Drive is not linked for this account", context.requestId);
  }

  return json(200, { data: session, meta: { request_id: context.requestId } });
}

/**
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').NetlifyEvent} event
 * @param {string} vaultId
 * @param {string} itemId
 */
export async function handleCompletePdfDriveUpload(supabase, principal, context, event, vaultId, itemId) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "editor");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const { data: vaultPub, error: vpError } = await supabase
    .from("vault_publications")
    .select("id, original_publication_id")
    .eq("id", itemId)
    .eq("vault_id", vaultId)
    .single();

  if (vpError || !vaultPub) {
    return errorResponse(404, "item_not_found", "Vault item not found", context.requestId);
  }

  const parsedBody = parseJsonBody(event);
  if (!parsedBody.ok) {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON", context.requestId);
  }

  const { file_id, web_view_link, source_url } = parsedBody.value || {};
  if (!file_id) {
    return errorResponse(400, "missing_file_id", "Body must include file_id", context.requestId);
  }

  const result = await recordBrowserDriveUpload(supabase, {
    userId: principal.userId,
    publicationId: vaultPub.original_publication_id,
    vaultPublicationId: vaultPub.id,
    fileId: file_id,
    webViewLink: web_view_link || null,
    sourceUrl: source_url || null,
  });

  return json(200, { data: result, meta: { request_id: context.requestId } });
}

// ─── Download (#26) ──────────────────────────────────────────────────────────

/**
 * GET /vaults/:vaultId/items/:itemId/pdf/content: the item's Drive PDF, as a 302 to a signed link
 * valid for one minute (served by functions/pdf-content.mjs, which streams the file). Clients that
 * follow redirects (curl -L, fetch) get the bytes directly; the body also gives the link.
 *
 * It's the caller's own copy of the PDF, as everywhere else in the API (drive_pdf_url): the file in
 * their linked Drive, for this vault's copy of the paper, or else the paper's own record.
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} itemId
 */
export async function handleGetItemPdfContent(supabase, principal, context, vaultId, itemId) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "viewer");
  if (!access.ok) {
    return errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId);
  }

  const { data: item, error: itemError } = await supabase
    .from(READABLE_PAPERS)
    .select("id, original_publication_id")
    .eq("id", itemId)
    .eq("vault_id", vaultId)
    .maybeSingle();
  if (itemError) throw itemError;
  if (!item) return errorResponse(404, "item_not_found", "Vault item not found", context.requestId);

  const assetQuery = () => supabase
    .from("publication_pdf_assets")
    .select("stored_file_id, stored_pdf_url")
    .eq("user_id", principal.userId)
    .eq("storage_provider", "google_drive")
    .eq("status", "stored");
  const { data: vaultAsset, error: vaultAssetError } = await assetQuery().eq("vault_publication_id", item.id).maybeSingle();
  if (vaultAssetError) throw vaultAssetError;
  let asset = vaultAsset;
  if (!asset && item.original_publication_id) {
    const { data: paperAsset, error: paperAssetError } = await assetQuery()
      .eq("publication_id", item.original_publication_id)
      .is("vault_publication_id", null)
      .maybeSingle();
    if (paperAssetError) throw paperAssetError;
    asset = paperAsset;
  }

  const fileId = driveFileIdOf(asset);
  if (!fileId) {
    return errorResponse(404, "pdf_not_found", "This item has no PDF in your Google Drive", context.requestId);
  }

  /** @type {{ trashed?: boolean; size?: string | number; name?: string } | null} */
  let file;
  try {
    file = await getDriveFileMetadataForUser(supabase, principal.userId, fileId);
  } catch (caught) {
    const error = /** @type {import('../types.js').CodedError} */ (caught);
    if (error?.code === "google_drive_not_linked") {
      return errorResponse(409, "google_drive_not_linked", "Link Google Drive to download its PDFs", context.requestId);
    }
    if (error?.status === 404) {
      return errorResponse(404, "pdf_not_found", "The PDF is no longer in your Google Drive", context.requestId);
    }
    throw error;
  }
  if (file?.trashed) {
    return errorResponse(404, "pdf_not_found", "The PDF is in your Google Drive's trash", context.requestId);
  }

  const size = Number(file?.size ?? 0);
  if (size > MAX_STREAMED_PDF_BYTES) {
    return errorResponse(413, "pdf_too_large", `The PDF is ${size} bytes; downloads through the API are limited to ${MAX_STREAMED_PDF_BYTES}. Open it in Google Drive instead.`, context.requestId, {
      size_bytes: size,
      max_bytes: MAX_STREAMED_PDF_BYTES,
      drive_pdf_url: asset?.stored_pdf_url ?? null,
    });
  }

  const url = `/pdf-content/${createPdfContentTicket({ userId: principal.userId, fileId, filename: file?.name ?? null })}`;
  return {
    statusCode: 302,
    headers: { location: url, "cache-control": "no-store", "content-type": "application/json" },
    body: JSON.stringify({
      data: { url, expires_in: PDF_CONTENT_TICKET_TTL_MS / 1000, filename: file?.name ?? null, size_bytes: size || null },
      meta: { request_id: context.requestId },
    }),
  };
}
