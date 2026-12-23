// A paper's references for bibbi (refhub-io/refhub.io#447, slice 3). Semantic Scholar's list comes
// first (clean records); when it has none, the PDF's References section is split into entries. Each
// reference is marked with the papers in the user's vaults (the ones bibbi may read) it matches, by
// DOI or by title, so bibbi can say what's already there and suggest the rest for the inbox.
import { listReadableVaultIds } from "./conversations.js";
import { fetchRowsForIds } from "../routes/utils.js";

const DOI = /\b(10\.\d{4,9}\/[^\s"<>]+[^\s"<>.,;)\]])/i;
const YEAR = /\b(19[5-9]\d|20[0-4]\d)[a-z]?\b/g;

/** A title for matching: lowercase letters and digits, single spaces. */
export const normalizeTitle = (/** @type {unknown} */ title) => String(title ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const normalizeDoi = (/** @type {unknown} */ doi) => (doi ? String(doi).trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, "").replace(/^doi:\s*/, "") : null);

/** One entry's text: its lines joined, hyphenated breaks closed. */
const joinEntry = (/** @type {string[]} */ lines) => lines.join("\n").replace(/([A-Za-z])-\n([a-z])/g, "$1$2").replace(/\s*\n\s*/g, " ").trim();

/**
 * The entries of a References section: a numbered list ([1] or 1.), else an author-year list where
 * a new entry starts with a surname and initials ("Bertin, J. (1983)").
 * @param {string} text the section's text (page markers allowed)
 * @returns {{ text: string; year: number | null; doi: string | null }[]}
 */
export function parsePdfReferences(text) {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !/^\[p\.\d+\]$/.test(l) && !/^(references|bibliography)$/i.test(l));
  const bracket = /^\[(\d{1,3})\]\s*/;
  const dotted = /^(\d{1,3})\.\s+(?=\S)/;
  const authorYear = /^\p{Lu}[\p{L}'’-]+,\s+(\p{Lu}\.|\p{Lu}[\p{L}-]+)/u;
  const starts = lines.filter((l) => bracket.test(l)).length >= 2 ? bracket
    : lines.filter((l) => dotted.test(l)).length >= 2 ? dotted
      : authorYear;
  /** @type {string[][]} */
  const entries = [];
  for (const line of lines) {
    if (starts.test(line) || entries.length === 0) entries.push([line.replace(starts === authorYear ? /$^/ : starts, "")]);
    else entries[entries.length - 1].push(line);
  }
  return entries.map(joinEntry).filter((entry) => entry.length >= 15).map((entry) => {
    const years = [...entry.matchAll(YEAR)].map((m) => Number(m[1]));
    return { text: entry, year: years.length ? years[years.length - 1] : null, doi: normalizeDoi(entry.match(DOI)?.[1]) };
  });
}

/**
 * The references, each with `in_vaults`: the papers in the user's readable vaults it matches (same
 * DOI, or the same title: a Semantic Scholar title, or a vault paper's title found in a PDF entry).
 * @template {{ title?: string | null; text?: string; doi?: string | null }} R
 * @param {import('../types.js').Supabase} admin
 * @param {string} userId
 * @param {R[]} references
 * @param {Set<string> | null} [restrictedVaultIds] an API key's vault limits: only these vaults are matched
 * @param {string | null} [citingItemId] the paper whose references these are: never matched to itself
 * @returns {Promise<(R & { in_vaults: { item_id: string; vault_id: string; vault: string }[] })[]>}
 */
export async function matchReferencesToVaults(admin, userId, references, restrictedVaultIds = null, citingItemId = null) {
  const vaultIds = (await listReadableVaultIds(admin, userId)).filter((id) => !restrictedVaultIds || restrictedVaultIds.has(id));
  if (vaultIds.length === 0 || references.length === 0) return references.map((r) => ({ ...r, in_vaults: [] }));
  const { data: vaultRows, error } = await admin.from("vaults").select("id, name").in("id", vaultIds);
  if (error) throw error;
  const vaultNames = new Map((vaultRows ?? []).map((v) => [String(v.id), String(v.name)]));
  const papers = await fetchRowsForIds(vaultIds, (ids) => admin.from("vault_publications").select("id, vault_id, title, doi").in("vault_id", ids).order("id", { ascending: true }));
  const byDoi = new Map();
  const byTitle = new Map();
  for (const paper of papers) {
    const doi = normalizeDoi(paper.doi);
    if (doi) byDoi.set(doi, [...(byDoi.get(doi) ?? []), paper]);
    const title = normalizeTitle(paper.title);
    if (title.length >= 12) byTitle.set(title, [...(byTitle.get(title) ?? []), paper]);
  }
  const titles = [...byTitle.keys()];
  return references.map((reference) => {
    const found = new Map();
    for (const paper of byDoi.get(normalizeDoi(reference.doi)) ?? []) found.set(paper.id, paper);
    if (reference.title) for (const paper of byTitle.get(normalizeTitle(reference.title)) ?? []) found.set(paper.id, paper);
    if (!reference.title && reference.text) {
      const haystack = ` ${normalizeTitle(reference.text)} `;
      for (const title of titles) if (haystack.includes(` ${title} `)) for (const paper of byTitle.get(title)) found.set(paper.id, paper);
    }
    if (citingItemId) found.delete(citingItemId);
    const in_vaults = [...found.values()].map((p) => ({ item_id: String(p.id), vault_id: String(p.vault_id), vault: vaultNames.get(String(p.vault_id)) ?? "" }));
    return { ...reference, in_vaults };
  });
}
