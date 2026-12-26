// Schemas for PDFs (stored in the user's Google Drive), reading them, and linking Google Drive
// (refhub-io/.netlify#101).
import { body, envelope, id, params, stringOrNull } from "./common.js";

const itemParams = params({ vaultId: "invalid_vault_id", itemId: "invalid_item_id" });
const publicationParams = params({ publicationId: "invalid_publication_id" });
const sourceBody = body({
  source_url: { type: "string", pattern: "\\S", "x-error-code": "invalid_source_url", description: "where the PDF is; the server fetches it" },
  cookie_header: { type: ["string", "null"], description: "cookies to send with the fetch, for a PDF behind a sign-in" },
  referer: { type: ["string", "null"], description: "the page the PDF was found on" },
}, ["source_url"]);
const completeBody = body({
  file_id: { type: "string", minLength: 1, "x-error-code": "missing_file_id", description: "the Google Drive file the upload made" },
  web_view_link: { type: ["string", "null"], description: "its Drive link" },
  source_url: { type: ["string", "null"], description: "where the PDF came from, when it's a public address" },
}, ["file_id"]);
const anyData = envelope({ type: "object" });

/** POST /pdf-metadata */
export const pdfMetadata = {
  summary: "Read a PDF's DOI, title, authors and year from its address",
  input: { body: sourceBody },
  output: { 200: envelope({ type: "object", properties: { doi: stringOrNull, title: stringOrNull, authors: { type: "array" }, year: { type: ["integer", "null"] }, journal: stringOrNull, text_excerpt: { type: "string" } } }) },
};

/** POST …/items/:itemId/pdf */
export const uploadItemPdf = {
  summary: "Store a paper's PDF in your Google Drive, fetched from an address",
  input: { params: itemParams, body: sourceBody },
  output: { 200: anyData },
};

/** POST …/items/:itemId/pdf/session */
export const createPdfSession = {
  summary: "Start a Google Drive upload for a paper's PDF (to upload bytes you hold)",
  input: { params: itemParams },
  noBody: "takes no body",
  output: { 200: envelope({ type: "object", properties: { upload_url: { type: "string" } } }) },
};

/** POST …/items/:itemId/pdf/complete */
export const completePdfUpload = {
  summary: "Finish a Google Drive upload and attach the PDF to the paper",
  input: { params: itemParams, body: completeBody },
  output: { 200: anyData },
};

/** POST /publications/:publicationId/pdf/session */
export const createPublicationPdfSession = {
  summary: "Start a Google Drive upload for a library paper's PDF",
  input: { params: publicationParams },
  noBody: "takes no body",
  output: { 200: envelope({ type: "object", properties: { upload_url: { type: "string" } } }) },
};

/** POST /publications/:publicationId/pdf/complete */
export const completePublicationPdfUpload = {
  summary: "Finish a Google Drive upload for a library paper's PDF",
  input: { params: publicationParams, body: completeBody },
  output: { 200: anyData },
};

/** GET /vaults/:vaultId/items/:itemId/pdf/content */
export const pdfContent = {
  summary: "Download a paper's PDF: a redirect to a short-lived link",
  input: { params: itemParams },
  output: {
    200: anyData,
    302: envelope({ type: "object", properties: { url: { type: "string" }, expires_in: { type: "number" }, filename: stringOrNull, size_bytes: { type: ["integer", "null"] } }, required: ["url"] }),
  },
};

/** GET /vaults/:vaultId/items/:itemId/pdf/outline */
export const pdfOutline = {
  summary: "A paper's PDF outline: its sections and pages",
  input: { params: itemParams },
  output: { 200: anyData },
};

/** GET /vaults/:vaultId/items/:itemId/pdf/text */
export const pdfText = {
  summary: "Read part of a paper's PDF text, by section or pages",
  input: {
    params: itemParams,
    query: {
      type: "object",
      properties: {
        section: { type: "string", description: "a section id from the outline" },
        pages: { type: "string", pattern: "^\\d+(-\\d+)?$", "x-error-code": "invalid_query", description: "from-to, such as 3-5" },
        part: { type: "integer", minimum: 1, "x-error-code": "invalid_query", description: "the next part of a long section, from 1" },
      },
      "x-error-code": "invalid_query",
      anyOf: [{ required: ["section"] }, { required: ["pages"] }],
    },
  },
  output: { 200: envelope({ type: "object", properties: { item_id: id } }) },
};

/** GET /vaults/:vaultId/items/:itemId/references */
export const paperReferences = {
  summary: "The papers a paper cites, matched to Semantic Scholar",
  input: { params: itemParams },
  output: { 200: envelope({ type: "object", properties: { item_id: id, source: { type: "string" }, total: { type: "integer" }, truncated: { type: "boolean" }, references: { type: "array" } } }) },
};

const driveStatus = envelope({ type: "object", properties: { linked: { type: "boolean" } } });

/** GET /google-drive */
export const driveStatusRoute = {
  summary: "Whether your Google Drive is linked, and to which folder",
  output: { 200: driveStatus },
};

/** POST /google-drive/connect */
export const driveConnect = {
  summary: "Start linking your Google Drive: the address to send you to",
  input: { body: body({ return_to: { type: ["string", "null"], description: "the refhub page to come back to" } }) },
  output: { 200: envelope({ type: "object", properties: { authorization_url: { type: "string" }, return_to: stringOrNull } }) },
};

/** POST /google-drive/folder */
export const driveFolder = {
  summary: "Make sure refhub's folder exists in your linked Google Drive",
  noBody: "takes no body",
  output: { 200: anyData },
};

/** DELETE /google-drive */
export const driveDisconnect = {
  summary: "Unlink your Google Drive",
  output: { 200: anyData },
};

/** GET /extension/google-drive-status */
export const extensionDriveStatus = {
  summary: "Whether your Google Drive is linked (for the browser extension)",
  output: { 200: driveStatus },
};
