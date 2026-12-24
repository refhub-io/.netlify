// bibbi reads PDFs (refhub-io/refhub.io#447, slice 3). A paper's text per page (unpdf, a pdf.js build
// for servers), cleaned, split into sections by its headings, and read a section or a range of pages
// at a time, with [p.N] page markers bibbi cites. No layout analysis or ML: section headings carry
// the structure bibbi needs to read only what a question is about.

/** The most characters one read returns; a longer section is read in parts. */
export const MAX_PART_CHARS = 8000;

/** Pages with fewer non-space characters than this count as empty (a scan has no text layer). */
const MIN_PAGE_CHARS = 50;

/** How many pages make a section when a paper has no headings to go by. */
const PAGE_GROUP = 3;

/**
 * @typedef {{ page: number; line: number }} TextPosition  page and line indexes into cleaned pages
 * @typedef {{ id: string; title: string; level: number; pages: [number, number]; chars: number;
 *   start: TextPosition; end: TextPosition }} PdfSection  end is exclusive
 */

/**
 * The PDF's text, one string per page.
 * @param {Uint8Array | Buffer} buffer
 * @returns {Promise<string[]>}
 */
export async function extractPages(buffer) {
  // Loaded when needed: unpdf is ESM-only and sizeable, and most API requests never read a PDF.
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const { text } = await extractText(pdf, { mergePages: false });
  return Array.isArray(text) ? text : [String(text)];
}

/** Whether the PDF has text to read at all: a scanned paper's pages come out (nearly) empty. */
export function hasTextLayer(/** @type {string[]} */ pages) {
  return pages.some((page) => page.replace(/\s/g, "").length >= MIN_PAGE_CHARS);
}

/**
 * Pages without running headers and footers (a line among a page's first or last two that recurs,
 * page numbers aside, on at least half the pages, and on 3 or more; a long one is also dropped where
 * it appears mid-page), and with words hyphenated across a line break joined.
 * @param {string[]} raw
 * @returns {string[]}
 */
export function cleanPages(raw) {
  // NUL and the other control characters (line breaks and tabs aside): some PDFs' text layers carry
  // them, and Postgres can't store \u0000 in the saved text (22P05).
  // eslint-disable-next-line no-control-regex
  const pages = raw.map((page) => page.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ""));
  const key = (/** @type {string} */ line) => line.replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase();
  const edges = pages.map((page) => {
    const lines = page.split("\n").map((l) => l.trim()).filter(Boolean);
    return new Set([...lines.slice(0, 2), ...lines.slice(-2)].map(key));
  });
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const set of edges) for (const k of set) counts.set(k, (counts.get(k) ?? 0) + 1);
  const threshold = Math.max(3, Math.ceil(pages.length / 2));
  const running = new Set([...counts].filter(([k, n]) => k && n >= threshold).map(([k]) => k));

  return pages.map((page, i) => {
    const lines = page.split("\n");
    const nonEmpty = lines.map((l, j) => (l.trim() ? j : -1)).filter((j) => j >= 0);
    const edgeIndexes = new Set([...nonEmpty.slice(0, 2), ...nonEmpty.slice(-2)]);
    // A substantial running header (12+ characters) goes wherever it is: two-column text can put it
    // mid-page. A short one (a page number) only at the page's edges, so numbers in tables stay.
    const kept = lines.filter((line, j) => {
      const k = key(line);
      if (!running.has(k)) return true;
      if (k.length >= 12) return false;
      return !(edgeIndexes.has(j) && edges[i].has(k));
    });
    return kept.join("\n").replace(/([A-Za-z])-\n([a-z])/g, "$1$2");
  });
}

const NUMBERED = /^(\d{1,2}(?:\.\d{1,2}){0,3})\.?\s+(\p{Lu}[^\n]{1,78})$/u;
const KNOWN = /^(abstract|keywords?|index terms|acknowledge?ments?|references|bibliography|appendix(?:\s+[a-z0-9][^\n]{0,60})?)\s*:?$/i;

