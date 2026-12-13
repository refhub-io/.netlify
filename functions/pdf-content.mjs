// @ts-check
// Streams a Drive PDF to an API client (#26), from the signed link that
// GET /api/v1/vaults/:vaultId/items/:itemId/pdf/content redirects to. That route has already checked
// the API key, its scope and the vault access; this only checks the link (one file of one user,
// valid for a minute) and streams the file with that user's Drive token, which never leaves here.
//
// A separate function in Netlify's current format, because only these stream a response (up to
// 20 MB, within 60 s); the API's handler buffers its responses (6 MB).
import { getSupabaseAdmin } from "../src/auth.js";
import { openDriveFileForUser, verifyPdfContentTicket } from "../src/google-drive.js";

const problem = (/** @type {number} */ status, /** @type {string} */ code, /** @type {string} */ message) =>
  new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

/** A filename safe to put in Content-Disposition: printable ASCII, no quotes or path separators. */
/** @param {unknown} name */
export function downloadFilename(name) {
  const base = String(name ?? "")
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/["\\/]/g, "")
    .trim()
    .slice(0, 150);
  if (!base) return "paper.pdf";
  return /\.pdf$/i.test(base) ? base : `${base}.pdf`;
}

/**
 * @param {Request} req
 * @returns {Promise<Response>}
 */
export default async function pdfContent(req) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return problem(405, "method_not_allowed", "Use GET");
  }

  const segment = new URL(req.url).pathname.split("/").filter(Boolean).pop() ?? "";
  let target = null;
  try {
    target = verifyPdfContentTicket(decodeURIComponent(segment));
  } catch (caught) {
    const error = /** @type {import('../src/types.js').CodedError} */ (caught);
    // Google Drive isn't configured on this deploy (no secret to check the link with).
    if (error?.code === "google_drive_not_configured") return problem(503, error.code, error.message);
    target = null;
  }
  if (!target) {
    return problem(410, "download_link_expired", "This download link is invalid or has expired. Request the PDF again.");
  }

  let drive;
  try {
    drive = await openDriveFileForUser(getSupabaseAdmin(), target.userId, target.fileId);
  } catch (caught) {
    const error = /** @type {import('../src/types.js').CodedError} */ (caught);
    if (error?.code === "google_drive_not_linked") return problem(409, error.code, "Link Google Drive to download its PDFs");
    console.error("PDF download: opening the Drive file failed", { code: error?.code, message: error?.message });
    return problem(502, "google_drive_error", "Google Drive didn't return the PDF");
  }
  if (!drive.ok || !drive.body) {
    console.error("PDF download: Google Drive answered", { status: drive.status });
    return drive.status === 404
      ? problem(404, "pdf_not_found", "The PDF is no longer in Google Drive")
      : problem(502, "google_drive_error", "Google Drive didn't return the PDF");
  }

  /** @type {Record<string, string>} */
  const headers = {
    "content-type": drive.headers.get("content-type") || "application/pdf",
    "content-disposition": `attachment; filename="${downloadFilename(target.filename)}"`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  const length = drive.headers.get("content-length");
  if (length) headers["content-length"] = length;

  if (req.method === "HEAD") {
    await drive.body.cancel();
    return new Response(null, { status: 200, headers });
  }
  return new Response(drive.body, { status: 200, headers });
}

export const config = { path: "/pdf-content/:ticket" };
