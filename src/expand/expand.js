// Cascading citation expansion, one source per call (POST /vaults/:vaultId/expand). From up to 50
// seed papers: `references` (what the seeds cite, the ones most seeds share first), `citing` (what
// cites the seeds: the most cited and the newest) or `similar` (OpenAlex's related works); or, for an
// empty vault, a `topic` search. Each candidate says which seed(s) led to it and how, whether it's
// already in the vault (or a near copy of a vault paper), and how related it is to the seeds: one
// score, from OpenAlex alone (topic overlap and shared references), on every card it can score.
// Provider calls come in as `deps`, built by the route with the keys, budget and rate limits.
import { CANDIDATE_RETURN_CAP, CITING_FETCH_CAP, CITING_NEWEST, MAX_EXPAND_SEEDS, OPENALEX_OR_BATCH, REFERENCE_DETAIL_CAP } from "./limits.js";
import { nearCopyTitle, normalizeDoi, sameTitle, titleKey } from "./match.js";

/** @typedef {{ id: string; doi: string | null; title: string | null; year?: number | null }} SeedPaper */
/** @typedef {{ work_id: string; doi: string | null; referenced: string[]; related?: string[]; topics?: { id: string; score: number }[]; type?: string | null; language?: string | null; paratext?: boolean; paper: import('../types.js').ProviderPaper }} BatchWork */