/** The numbers that may follow `previous` as the next heading: a sibling at any level, or a first child. */
function isSuccessor(/** @type {number[] | null} */ previous, /** @type {number[]} */ next) {
  const same = (/** @type {number[]} */ a) => a.length === next.length && a.every((n, i) => n === next[i]);
  if (!previous) return next.length === 1 && next[0] === 1;
  // The next top-level section starting at one of its first subsections: its own heading wasn't
  // read (broken across lines, say), which shouldn't throw off every heading after it.
  if (next.length === 2 && next[0] === previous[0] + 1 && next[1] <= 3) return true;
  if (same([...previous, 1])) return true;
  for (let k = previous.length; k >= 1; k -= 1) {
    if (same([...previous.slice(0, k - 1), previous[k - 1] + 1])) return true;
  }
  return false;
}

/** A letter-spaced title ("TI M ELI G H T I N G") put back together. */
function unspace(/** @type {string} */ title) {
  const words = title.split(/\s+/);
  const short = words.filter((w) => w.length <= 2).length;
  return words.length >= 4 && short / words.length >= 0.6 ? words.join("") : title;
}

/**
 * The paper's sections, from its headings: numbered ones in sequence (an out-of-sequence numbered
 * line, like an affiliation or a list item, is text) and the usual unnumbered ones (Abstract,
 * References, …). A section includes its subsections. Text before the first heading is "Front
 * matter". A paper with fewer than two
 * headings is split into groups of pages instead, so there's always an outline.
 * @param {string[]} pages cleaned pages
 * @returns {PdfSection[]}
 */
export function findSections(pages) {
  /** @type {{ title: string; level: number; start: TextPosition }[]} */
  const heads = [];
  /** @type {number[] | null} */
  let lastNumber = null;
  const seenKnown = new Set();
  /** @type {Set<string>} */
  const accepted = new Set();
  pages.forEach((page, p) => {
    page.split("\n").forEach((raw, l) => {
      const line = raw.trim();
      if (!line || line.length > 90) return;
      const numbered = line.match(NUMBERED);
      if (numbered && !/[.:;,]$/.test(numbered[2]) && numbered[2].split(/\s+/).length <= 14) {
        const number = numbered[1].split(".").map(Number);
        if (isSuccessor(lastNumber, number)) {
          lastNumber = number;
          accepted.add(number.join("."));
          // A subsection whose parent heading wasn't read stands at the top level, so the section
          // before it doesn't swallow it.
          const parentRead = number.length === 1 || accepted.has(number.slice(0, -1).join("."));
          heads.push({ title: `${numbered[1]} ${unspace(numbered[2].trim())}`, level: parentRead ? number.length : 1, start: { page: p, line: l } });
        }
        return;
      }
      const known = line.match(KNOWN);
      if (known) {
        const name = known[1].toLowerCase().split(/\s/)[0];
        if (seenKnown.has(name) && name !== "appendix") return;
        seenKnown.add(name);
        heads.push({ title: line.replace(/:$/, ""), level: 1, start: { page: p, line: l } });
      }
    });
  });

  const lineCount = (/** @type {number} */ p) => pages[p].split("\n").length;
  const endOfPaper = { page: pages.length - 1, line: lineCount(pages.length - 1) };

  if (heads.length < 2) {
    /** @type {PdfSection[]} */
    const groups = [];
    for (let from = 0; from < pages.length; from += PAGE_GROUP) {
      const to = Math.min(pages.length, from + PAGE_GROUP) - 1;
      const start = { page: from, line: 0 };
      const end = to + 1 < pages.length ? { page: to + 1, line: 0 } : endOfPaper;
      groups.push({ id: `p${from + 1}`, title: `pages ${from + 1}–${to + 1}`, level: 1, pages: [from + 1, to + 1], chars: 0, start, end });
    }
    return groups.map((s) => ({ ...s, chars: linesBetween(pages, s.start, s.end).join("\n").length }));
  }

  const first = heads[0].start;
  if (first.page > 0 || first.line > 0) {
    const before = linesBetween(pages, { page: 0, line: 0 }, first).join("\n").trim();
    if (before) heads.unshift({ title: "Front matter", level: 1, start: { page: 0, line: 0 } });
  }
  return heads.map((head, i) => {
    // A section runs to the next heading at its level or above, so it includes its subsections.
    const end = heads.slice(i + 1).find((next) => next.level <= head.level)?.start ?? endOfPaper;
    const lastPage = end.line === 0 && end.page > head.start.page ? end.page - 1 : end.page;
    return {
      id: `s${i + 1}`,
      title: head.title,
      level: head.level,
      pages: /** @type {[number, number]} */ ([head.start.page + 1, Math.max(head.start.page, lastPage) + 1]),
      chars: linesBetween(pages, head.start, end).join("\n").length,
      start: head.start,
      end,
    };
  });
}

