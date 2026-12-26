/**
 * BibTeX parser for the RefHub backend.
 *
 * Kept in step with refhub.io/src/lib/bibtex.ts. Exports a single function:
 * parseBibtex(content) -> publication objects[]. Field values may be braced, quoted or bare
 * (year = 2026, {2026}, "2026"), joined with #; month macros (apr) become month names.
 */
import { KEYWORD_FIELDS, keywordLinesAsSeparators, meaningfulType, mergeKeywords, normalizePageRange, splitKeywords } from "./bibtexFields.js";

/** @type {Record<string, string>} */
const MONTHS = {
  jan: "January", feb: "February", mar: "March", apr: "April", may: "May", jun: "June",
  jul: "July", aug: "August", sep: "September", oct: "October", nov: "November", dec: "December",
};

/** Strips grouping braces ({LaTeX} -> LaTeX), however deeply nested, and trims. */
/** @param {string} value */
function stripBraces(value) {
  let out = value;
  for (let previous = /** @type {string | null} */ (null); previous !== out;) {
    previous = out;
    out = out.replace(/\{([^{}]*)\}/g, "$1");
  }
  return out.replace(/\s+/g, " ").trim();
}

const isSpace = (/** @type {string | undefined} */ ch) => ch === " " || ch === "\t" || ch === "\n" || ch === "\r";

/**
 * Reads one field value starting at `i`: any number of parts joined by `#`, each braced
 * ({...}, nested braces allowed), quoted ("...", braces inside allowed) or bare (a number, or a
 * macro such as a month abbreviation). Returns the value and the index after it.
 */
/**
 * @param {string} text
 * @param {number} start
 * @returns {{ value: string; end: number }}
 */
function readValue(text, start) {
  /** @type {string[]} */
  const parts = [];
  let i = start;
  for (;;) {
    while (i < text.length && isSpace(text[i])) i++;
    const ch = text[i];
    if (ch === "{") {
      let depth = 1;
      let j = i + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === "{" && text[j - 1] !== "\\") depth++;
        else if (text[j] === "}" && text[j - 1] !== "\\") depth--;
        j++;
      }
      parts.push(text.slice(i + 1, j - 1));
      i = j;
    } else if (ch === '"') {
      let depth = 0;
      let j = i + 1;
      while (j < text.length && !(text[j] === '"' && depth === 0 && text[j - 1] !== "\\")) {
        if (text[j] === "{") depth++;
        else if (text[j] === "}") depth--;
        j++;
      }
      parts.push(text.slice(i + 1, j));
      i = j + 1;
    } else {
      const bare = /^[^\s,#{}"]+/.exec(text.slice(i));
      if (!bare) break;
      const token = bare[0];
      parts.push(MONTHS[token.toLowerCase()] ?? token);
      i += token.length;
    }
    while (i < text.length && isSpace(text[i])) i++;
    if (text[i] !== "#") break;
    i++;
  }
  return { value: parts.join(""), end: i };
}

/** @typedef {{ type: string; key: string; fields: Record<string, string> }} BibtexEntry */

/**
 * @param {string} entry
 * @returns {BibtexEntry | null}
 */