// Papers only: OpenAlex also lists conference abstracts, news items, project pages, errata and other
// non-papers. Letters stay: replies and comments are the debate about a paper.
const PAPER_TYPES = new Set(["article", "preprint", "review", "conference-paper", "book", "book-chapter", "dissertation", "report", "letter"]);
const isPaper = (/** @type {BatchWork} */ w) => !w.paratext && (!w.type || PAPER_TYPES.has(w.type));
/** The seeds' language, most of them: "similar" drops works in another (translations). */
const mainLanguage = (/** @type {BatchWork[]} */ works) => {
  /** @type {Map<string, number>} */
  const count = new Map();
  for (const w of works) if (w.language) count.set(w.language, (count.get(w.language) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};
/** @typedef {{ seed_id: string; how: "cites" | "cited_by" | "similar" }} Link */
/**
 * @typedef {{ paper: { title: string | null; authors: string[]; year: number | null; venue: string | null; doi: string | null; abstract: string | null; ids: { openalex?: string; s2?: string }; citation_count: number | null };
 *   links: Link[]; in_vault: string | null; near_copy_of: string | null; relatedness: number | null }} Candidate
 */
/**
 * @typedef {{
 *   worksByDois: (dois: string[]) => Promise<BatchWork[]>;
 *   worksByIds: (ids: string[]) => Promise<BatchWork[]>;
 *   citing: (ids: string[], limit: number, sort: string) => Promise<BatchWork[]>;
 *   search: (topic: string) => Promise<import('../types.js').ProviderPaper[]>;
 * }} ExpandDeps
 */

const chunks = (/** @type {any[]} */ list, /** @type {number} */ size) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** @param {import('../types.js').ProviderPaper} p @param {"openalex" | "s2"} from */
function toPaper(p, from) {
  return {
    title: p.title ?? null,
    authors: (p.authors ?? []).map((/** @type {any} */ a) => (typeof a === "string" ? a : a?.name)).filter(Boolean),
    year: p.year ?? null,
    venue: p.venue ?? null,
    doi: normalizeDoi(p.external_ids?.DOI),
    abstract: p.abstract ? String(p.abstract).slice(0, 2000) : null,
    ids: p.paper_id ? { [from]: p.paper_id } : {},
    citation_count: p.citation_count ?? null,
  };
}

/** @param {Candidate["paper"]} p */
const keyOf = (p) => p.doi ?? (p.ids.openalex ? `oa:${p.ids.openalex}` : p.ids.s2 ? `s2:${p.ids.s2}` : `t:${titleKey(p.title)}`);

// Relatedness (measured on two vaults against Semantic Scholar's embeddings: every card scored,
// nothing off-topic at the top). Two signals OpenAlex gives with every work:
//   shared references — the square root of the share of its references the seeds also cite (fewer
//     than 10 references count as 10, so 1 of 1 isn't full); the share varies by field (median 9–24%
//     on two vaults), and the root spreads the small ones without piling the top up at 1;
//   topic overlap — the cosine of its topics to the seeds' (same subject, whoever cites whom): coarse
//     (nearly 0 or 1), so it brings reach, and the references tell the closely related apart.
// The score is the average of the parts a card has; null with neither.
const MIN_REFERENCES = 10;
/** OpenAlex gives secondary topics a score of 0: they still say what a paper is about. */
const topicWeight = (/** @type {unknown} */ score) => Math.max(Number(score) || 0, 0.1);

/** @typedef {{ refs: Set<string>; topics: Map<string, number>; norm: number }} SeedProfile */
/** @param {BatchWork[]} works @returns {SeedProfile} */
function seedProfile(works) {
  /** @type {Set<string>} */
  const refs = new Set();
  /** @type {Map<string, number>} */
  const topics = new Map();
  for (const w of works) {
    for (const r of w.referenced ?? []) refs.add(r);
    for (const t of w.topics ?? []) topics.set(t.id, (topics.get(t.id) ?? 0) + topicWeight(t.score));
  }
  return { refs, topics, norm: Math.sqrt([...topics.values()].reduce((sum, v) => sum + v * v, 0)) };
}

/** @param {BatchWork | undefined} work @param {SeedProfile | null} profile @returns {number | null} */
function relatedness(work, profile) {
  if (!work || !profile) return null;
  /** @type {number[]} */
  const parts = [];
  const refs = work.referenced ?? [];
  if (refs.length && profile.refs.size) {
    const shared = refs.filter((r) => profile.refs.has(r)).length;
    parts.push(Math.sqrt(shared / Math.max(refs.length, MIN_REFERENCES)));
  }
  const topics = work.topics ?? [];
  if (topics.length && profile.norm) {
    let dot = 0, norm = 0;
    for (const t of topics) { const w = topicWeight(t.score); dot += w * (profile.topics.get(t.id) ?? 0); norm += w * w; }
    parts.push(dot / (Math.sqrt(norm) * profile.norm));
  }
  return parts.length ? Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 1000) / 1000 : null;
}

/** The seeds' works by DOI, 50 a call; seeds without a DOI, or one OpenAlex doesn't know, are unresolved. */
async function resolveWorks(/** @type {ExpandDeps} */ deps, /** @type {SeedPaper[]} */ seeds) {
  const byDoi = new Map(seeds.filter((s) => normalizeDoi(s.doi)).map((s) => [/** @type {string} */ (normalizeDoi(s.doi)), s.id]));
  /** @type {{ seedId: string; work: BatchWork }[]} */
  const resolved = [];
  for (const batch of chunks([...byDoi.keys()], OPENALEX_OR_BATCH)) {
    for (const work of await deps.worksByDois(batch)) {
      const seedId = byDoi.get(normalizeDoi(work.doi) ?? "");
      if (seedId && !resolved.some((r) => r.seedId === seedId)) resolved.push({ seedId, work });
    }
  }
  const unresolved = seeds.filter((s) => !resolved.some((r) => r.seedId === s.id)).map((s) => s.id);
  return { resolved, unresolved };
}

/**
 * One source of one round.
 * @param {{ deps: ExpandDeps; source: "references" | "citing" | "similar"; seeds?: SeedPaper[] | null; topic?: string | null; vaultPapers: SeedPaper[] }} options
 */
export async function expandSource({ deps, source, seeds = null, topic = null, vaultPapers }) {
  /** @type {Map<string, Candidate>} */
  const found = new Map();
  /** @type {Map<string, BatchWork>} */
  const workOf = new Map();
  const add = (/** @type {Candidate["paper"]} */ paper, /** @type {Link[]} */ links, /** @type {BatchWork | undefined} */ work) => {
    const key = keyOf(paper);
    if (work && !workOf.has(key)) workOf.set(key, work);
    const existing = found.get(key);
    if (!existing) { found.set(key, { paper, links: [...links], in_vault: null, near_copy_of: null, relatedness: null }); return; }
    existing.paper.ids = { ...paper.ids, ...existing.paper.ids };
    for (const l of links) if (!existing.links.some((x) => x.seed_id === l.seed_id && x.how === l.how)) existing.links.push(l);
  };

  let seedsUsed = 0;
  /** @type {string[]} */
  let unresolved = [];
  /** @type {"openalex"} */
  const provider = "openalex";
  const usedSeeds = (seeds ?? []).slice(0, MAX_EXPAND_SEEDS);
  /** The seeds' references and topics, to score each card against (none for a topic search). */
  /** @type {SeedProfile | null} */
  let profile = null;

  if (topic) {
    for (const p of await deps.search(topic)) add(toPaper(p, "openalex"), [], undefined);
  } else if (source === "references") {
    const r = await resolveWorks(deps, usedSeeds);
    seedsUsed = r.resolved.length; unresolved = r.unresolved; profile = seedProfile(r.resolved.map((x) => x.work));
    /** @type {Map<string, string[]>} */
    const citedBy = new Map();
    for (const { seedId, work } of r.resolved) for (const ref of work.referenced) citedBy.set(ref, [...(citedBy.get(ref) ?? []), seedId]);
    const ids = [...citedBy.keys()].sort((a, b) => (citedBy.get(b)?.length ?? 0) - (citedBy.get(a)?.length ?? 0)).slice(0, REFERENCE_DETAIL_CAP);
    // The batches go together (OpenAlex allows 10 requests a second); added in order, as before.
    const batches = await Promise.all(chunks(ids, OPENALEX_OR_BATCH).map((batch) => deps.worksByIds(batch)));
    for (const works of batches) {
      for (const w of works.filter(isPaper)) add(toPaper(w.paper, "openalex"), (citedBy.get(w.work_id) ?? []).map((seed_id) => ({ seed_id, how: /** @type {const} */ ("cited_by") })), w);
    }
  } else if (source === "citing") {
    const r = await resolveWorks(deps, usedSeeds);
    seedsUsed = r.resolved.length; unresolved = r.unresolved; profile = seedProfile(r.resolved.map((x) => x.work));
    const seedOf = new Map(r.resolved.map(({ seedId, work }) => [work.work_id, seedId]));
    // The most cited and the newest, together: most cited alone favours older papers.
    const lists = await Promise.all(chunks([...seedOf.keys()], OPENALEX_OR_BATCH).flatMap((batch) => [
      deps.citing(batch, CITING_FETCH_CAP - CITING_NEWEST, "cited_by_count:desc"),
      deps.citing(batch, CITING_NEWEST, "publication_date:desc"),
    ]));
    for (const w of lists.flat().filter(isPaper)) {
      const links = w.referenced.filter((ref) => seedOf.has(ref)).map((ref) => ({ seed_id: /** @type {string} */ (seedOf.get(ref)), how: /** @type {const} */ ("cites") }));
      add(toPaper(w.paper, "openalex"), links, w);
    }
  } else {
    // OpenAlex's related works for each seed, the ones most seeds share first (as references).
    const r = await resolveWorks(deps, usedSeeds);
    seedsUsed = r.resolved.length; unresolved = r.unresolved; profile = seedProfile(r.resolved.map((x) => x.work));
    /** @type {Map<string, string[]>} */
    const relatedTo = new Map();
    for (const { seedId, work } of r.resolved) for (const id of work.related ?? []) relatedTo.set(id, [...(relatedTo.get(id) ?? []), seedId]);
    const ids = [...relatedTo.keys()].sort((a, b) => (relatedTo.get(b)?.length ?? 0) - (relatedTo.get(a)?.length ?? 0)).slice(0, REFERENCE_DETAIL_CAP);
    const language = mainLanguage(r.resolved.map((x) => x.work));
    const batches = await Promise.all(chunks(ids, OPENALEX_OR_BATCH).map((batch) => deps.worksByIds(batch)));
    for (const works of batches) {
      for (const w of works.filter((x) => isPaper(x) && (!language || !x.language || x.language === language))) {
        add(toPaper(w.paper, "openalex"), (relatedTo.get(w.work_id) ?? []).map((seed_id) => ({ seed_id, how: /** @type {const} */ ("similar") })), w);
      }
    }
  }

  // Already in the vault: flagged, not dropped, so the view can show it as such. A near copy of a vault
  // paper (most of its title's words: a garbled record, another version) is marked too, but stays
  // addable: a real follow-up can look alike.
  for (const [key, c] of found) {
    const match = vaultPapers.find((v) => (c.paper.doi && normalizeDoi(v.doi) === c.paper.doi) || sameTitle(v.title, c.paper.title));
    c.in_vault = match ? match.id : null;
    c.near_copy_of = match ? null : vaultPapers.find((v) => nearCopyTitle(v.title, c.paper.title))?.id ?? null;
    c.relatedness = relatedness(workOf.get(key), profile);
  }

  // The most related first (unscored after), then the most links to the seeds, then the most cited.
  const ranked = [...found.values()].sort((a, b) => (b.relatedness ?? -1) - (a.relatedness ?? -1) || b.links.length - a.links.length || (b.paper.citation_count ?? 0) - (a.paper.citation_count ?? 0));
  const candidates = ranked.slice(0, CANDIDATE_RETURN_CAP);

  return {
    candidates,
    meta: { source, seeds_used: seedsUsed, seeds_unresolved: unresolved, provider, truncated: ranked.length > candidates.length, max_seeds: MAX_EXPAND_SEEDS },
  };
}
