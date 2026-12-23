// bibbi reads PDFs (refhub-io/refhub.io#447, slice 3): a paper's outline, a section (or pages) of its
// text, and its references. They run as the service role, like the PDF download route: the caller's
// Drive tokens and the saved text (bibbi_pdf_texts) are the service role's, and vault access is
// checked with resolveVaultAccess first. Only the caller's own Drive copy, or the paper's PDF link,
// is ever read.
import { resolveVaultAccess, vaultAccessErrorMessage } from "../auth.js";
import { errorResponse, json } from "../http.js";
import { PdfReadError, loadPaperText } from "../bibbi/pdfSource.js";
import { readText } from "../bibbi/pdfText.js";
import { matchReferencesToVaults, parsePdfReferences } from "../bibbi/references.js";
import { fetchReferencesForBibbi as realFetchReferences, handleSemanticScholarRoute } from "./semantic-scholar.js";

/** How many references one answer lists. */
const MAX_REFERENCES = 120;

/** @type {Record<string, number>} */
const PDF_ERROR_STATUS = {
  no_pdf: 404,
  pdf_not_found: 404,
  pdf_not_reachable: 409,
  google_drive_not_linked: 409,
  pdf_too_large: 413,
  pdf_unreadable: 422,
  no_text_layer: 422,
  pdf_link_failed: 502,
  section_not_found: 404,
  part_not_found: 400,
};

/**
 * @typedef {{ loadPaperText?: typeof loadPaperText; pdfDeps?: Partial<import('../bibbi/pdfSource.js').PdfDeps>;
 *   fetchReferences?: typeof realFetchReferences; lookupPaper?: (title: string) => Promise<string | null> }} PdfRouteDeps
 */

/**
 * The vault's paper, after checking the caller may read the vault.
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} itemId
 */
async function readableItem(supabase, principal, context, vaultId, itemId) {
  const access = await resolveVaultAccess(supabase, principal, vaultId, "viewer");
  if (!access.ok) return { response: errorResponse(access.status, access.code, vaultAccessErrorMessage(access.code), context.requestId) };
  const { data: item, error } = await supabase
    .from("vault_publications")
    .select("id, vault_id, original_publication_id, pdf_url, doi, title")
    .eq("id", itemId)
    .eq("vault_id", vaultId)
    .maybeSingle();
  if (error) throw error;
  if (!item) return { response: errorResponse(404, "item_not_found", "Vault item not found", context.requestId) };
  return { item };
}

/** A PdfReadError (or a readText error) as the answer bibbi explains; anything else is rethrown. */
function pdfError(/** @type {unknown} */ error, /** @type {import('../types.js').RequestContext} */ context) {
  const code = /** @type {{ code?: string }} */ (error)?.code;
  if (error instanceof PdfReadError || (code && code in PDF_ERROR_STATUS && (code === "section_not_found" || code === "part_not_found"))) {
    const message = error instanceof Error ? error.message.replace(/^(section|part)_not_found: /, "") : String(error);
    return errorResponse(PDF_ERROR_STATUS[/** @type {string} */ (code)] ?? 422, /** @type {string} */ (code), message, context.requestId);
  }
  throw error;
}

/**
 * GET /vaults/:vaultId/items/:itemId/pdf/outline: the paper's sections, with pages and lengths.
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} itemId
 * @param {PdfRouteDeps} [deps]
 */
export async function handlePdfOutline(supabase, principal, context, vaultId, itemId, deps = {}) {
  const { item, response } = await readableItem(supabase, principal, context, vaultId, itemId);
  if (response) return response;
  try {
    const text = await (deps.loadPaperText ?? loadPaperText)({ admin: supabase, userId: principal.userId, item, deps: deps.pdfDeps });
    return json(200, {
      data: {
        item_id: item.id,
        source: text.source,
        pages: text.page_count,
        text_layer: text.text_layer,
        sections: text.sections.map(({ id, title, level, pages, chars }) => ({ id, title, level, pages, chars })),
      },
      meta: { request_id: context.requestId },
    });
  } catch (error) {
    return pdfError(error, context);
  }
}

/** "3-5" or "4" as a page range. */
function parsePages(/** @type {string | undefined} */ value) {
  const match = value?.match(/^(\d{1,4})(?:\s*-\s*(\d{1,4}))?$/);
  if (!match) return null;
  const from = Number(match[1]);
  return /** @type {[number, number]} */ ([from, Number(match[2] ?? from)]);
}

/**
 * GET /vaults/:vaultId/items/:itemId/pdf/text?section=<id>|pages=<a-b>&part=<n>: one section (or a
 * range of pages) of the paper's text, with [p.N] page markers, a part of at most 8,000 characters.
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} itemId
 * @param {import('../types.js').NetlifyEvent} event
 * @param {PdfRouteDeps} [deps]
 */