/**
 * The lines from start (inclusive) to end (exclusive), with a [p.N] marker where each page begins.
 * @param {string[]} pages
 * @param {TextPosition} start
 * @param {TextPosition} end
 */
function linesBetween(pages, start, end) {
  /** @type {string[]} */
  const out = [];
  for (let p = start.page; p <= Math.min(end.page, pages.length - 1); p += 1) {
    const lines = pages[p].split("\n");
    const from = p === start.page ? start.line : 0;
    const to = p === end.page ? end.line : lines.length;
    if (from >= to) continue;
    out.push(`[p.${p + 1}]`, ...lines.slice(from, to));
  }
  return out;
}

/** Lines grouped into parts of at most MAX_PART_CHARS, breaking between lines (a longer line is cut). */
function intoParts(/** @type {string[]} */ lines) {
  /** @type {string[]} */
  const parts = [];
  let current = "";
  for (const line of lines.flatMap((l) => (l.length > MAX_PART_CHARS ? l.match(new RegExp(`.{1,${MAX_PART_CHARS}}`, "gs")) ?? [] : [l]))) {
    const next = current ? `${current}\n${line}` : line;
    if (next.length > MAX_PART_CHARS && current) {
      parts.push(current);
      current = line;
    } else {
      current = next;
    }
  }
  if (current || parts.length === 0) parts.push(current);
  return parts;
}

/**
 * One section, or a range of pages, as text with [p.N] markers, a part at a time.
 * @param {string[]} pages cleaned pages
 * @param {PdfSection[]} sections
 * @param {{ section?: string; pages?: [number, number]; part?: number }} which
 * @returns {{ section: string | null; title: string; pages: [number, number]; text: string; part: number; parts: number; next_part: number | null }}
 */
export function readText(pages, sections, { section, pages: range, part = 1 }) {
  let title;
  let span;
  let start;
  let end;
  if (section) {
    const found = sections.find((s) => s.id === section);
    if (!found) throw Object.assign(new Error(`section_not_found: ${section}`), { code: "section_not_found" });
    ({ title, start, end } = found);
    span = found.pages;
  } else {
    const [from, to] = range ?? [1, Math.min(pages.length, PAGE_GROUP)];
    const a = Math.max(1, Math.min(from, pages.length));
    const b = Math.max(a, Math.min(to, pages.length));
    title = `pages ${a}–${b}`;
    span = /** @type {[number, number]} */ ([a, b]);
    start = { page: a - 1, line: 0 };
    end = b < pages.length ? { page: b, line: 0 } : { page: pages.length - 1, line: pages[pages.length - 1].split("\n").length };
  }
  const parts = intoParts(linesBetween(pages, start, end));
  if (!Number.isInteger(part) || part < 1 || part > parts.length) {
    throw Object.assign(new Error(`part_not_found: ${part} of ${parts.length}`), { code: "part_not_found" });
  }
  return { section: section ?? null, title, pages: span, text: parts[part - 1], part, parts: parts.length, next_part: part < parts.length ? part + 1 : null };
}
