// Where bibbi gets a paper's text (refhub-io/refhub.io#447, slice 3). In order: the user's own Google
// Drive copy (the vault copy's, else its library paper's), then the paper's PDF link. The text is
// extracted once, split into sections, and saved in bibbi_pdf_texts per user, paper and source for 7
// days; a Drive file that changed since is extracted again. Only the user's own Drive copy is read:
// a copy in another member's Drive isn't reachable, and bibbi says so.
import { createHash } from "node:crypto";
import {
  MAX_STREAMED_PDF_BYTES,
  fetchPdfSourceBuffer as realFetchPdfSourceBuffer,
  getDriveFileMetadataForUser as realGetDriveFileMetadataForUser,
  openDriveFileForUser as realOpenDriveFileForUser,
} from "../google-drive.js";
import { cleanPages, extractPages as realExtractPages, findSections, hasTextLayer } from "./pdfText.js";

/** How long saved text is used before the PDF is read again (and the cleanup job deletes it). */
export const PDF_TEXT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** A reason bibbi can't read a paper's PDF, with a code it can explain. */
export class PdfReadError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * @typedef {{ id: string; vault_id: string; original_publication_id: string | null; pdf_url: string | null }} PdfItem
 * @typedef {{ source: "drive" | "link"; page_count: number; text_layer: boolean; pages: string[];
 *   sections: import('./pdfText.js').PdfSection[] }} PaperText
 * @typedef {{ getDriveFileMetadataForUser: typeof realGetDriveFileMetadataForUser; openDriveFileForUser: typeof realOpenDriveFileForUser;
 *   fetchPdfSourceBuffer: typeof realFetchPdfSourceBuffer; extractPages: typeof realExtractPages; now: () => Date }} PdfDeps
 */

/** @type {PdfDeps} */
const DEFAULT_DEPS = {
  getDriveFileMetadataForUser: realGetDriveFileMetadataForUser,
  openDriveFileForUser: realOpenDriveFileForUser,
  fetchPdfSourceBuffer: realFetchPdfSourceBuffer,
  extractPages: realExtractPages,
  now: () => new Date(),
};

/**
 * The Drive file id of the user's own stored copy: the vault copy's, else its library paper's.
 * @param {import('../types.js').Supabase} admin
 * @param {string} userId
 * @param {PdfItem} item
 */
async function ownDriveFileId(admin, userId, item) {
  const query = () => admin.from("publication_pdf_assets").select("stored_file_id")
    .eq("user_id", userId).eq("storage_provider", "google_drive").eq("status", "stored");
  const { data: vaultAsset, error } = await query().eq("vault_publication_id", item.id).maybeSingle();
  if (error) throw error;
  if (vaultAsset?.stored_file_id) return String(vaultAsset.stored_file_id);
  if (!item.original_publication_id) return null;
  const { data: paperAsset, error: paperError } = await query().eq("publication_id", item.original_publication_id).maybeSingle();
  if (paperError) throw paperError;
  return paperAsset?.stored_file_id ? String(paperAsset.stored_file_id) : null;
}

/** Whether someone else (another member of the vault) has a Drive copy of this paper. */
async function othersHaveCopy(/** @type {import('../types.js').Supabase} */ admin, /** @type {string} */ userId, /** @type {PdfItem} */ item) {
  const { data, error } = await admin.from("publication_pdf_assets").select("user_id")
    .eq("vault_publication_id", item.id).eq("storage_provider", "google_drive").eq("status", "stored");
  if (error) throw error;
  return (data ?? []).some((row) => row.user_id !== userId);
}

/**
 * The saved text for this source, if it's still good: same version, under 7 days old.
 * @param {import('../types.js').Supabase} admin
 * @param {{ userId: string; itemId: string; source: string; version: string | null; now: Date }} key
 */
async function savedText(admin, { userId, itemId, source, version, now }) {
  const { data, error } = await admin.from("bibbi_pdf_texts")
    .select("source, source_version, page_count, text_layer, pages, sections, created_at")
    .eq("user_id", userId).eq("vault_publication_id", itemId).eq("source", source).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const fresh = now.getTime() - new Date(String(data.created_at)).getTime() < PDF_TEXT_TTL_MS;
  return fresh && (data.source_version ?? null) === version ? data : null;
}

/**
 * Extracts, splits and saves a PDF's text, replacing any older row for the same source.
 * @param {import('../types.js').Supabase} admin
 * @param {{ userId: string; itemId: string; source: string; version: string | null; buffer: Uint8Array; deps: PdfDeps }} input
 */