export async function handlePdfText(supabase, principal, context, vaultId, itemId, event, deps = {}) {
  const query = event.queryStringParameters ?? {};
  const pages = parsePages(query.pages);
  if (!query.section && !pages) return errorResponse(400, "invalid_query", "Give section=<id> (from the outline) or pages=<from>-<to>", context.requestId);
  const part = query.part ? Number(query.part) : 1;
  const { item, response } = await readableItem(supabase, principal, context, vaultId, itemId);
  if (response) return response;
  try {
    const text = await (deps.loadPaperText ?? loadPaperText)({ admin: supabase, userId: principal.userId, item, deps: deps.pdfDeps });
    if (!text.text_layer) throw new PdfReadError("no_text_layer", "The PDF has no text to read: it looks scanned");
    const read = readText(text.pages, text.sections, { section: query.section || undefined, pages: pages ?? undefined, part });
    return json(200, { data: { item_id: item.id, ...read }, meta: { request_id: context.requestId } });
  } catch (error) {
    return pdfError(error, context);
  }
}

/**
 * The Semantic Scholar id for a paper without a DOI, by title (the lookup route's best match).
 * @param {import('../types.js').RequestContext} context
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').Supabase} supabase
 * @param {string} title
 */
async function lookupByTitle(context, principal, supabase, title) {
  const event = /** @type {import('../types.js').NetlifyEvent} */ ({ httpMethod: "POST", path: "/semantic-scholar/lookup", headers: {}, queryStringParameters: null, body: JSON.stringify({ title }), isBase64Encoded: false });
  const res = await handleSemanticScholarRoute(context, event, principal, supabase, "lookup");
  if (res.statusCode !== 200) return null;
  const body = JSON.parse(res.body);
  return body?.data?.paper_id ?? null;
}

/**
 * GET /vaults/:vaultId/items/:itemId/references: the paper's references, from Semantic Scholar (by
 * DOI, else title), else its PDF's References section, each with the user's vaults it's already in.
 * @param {import('../types.js').Supabase} supabase
 * @param {import('../types.js').Principal} principal
 * @param {import('../types.js').RequestContext} context
 * @param {string} vaultId
 * @param {string} itemId
 * @param {PdfRouteDeps} [deps]
 */
export async function handlePaperReferences(supabase, principal, context, vaultId, itemId, deps = {}) {
  const { item, response } = await readableItem(supabase, principal, context, vaultId, itemId);
  if (response) return response;

  /** @type {{ title?: string | null; authors?: string[]; year?: number | null; doi?: string | null; text?: string }[]} */
  let references = [];
  /** @type {"semantic_scholar" | "pdf"} */
  let source = "semantic_scholar";
  try {
    const fetchReferences = deps.fetchReferences ?? realFetchReferences;
    const lookup = deps.lookupPaper ?? ((/** @type {string} */ title) => lookupByTitle(context, principal, supabase, title));
    /** @param {string} paperId */
    const referencesOf = async (paperId) => {
      const res = await fetchReferences(context, principal, supabase, paperId);
      if (res.statusCode !== 200) return [];
      const papers = JSON.parse(res.body)?.data ?? [];
      return papers.filter((/** @type {any} */ p) => p?.title).map((/** @type {any} */ p) => ({
        title: p.title,
        authors: (p.authors ?? []).slice(0, 3).map((/** @type {any} */ a) => a?.name ?? String(a)).filter(Boolean),
        year: p.year ?? null,
        doi: p.external_ids?.DOI ?? null,
      }));
    };
    // By DOI first (an arXiv DOI by its arXiv id: Semantic Scholar doesn't resolve those DOIs), then,
    // when that finds nothing, by title.
    const doi = item.doi ? String(item.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").trim() : null;
    const arxiv = doi?.match(/^10\.48550\/arxiv\.(.+)$/i)?.[1];
    if (doi) references = await referencesOf(arxiv ? `ARXIV:${arxiv}` : `DOI:${doi}`);
    if (references.length === 0 && item.title) {
      const paperId = await lookup(String(item.title));
      if (paperId) references = await referencesOf(paperId);
    }
  } catch {
    // Semantic Scholar unavailable: the PDF is the fallback.
  }

  if (references.length === 0) {
    source = "pdf";
    try {
      const text = await (deps.loadPaperText ?? loadPaperText)({ admin: supabase, userId: principal.userId, item, deps: deps.pdfDeps });
      const sections = text.sections.filter((s) => /^(references|bibliography)\b/i.test(s.title.replace(/^\d+(\.\d+)*\s+/, "")));
      const sectionText = sections.map((s) => {
        const first = readText(text.pages, text.sections, { section: s.id });
        const rest = Array.from({ length: first.parts - 1 }, (_, i) => readText(text.pages, text.sections, { section: s.id, part: i + 2 }).text);
        return [first.text, ...rest].join("\n");
      }).join("\n");
      references = parsePdfReferences(sectionText);
    } catch (error) {
      if (error instanceof PdfReadError) {
        return errorResponse(404, "no_references", `No references found: Semantic Scholar doesn't know this paper, and its PDF can't be read (${error.message})`, context.requestId);
      }
      throw error;
    }
  }

  const total = references.length;
  // Runs as the service role, so an API key's vault limits are applied here: no match in a vault
  // the key can't read.
  const matched = await matchReferencesToVaults(supabase, principal.userId, references.slice(0, MAX_REFERENCES), principal.restrictedVaultIds ?? null, item.id);
  return json(200, {
    data: { item_id: item.id, source, total, truncated: total > MAX_REFERENCES, references: matched },
    meta: { request_id: context.requestId },
  });
}
