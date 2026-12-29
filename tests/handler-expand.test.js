// POST /api/v1/vaults/:vaultId/expand through the handler: owners only, one source per call, a
// provider's refusal as that source's error, and the 50-seed cap.
import { beforeEach, describe, expect, it, vi } from "vitest";

const ADMIN = { admin: true };
vi.mock("../src/auth.js", async (importOriginal) => ({ ...(await importOriginal()), authenticateApiKey: vi.fn(), authenticateManagementUser: vi.fn(), getSupabaseAdmin: vi.fn(() => ADMIN) }));
vi.mock("../src/openalex.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchOpenAlexWorksByDois: vi.fn(), fetchOpenAlexWorksByIds: vi.fn(), fetchOpenAlexCitingWorks: vi.fn(), fetchOpenAlexSearch: vi.fn(), takeOpenAlexBudget: vi.fn(),
}));
// No paced slots in these tests: the per-minute limiter path (as before the database has slots).
vi.mock("../src/semantic-scholar.js", async (importOriginal) => ({
  ...(await importOriginal()), fetchSemanticScholarEmbeddings: vi.fn(), takeSemanticScholarRateLimit: vi.fn(), takeSemanticScholarSlot: vi.fn(async () => null),
}));

const { authenticateApiKey, authenticateManagementUser } = await import("../src/auth.js");
const openalex = await import("../src/openalex.js");
const s2 = await import("../src/semantic-scholar.js");
const { handler } = await import("../src/handler.js");
const { makeApiKeyPrincipal, makeMockSupabaseMulti, parseBody } = await import("./helpers.js");

const V = "000000e0-0000-4000-8000-0000000000e0";
const papers = (n) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, doi: `10.1/${i}`, title: `Vault paper ${i}`, year: 2020 }));
const work = (n, referenced = []) => ({ work_id: `W${n}`, doi: `10.1/w${n}`, referenced, paper: { paper_id: `W${n}`, external_ids: { DOI: `10.1/w${n}` }, title: `Found ${n}`, year: 2021, venue: "J", citation_count: n, authors: [{ name: "Ada" }], abstract: null } });

function event(body, authorization = "Bearer rhk_test_secret") {
  return { httpMethod: "POST", path: `/api/v1/vaults/${V}/expand`, headers: { authorization, "content-type": "application/json", origin: "https://refhub.io" }, queryStringParameters: null, body: JSON.stringify(body), isBase64Encoded: false };
}
function supabaseFor({ owner = "user-test", share = null, vaultPapers = papers(3), seeds = null } = {}) {
  return makeMockSupabaseMulti({
    vaults: [{ data: { id: V, user_id: owner, visibility: "private", archived_at: null }, error: null }],
    vault_shares: [{ data: share, error: null }],
    vault_publications: [{ data: vaultPapers, error: null }, ...(seeds ? [{ data: seeds, error: null }] : [])],
  });
}

beforeEach(() => {
  vi.stubEnv("OPENALEX_API_KEY", "test-openalex-key");
  vi.mocked(authenticateApiKey).mockReset();
  vi.mocked(openalex.takeOpenAlexBudget).mockResolvedValue({ allowed: true, spentUsd: 0 });
  vi.mocked(s2.takeSemanticScholarRateLimit).mockResolvedValue({ allowed: true, retryAfterSeconds: null });
  vi.mocked(s2.fetchSemanticScholarEmbeddings).mockResolvedValue(new Map());
  vi.mocked(openalex.fetchOpenAlexWorksByDois).mockImplementation(async ({ dois }) => dois.map((d, i) => ({ ...work(i, ["W90"]), doi: d })));
  vi.mocked(openalex.fetchOpenAlexWorksByIds).mockResolvedValue([work(90)]);
  vi.mocked(openalex.fetchOpenAlexCitingWorks).mockResolvedValue([]);
});

const call = async (body, setup = {}) => {
  vi.mocked(authenticateApiKey).mockResolvedValue({ supabase: supabaseFor(setup), principal: makeApiKeyPrincipal() });
  const res = await handler(event(body), {});
  return { status: res.statusCode, body: parseBody(res) };
};