async function extractAndSave(admin, { userId, itemId, source, version, buffer, deps }) {
  const raw = await deps.extractPages(buffer).catch(() => {
    throw new PdfReadError("pdf_unreadable", "The PDF couldn't be read (damaged or encrypted)");
  });
  const textLayer = hasTextLayer(raw);
  const pages = textLayer ? cleanPages(raw) : raw.map(() => "");
  const sections = textLayer ? findSections(pages) : [];
  const row = {
    user_id: userId,
    vault_publication_id: itemId,
    source,
    source_version: version,
    page_count: pages.length,
    text_layer: textLayer,
    pages,
    sections,
    created_at: deps.now().toISOString(),
  };
  const { error } = await admin.from("bibbi_pdf_texts").upsert(row, { onConflict: "user_id,vault_publication_id,source" });
  if (error) throw error;
  return row;
}

/** @param {{ source: string; page_count: number; text_layer: boolean; pages: unknown; sections: unknown }} row */
const toPaperText = (row) => ({
  source: /** @type {"drive" | "link"} */ (String(row.source).startsWith("drive:") ? "drive" : "link"),
  page_count: Number(row.page_count),
  text_layer: Boolean(row.text_layer),
  pages: /** @type {string[]} */ (row.pages),
  sections: /** @type {import('./pdfText.js').PdfSection[]} */ (row.sections),
});

/**
 * A paper's text for the user, from their Drive copy or the paper's PDF link.
 * @param {{ admin: import('../types.js').Supabase; userId: string; item: PdfItem; deps?: Partial<PdfDeps> }} input
 * @returns {Promise<PaperText>}
 */
export async function loadPaperText({ admin, userId, item, deps: overrides = {} }) {
  const deps = { ...DEFAULT_DEPS, ...overrides };
  const now = deps.now();
  /** @type {unknown} */
  let driveError = null;

  const fileId = await ownDriveFileId(admin, userId, item);
  if (fileId) {
    try {
      const meta = await deps.getDriveFileMetadataForUser(admin, userId, fileId);
      if (meta.trashed) throw new PdfReadError("pdf_not_found", "The PDF is in your Google Drive's trash");
      if (Number(meta.size ?? 0) > MAX_STREAMED_PDF_BYTES) {
        throw new PdfReadError("pdf_too_large", `The PDF is over ${MAX_STREAMED_PDF_BYTES / (1024 * 1024)} MB, too large to read`);
      }
      const source = `drive:${fileId}`;
      const version = /** @type {{ modifiedTime?: string }} */ (meta).modifiedTime ?? null;
      const saved = await savedText(admin, { userId, itemId: item.id, source, version, now });
      if (saved) return toPaperText(saved);
      const response = await deps.openDriveFileForUser(admin, userId, fileId);
      if (!response.ok) throw new PdfReadError("pdf_not_found", "The PDF is no longer in your Google Drive");
      const buffer = new Uint8Array(await response.arrayBuffer());
      return toPaperText(await extractAndSave(admin, { userId, itemId: item.id, source, version, buffer, deps }));
    } catch (error) {
      const code = /** @type {{ code?: string; status?: number }} */ (error).code;
      // Drive not linked, or the file gone from it: the paper's link may still work.
      if (code === "google_drive_not_linked" || code === "pdf_not_found" || /** @type {{ status?: number }} */ (error).status === 404) driveError = error;
      else throw error;
    }
  }

  if (item.pdf_url) {
    const source = `url:${createHash("sha256").update(item.pdf_url).digest("hex").slice(0, 16)}`;
    const saved = await savedText(admin, { userId, itemId: item.id, source, version: item.pdf_url, now });
    if (saved) return toPaperText(saved);
    let buffer;
    try {
      buffer = await deps.fetchPdfSourceBuffer({ sourceUrl: item.pdf_url, maxBytes: MAX_STREAMED_PDF_BYTES });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new PdfReadError("pdf_link_failed", `The paper's PDF link couldn't be read: ${message}`);
    }
    return toPaperText(await extractAndSave(admin, { userId, itemId: item.id, source, version: item.pdf_url, buffer: new Uint8Array(buffer), deps }));
  }

  if (driveError) {
    const code = /** @type {{ code?: string }} */ (driveError).code;
    if (code === "google_drive_not_linked") throw new PdfReadError("google_drive_not_linked", "The PDF is in Google Drive, which isn't linked: link it in refhub's settings");
    throw driveError;
  }
  if (await othersHaveCopy(admin, userId, item)) {
    throw new PdfReadError("pdf_not_reachable", "The PDF is in another member's Google Drive, which bibbi can't open; add your own copy to read it");
  }
  throw new PdfReadError("no_pdf", "This paper has no PDF: add one in refhub, or give it a PDF link");
}

/**
 * Deletes saved PDF text older than 7 days (the bibbi-cleanup job, daily). Returns how many rows went.
 * @param {import('../types.js').Supabase} admin
 * @param {Date} [now]
 */
export async function deleteExpiredPdfTexts(admin, now = new Date()) {
  const { error, count } = await admin
    .from("bibbi_pdf_texts")
    .delete({ count: "exact" })
    .lt("created_at", new Date(now.getTime() - PDF_TEXT_TTL_MS).toISOString());
  if (error) throw error;
  return count ?? 0;
}
