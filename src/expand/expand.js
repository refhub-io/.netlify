// Cascading citation expansion, one source per call (POST /vaults/:vaultId/expand). From up to 50
// seed papers: `references` (what the seeds cite, the ones most seeds share first), `citing` (what
// cites the seeds: the most cited and the newest) or `similar` (OpenAlex's related works); or, for an
// empty vault, a `topic` search. Each candidate says which seed(s) led to it and how, whether it's
// already in the vault. Similarity to the seeds is its own call (scoreSimilarity), the round's last.
// Provider calls come in as `deps`, built by the route with the keys, budget and rate limits.
import { CANDIDATE_RETURN_CAP, CITING_FETCH_CAP, CITING_NEWEST, MAX_EXPAND_SEEDS, OPENALEX_OR_BATCH, REFERENCE_DETAIL_CAP } from "./limits.js";
import { normalizeDoi, sameTitle, titleKey } from "./match.js";

/** @typedef {{ id: string; doi: string | null; title: string | null; year?: number | null }} SeedPaper */
/** @typedef {{ work_id: string; doi: string | null; referenced: string[]; related?: string[]; type?: string | null; language?: string | null; paratext?: boolean; paper: import('../types.js').ProviderPaper }} BatchWork */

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
 *   links: Link[]; in_vault: string | null }} Candidate
 */
/**
 * @typedef {{
 *   worksByDois: (dois: string[]) => Promise<BatchWork[]>;
 *   worksByIds: (ids: string[]) => Promise<BatchWork[]>;
 *   citing: (ids: string[], limit: number, sort: string) => Promise<BatchWork[]>;
 *   embeddings: (s2Ids: string[]) => Promise<Map<string, number[]>>;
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

const cosine = (/** @type {number[]} */ a, /** @type {number[]} */ b) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};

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
  const add = (/** @type {Candidate["paper"]} */ paper, /** @type {Link[]} */ links) => {
    const key = keyOf(paper);
    const existing = found.get(key);
    if (!existing) { found.set(key, { paper, links: [...links], in_vault: null }); return; }
    existing.paper.ids = { ...paper.ids, ...existing.paper.ids };
    for (const l of links) if (!existing.links.some((x) => x.seed_id === l.seed_id && x.how === l.how)) existing.links.push(l);
  };

  let seedsUsed = 0;
  /** @type {string[]} */
  let unresolved = [];
  /** @type {"openalex"} */
  const provider = "openalex";
  const usedSeeds = (seeds ?? []).slice(0, MAX_EXPAND_SEEDS);

  if (topic) {
    for (const p of await deps.search(topic)) add(toPaper(p, "openalex"), []);
  } else if (source === "references") {
    const r = await resolveWorks(deps, usedSeeds);
    seedsUsed = r.resolved.length; unresolved = r.unresolved;
    /** @type {Map<string, string[]>} */
    const citedBy = new Map();
    for (const { seedId, work } of r.resolved) for (const ref of work.referenced) citedBy.set(ref, [...(citedBy.get(ref) ?? []), seedId]);
    const ids = [...citedBy.keys()].sort((a, b) => (citedBy.get(b)?.length ?? 0) - (citedBy.get(a)?.length ?? 0)).slice(0, REFERENCE_DETAIL_CAP);
    // The batches go together (OpenAlex allows 10 requests a second); added in order, as before.
    const batches = await Promise.all(chunks(ids, OPENALEX_OR_BATCH).map((batch) => deps.worksByIds(batch)));
    for (const works of batches) {
      for (const w of works.filter(isPaper)) add(toPaper(w.paper, "openalex"), (citedBy.get(w.work_id) ?? []).map((seed_id) => ({ seed_id, how: /** @type {const} */ ("cited_by") })));
    }
  } else if (source === "citing") {
    const r = await resolveWorks(deps, usedSeeds);
    seedsUsed = r.resolved.length; unresolved = r.unresolved;
    const seedOf = new Map(r.resolved.map(({ seedId, work }) => [work.work_id, seedId]));
    // The most cited and the newest, together: most cited alone favours older papers.
    const lists = await Promise.all(chunks([...seedOf.keys()], OPENALEX_OR_BATCH).flatMap((batch) => [
      deps.citing(batch, CITING_FETCH_CAP - CITING_NEWEST, "cited_by_count:desc"),
      deps.citing(batch, CITING_NEWEST, "publication_date:desc"),
    ]));
    for (const w of lists.flat().filter(isPaper)) {
      const links = w.referenced.filter((ref) => seedOf.has(ref)).map((ref) => ({ seed_id: /** @type {string} */ (seedOf.get(ref)), how: /** @type {const} */ ("cites") }));
      add(toPaper(w.paper, "openalex"), links);
    }
  } else {
    // OpenAlex's related works for each seed, the ones most seeds share first (as references).
    const r = await resolveWorks(deps, usedSeeds);
    seedsUsed = r.resolved.length; unresolved = r.unresolved;
    /** @type {Map<string, string[]>} */
    const relatedTo = new Map();
    for (const { seedId, work } of r.resolved) for (const id of work.related ?? []) relatedTo.set(id, [...(relatedTo.get(id) ?? []), seedId]);
    const ids = [...relatedTo.keys()].sort((a, b) => (relatedTo.get(b)?.length ?? 0) - (relatedTo.get(a)?.length ?? 0)).slice(0, REFERENCE_DETAIL_CAP);
    const language = mainLanguage(r.resolved.map((x) => x.work));
    const batches = await Promise.all(chunks(ids, OPENALEX_OR_BATCH).map((batch) => deps.worksByIds(batch)));
    for (const works of batches) {
      for (const w of works.filter((x) => isPaper(x) && (!language || !x.language || x.language === language))) {
        add(toPaper(w.paper, "openalex"), (relatedTo.get(w.work_id) ?? []).map((seed_id) => ({ seed_id, how: /** @type {const} */ ("similar") })));
      }
    }
  }

  // Already in the vault: flagged, not dropped, so the view can show it as such.
  for (const c of found.values()) {
    const match = vaultPapers.find((v) => (c.paper.doi && normalizeDoi(v.doi) === c.paper.doi) || sameTitle(v.title, c.paper.title));
    c.in_vault = match ? match.id : null;
  }

  const ranked = [...found.values()].sort((a, b) => b.links.length - a.links.length || (b.paper.citation_count ?? 0) - (a.paper.citation_count ?? 0));
  const candidates = ranked.slice(0, CANDIDATE_RETURN_CAP);

  return {
    candidates,
    meta: { source, seeds_used: seedsUsed, seeds_unresolved: unresolved, provider, truncated: ranked.length > candidates.length, max_seeds: MAX_EXPAND_SEEDS },
  };
}