describe("POST /vaults/:vaultId/expand", () => {
  it("owner gets candidates, with lineage and the in-vault flag, and meta.max_seeds", async () => {
    const { status, body } = await call({ source: "references" });
    expect(status).toBe(200);
    expect(body.data[0]).toMatchObject({ paper: { title: "Found 90" }, links: [{ seed_id: "p0", how: "cited_by" }, { seed_id: "p1", how: "cited_by" }, { seed_id: "p2", how: "cited_by" }], in_vault: null });
    expect(body.meta).toMatchObject({ source: "references", seeds_used: 3, max_seeds: 50 });
  });

  it("a vault you own, a fork included, works; an editor gets 403", async () => {
    expect((await call({ source: "references" }, { owner: "user-test" })).status).toBe(200);
    const editor = await call({ source: "references" }, { owner: "someone-else", share: { role: "editor" } });
    expect(editor.status).toBe(403);
    expect(editor.body.error.code).toBe("not_vault_owner");
  });

  it("over 50 seeds is 400 too_many_seeds; a vault over 50 papers without seeds is 400 seeds_required", async () => {
    expect((await call({ source: "citing", seeds: Array.from({ length: 51 }, (_, i) => `p${i}`) })).body.error.code).toBe("too_many_seeds");
    const big = await call({ source: "citing" }, { vaultPapers: papers(51) });
    expect(big.status).toBe(400);
    expect(big.body.error.code).toBe("seeds_required");
  });

  it("given seeds are read and used", async () => {
    const { body } = await call({ source: "references", seeds: ["p7"] }, { vaultPapers: papers(60), seeds: [{ id: "p7", doi: "10.1/7", title: "Vault paper 7", year: 2020 }] });
    expect(body.meta.seeds_used).toBe(1);
    expect(vi.mocked(openalex.fetchOpenAlexWorksByDois).mock.calls.at(-1)[0].dois).toEqual(["10.1/7"]);
  });

  it("a provider 429 is that source's error", async () => {
    vi.mocked(openalex.fetchOpenAlexWorksByDois).mockRejectedValue(Object.assign(new Error("OpenAlex rate limit reached"), { code: "openalex_rate_limited", status: 429 }));
    const { status, body } = await call({ source: "references" });
    expect(status).toBe(429);
    expect(body.error.code).toBe("openalex_rate_limited");
  });

  // The web app calls it with the signed-in session, as it does discovery (refhub.io#268).
  it("a signed-in session can expand its own vault, as the web app calls it", async () => {
    vi.mocked(authenticateManagementUser).mockResolvedValue({ supabase: supabaseFor(), principal: { authType: "management_user", userId: "user-test", email: null } });
    const res = await handler(event({ source: "references" }, "Bearer eyJ.session.jwt"), {});
    expect(res.statusCode).toBe(200);
    expect(parseBody(res).meta).toMatchObject({ source: "references", seeds_used: 3 });
    expect(authenticateApiKey).not.toHaveBeenCalled();
  });

  it("a session for someone else's vault is refused like a key would be", async () => {
    vi.mocked(authenticateManagementUser).mockResolvedValue({ supabase: supabaseFor({ owner: "someone-else", share: { role: "editor" } }), principal: { authType: "management_user", userId: "user-test", email: null } });
    const res = await handler(event({ source: "references" }, "Bearer eyJ.session.jwt"), {});
    expect(res.statusCode).toBe(403);
  });

  it("a malformed key still gets the API-key error", async () => {
    vi.mocked(authenticateApiKey).mockResolvedValue({ error: "invalid_api_key_format" });
    const res = await handler(event({ source: "references" }, "Bearer rhk_malformed"), {});
    expect(res.statusCode).toBe(401);
    expect(parseBody(res).error.code).toBe("invalid_api_key_format");
  });

  // The rate limit, budget and provider keys live in tables only the service role reads; the route
  // itself queries as the user. Found by the first live run (RLS refused the rate-limit row).
  it("provider bookkeeping runs on the service role, the vault reads as the user", async () => {
    vi.mocked(s2.fetchSemanticScholarEmbeddings).mockResolvedValue(new Map());
    const { status } = await call({ source: "similarity", papers: [{ doi: "10.1/x" }] });
    expect(status).toBe(200);
    expect(vi.mocked(s2.takeSemanticScholarRateLimit).mock.calls.every(([client]) => client === ADMIN)).toBe(true);
    expect(s2.takeSemanticScholarRateLimit).toHaveBeenCalled();
  });

  // Semantic Scholar's key allows one request a second: one 429 on the similarity call is retried.
  it("similarity survives one Semantic Scholar 429 (retried once, after about a second)", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    vi.mocked(s2.fetchSemanticScholarEmbeddings)
      .mockRejectedValueOnce(Object.assign(new Error("slow down"), { status: 429, code: "semantic_scholar_rate_limited" }))
      .mockResolvedValue(new Map());
    const { status } = await call({ source: "similarity", papers: [{ doi: "10.1/x" }] });
    expect(status).toBe(200);
    expect(s2.fetchSemanticScholarEmbeddings).toHaveBeenCalledTimes(2);
    vi.mocked(Math.random).mockRestore();
  }, 5000);

  it("source similarity answers one score per paper, in order", async () => {
    vi.mocked(s2.fetchSemanticScholarEmbeddings).mockResolvedValue(new Map([["DOI:10.1/0", [1, 0]], ["DOI:10.1/w9", [1, 0]]]));
    const { status, body } = await call({ source: "similarity", papers: [{ doi: "10.1/w9" }, { s2: "nope" }] });
    expect(status).toBe(200);
    expect(body.data).toEqual([{ similarity: expect.closeTo(1) }, { similarity: null }]);
    expect(body.meta).toMatchObject({ source: "similarity", seeds_used: 3 });
  });
});