function parseBibtexEntry(entry) {
  const headerMatch = entry.match(/@(\w+)\s*\{\s*([^,\s]+)\s*,/i);
  if (!headerMatch) return null;

  const type = headerMatch[1].toLowerCase();
  const key = headerMatch[2];

  const contentStart = entry.indexOf(",") + 1;
  const contentEnd = entry.lastIndexOf("}");
  if (contentStart <= 0 || contentEnd <= contentStart) return null;

  const content = entry.slice(contentStart, contentEnd);
  /** @type {Record<string, string>} */
  const fields = {};

  let i = 0;
  while (i < content.length) {
    while (i < content.length && (isSpace(content[i]) || content[i] === ",")) i++;
    const name = /^[A-Za-z][\w:.+-]*/.exec(content.slice(i));
    if (!name) break;
    i += name[0].length;
    while (i < content.length && isSpace(content[i])) i++;
    if (content[i] !== "=") {
      // Not a field: skip to the next comma.
      const next = content.indexOf(",", i);
      if (next === -1) break;
      i = next;
      continue;
    }
    const { value, end } = readValue(content, i + 1);
    i = end;
    const field = name[0].toLowerCase();
    // In keyword lists a line break separates keywords (EndNote puts one per line), so it's kept
    // as a separator before whitespace is squeezed.
    const cleaned = stripBraces(KEYWORD_FIELDS.has(field) ? keywordLinesAsSeparators(value) : value);
    if (cleaned) fields[field] = cleaned;
  }

  return { type, key, fields };
}

// The BibTeX/BibLaTeX fields a paper can store; anything else is reported as skipped.
const STORED_FIELDS = new Set([
  "title", "author", "year", "date", "journal", "journaltitle", "volume", "number", "pages", "doi", "url",
  "abstract", "booktitle", "chapter", "edition", "editor", "howpublished", "institution", "organization",
  "publisher", "school", "series", "type", "eid", "isbn", "issn", "keywords", "eprint", "eprinttype", "archiveprefix",
  "mendeley-tags",
]);

/** An arXiv eprint's abstract page, when the entry says it's one. */
/** @param {Record<string, string>} fields */
function arxivUrl(fields) {
  const kind = (fields.eprinttype || fields.archiveprefix || "").toLowerCase();
  return fields.eprint && kind === "arxiv" ? `https://arxiv.org/abs/${fields.eprint}` : undefined;
}

/** @param {string} bibtexContent */
export function parseBibtex(bibtexContent) {
  const entries = [];
  let i = 0;
  const content = bibtexContent;

  while (i < content.length) {
    const atIndex = content.indexOf("@", i);
    if (atIndex === -1) break;

    const afterAt = content.slice(atIndex + 1);
    const typeMatch = afterAt.match(/^(\w+)\s*\{/);
    if (!typeMatch) {
      i = atIndex + 1;
      continue;
    }

    const braceStart = atIndex + 1 + typeMatch[0].indexOf("{");
    let braceDepth = 0;
    let entryEnd = -1;

    for (let j = braceStart; j < content.length; j++) {
      if (content[j] === "{") braceDepth++;
      else if (content[j] === "}") {
        braceDepth--;
        if (braceDepth === 0) {
          entryEnd = j + 1;
          break;
        }
      }
    }

    if (entryEnd > atIndex) {
      entries.push(content.slice(atIndex, entryEnd));
      i = entryEnd;
    } else {
      i = atIndex + 1;
    }
  }

  const publications = [];

  for (const entry of entries) {
    const parsed = parseBibtexEntry(entry);
    if (!parsed) continue;

    const { type, key, fields } = parsed;

    const authors = fields.author ? fields.author.split(/\s+and\s+/i).map((a) => a.trim()) : [];
    const editor = fields.editor ? fields.editor.split(/\s+and\s+/i).map((e) => e.trim()) : [];
    // Keywords split on commas or semicolons; Mendeley's own tags (mendeley-tags) join them.
    const keywords = mergeKeywords(splitKeywords(fields.keywords), splitKeywords(fields["mendeley-tags"]));
    // year = 2026, {2026} and "2026" all read the same; BibLaTeX's date (2026-05-01) gives the year too.
    const yearSource = fields.year ?? fields.date;
    const year = yearSource ? parseInt(yearSource, 10) : undefined;

    publications.push({
      title: fields.title?.trim() || "Untitled",
      authors,
      year: year && !isNaN(year) ? year : undefined,
      journal: fields.journal || fields.journaltitle || undefined,
      volume: fields.volume || undefined,
      issue: fields.number || undefined,
      pages: fields.pages ? normalizePageRange(fields.pages) : undefined,
      doi: fields.doi || undefined,
      url: fields.url || arxivUrl(fields),
      abstract: fields.abstract || undefined,
      bibtex_key: key,
      publication_type: type,
      booktitle: fields.booktitle || undefined,
      chapter: fields.chapter || undefined,
      edition: fields.edition || undefined,
      editor: editor.length > 0 ? editor : undefined,
      howpublished: fields.howpublished || undefined,
      institution: fields.institution || undefined,
      number: fields.number || undefined,
      organization: fields.organization || undefined,
      publisher: fields.publisher || undefined,
      school: fields.school || undefined,
      series: fields.series || undefined,
      type: meaningfulType(type, fields.type),
      eid: fields.eid || undefined,
      isbn: fields.isbn || undefined,
      issn: fields.issn || undefined,
      keywords: keywords.length > 0 ? keywords : undefined,
      // Fields refhub has no place for (address, month, note, ...), reported back to the caller.
      skipped_fields: Object.keys(fields).filter((name) => !STORED_FIELDS.has(name)),
    });
  }

  return publications;
}