/**
 * Similarity for one round's cards: the cosine of each paper's SPECTER2 embedding to the mean of the
 * seeds', in one Semantic Scholar call (the round's last). Papers or seeds without an embedding give
 * null; a provider error is the call's error.
 * @param {{ deps: ExpandDeps; seeds: SeedPaper[]; papers: { doi: string | null; s2: string | null }[] }} options
 */
export async function scoreSimilarity({ deps, seeds, papers }) {
  const usedSeeds = seeds.slice(0, MAX_EXPAND_SEEDS);
  const withDoi = usedSeeds.filter((s) => normalizeDoi(s.doi));
  const seedIds = withDoi.map((s) => `DOI:${normalizeDoi(s.doi)}`);
  const paperIds = papers.map((p) => (p.doi ? `DOI:${p.doi}` : /** @type {string} */ (p.s2)));
  const vectors = seedIds.length ? await deps.embeddings([...new Set([...seedIds, ...paperIds])]) : new Map();
  const seedVectors = seedIds.map((id) => vectors.get(id)).filter(Boolean);
  /** @type {(number | null)[]} */
  let scores = papers.map(() => null);
  if (seedVectors.length) {
    const mean = seedVectors[0].map((/** @type {number} */ _, /** @type {number} */ i) => seedVectors.reduce((sum, v) => sum + v[i], 0) / seedVectors.length);
    scores = paperIds.map((id) => { const v = vectors.get(id); return v ? cosine(v, mean) : null; });
  }
  return {
    scores,
    meta: { source: /** @type {const} */ ("similarity"), seeds_used: withDoi.length, seeds_unresolved: usedSeeds.filter((s) => !normalizeDoi(s.doi)).map((s) => s.id), provider: /** @type {const} */ ("semantic_scholar"), truncated: false, max_seeds: MAX_EXPAND_SEEDS },
  };
}
