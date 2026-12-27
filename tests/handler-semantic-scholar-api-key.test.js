import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/auth.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    authenticateApiKey: vi.fn(),
    authenticateManagementUser: vi.fn(),
  };
});

vi.mock("../src/semantic-scholar.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    fetchSemanticScholarSearch: vi.fn(),
    fetchSemanticScholarRecommendations: vi.fn(),
  };
});

import { authenticateApiKey, authenticateManagementUser } from "../src/auth.js";
import { fetchSemanticScholarRecommendations, fetchSemanticScholarSearch } from "../src/semantic-scholar.js";
import { handler } from "../src/handler.js";
import { makeApiKeyPrincipal, makeManagementPrincipal, makeMockSupabase } from "./helpers.js";

function makeEvent(path, body, headers = { authorization: "Bearer rhk_test_secret" }) {
  return {
    httpMethod: "POST",
    path,
    headers,
    queryStringParameters: null,
    body: JSON.stringify(body),
    isBase64Encoded: false,
  };
}

describe("semantic-scholar API-key routes", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "http://localhost";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
    process.env.REFHUB_API_KEY_PEPPER = "test";
    process.env.SEMANTIC_SCHOLAR_API_KEY = "ss-test";
    process.env.REFHUB_API_AUDIT_DISABLED = "true";
    vi.mocked(authenticateManagementUser).mockReset();
    vi.mocked(authenticateApiKey).mockReset();
    vi.mocked(fetchSemanticScholarSearch).mockReset();
    vi.mocked(fetchSemanticScholarRecommendations).mockReset();
  });

  it("accepts RefHub API keys under /semantic-scholar/search", async () => {
    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase: makeMockSupabase(),
      principal: makeApiKeyPrincipal({ scopes: ["vaults:read"] }),
    });
    vi.mocked(fetchSemanticScholarSearch).mockResolvedValue([
      { paper_id: "p1", title: "Paper" },
    ]);

    const res = await handler(makeEvent("/api/v1/semantic-scholar/search", { query: "visual analytics", limit: 3 }));

    expect(res.statusCode).toBe(200);
    expect(authenticateApiKey).toHaveBeenCalledTimes(1);
    expect(authenticateManagementUser).not.toHaveBeenCalled();
    const body = JSON.parse(res.body);
    expect(body.data[0].paper_id).toBe("p1");
  });

  it("requires vaults:read for API-key Semantic Scholar routes", async () => {
    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase: makeMockSupabase(),
      principal: makeApiKeyPrincipal({ scopes: [] }),
    });

    const res = await handler(makeEvent("/api/v1/semantic-scholar/search", { query: "visual analytics" }));

    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).error.code).toBe("missing_scope");
  });

  it("returns 429 when the shared global rate limit bucket is exhausted", async () => {
    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase: makeMockSupabase({}, {
        take_semantic_scholar_rate_limit: {
          data: [{ allowed: false, retry_after_seconds: 42 }],
          error: null,
        },
      }),
      principal: makeApiKeyPrincipal({ scopes: ["vaults:read"] }),
    });

    const res = await handler(makeEvent("/api/v1/semantic-scholar/search", { query: "visual analytics" }));

    expect(res.statusCode).toBe(429);
    expect(res.headers["retry-after"]).toBe("42");
    const body = JSON.parse(res.body);
    expect(body.error.code).toBe("rate_limit_exceeded");
    expect(body.error.details.retry_after_seconds).toBe(42);
    expect(fetchSemanticScholarSearch).not.toHaveBeenCalled();
  });

  it("fetches recommendations for a whole set of seed papers in one upstream call", async () => {
    vi.mocked(authenticateApiKey).mockResolvedValue({
      supabase: makeMockSupabase(),
      principal: makeApiKeyPrincipal({ scopes: ["vaults:read"] }),
    });
    vi.mocked(fetchSemanticScholarRecommendations).mockResolvedValue([
      { paper_id: "rec-1", title: "Recommended Paper" },
    ]);

    const res = await handler(
      makeEvent("/api/v1/semantic-scholar/related", { paper_ids: ["p1", "p2", "p3"], limit: 5 }),
    );

    expect(res.statusCode).toBe(200);
    expect(fetchSemanticScholarRecommendations).toHaveBeenCalledTimes(1);
    expect(fetchSemanticScholarRecommendations).toHaveBeenCalledWith(
      expect.objectContaining({ seedPaperIds: ["p1", "p2", "p3"], limit: 5 }),
    );
    const body = JSON.parse(res.body);
    expect(body.data[0].paper_id).toBe("rec-1");
    expect(body.meta.paper_ids).toEqual(["p1", "p2", "p3"]);
  });

  // refhub.io#268: the web app moves off the legacy root routes, so discovery takes a session too.
  it("accepts a signed-in session under /semantic-scholar/search, as the web app calls it", async () => {
    vi.mocked(authenticateManagementUser).mockResolvedValue({
      supabase: makeMockSupabase(),
      principal: makeManagementPrincipal(),
    });
    vi.mocked(fetchSemanticScholarSearch).mockResolvedValue([{ paper_id: "p1", title: "Paper" }]);

    const res = await handler(makeEvent("/api/v1/semantic-scholar/search", { query: "visual analytics", limit: 3 }, { authorization: "Bearer eyJ.session.jwt" }));

    expect(res.statusCode).toBe(200);
    expect(authenticateManagementUser).toHaveBeenCalledTimes(1);
    expect(authenticateApiKey).not.toHaveBeenCalled();
    expect(JSON.parse(res.body).data[0].paper_id).toBe("p1");
  });

  it("serves every discovery route, aliases included, to a session", async () => {
    vi.mocked(authenticateManagementUser).mockResolvedValue({ supabase: makeMockSupabase(), principal: makeManagementPrincipal() });
    for (const name of ["recommendations", "related", "references", "citations", "cited-by", "lookup", "doi-metadata", "search"]) {
      // An empty body: each route answers 400 for its own missing field, so it was matched and run.
      const res = await handler(makeEvent(`/api/v1/semantic-scholar/${name}`, {}, { authorization: "Bearer eyJ.session.jwt" }));
      expect([400, 503], name).toContain(res.statusCode);
      expect(JSON.parse(res.body).error.code, name).not.toBe("route_not_found");
    }
  });

  it("refuses a session it can't verify with the session error, not an API-key one", async () => {
    vi.mocked(authenticateManagementUser).mockResolvedValue({ error: "invalid_bearer_token" });
    const res = await handler(makeEvent("/api/v1/semantic-scholar/search", { query: "x y" }, { authorization: "Bearer eyJ.bad" }));
    expect(res.statusCode).toBe(401);
    expect(authenticateApiKey).not.toHaveBeenCalled();
  });

  it("keeps a malformed rhk_ key on the API-key path, so it gets the key's error", async () => {
    vi.mocked(authenticateApiKey).mockResolvedValue({ error: "invalid_api_key_format" });
    const res = await handler(makeEvent("/api/v1/semantic-scholar/search", { query: "x y" }, { authorization: "Bearer rhk_malformed" }));
    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body).error.code).toBe("invalid_api_key_format");
    expect(authenticateManagementUser).not.toHaveBeenCalled();
  });

  it("still treats a request with no credentials as an API-key route", async () => {
    vi.mocked(authenticateApiKey).mockResolvedValue({ error: "missing_api_key" });
    const res = await handler(makeEvent("/api/v1/semantic-scholar/search", { query: "x y" }, {}));
    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body).error.code).toBe("missing_api_key");
    expect(authenticateManagementUser).not.toHaveBeenCalled();
  });
});

// API 3.0.0 (refhub.io#268): the legacy root discovery routes are gone.
describe("the removed legacy root discovery routes", () => {
  it.each(["recommendations", "references", "citations", "lookup", "doi-metadata", "search"])("POST /api/v1/%s answers 410 with the new path, before any auth", async (name) => {
    vi.mocked(authenticateApiKey).mockReset();
    vi.mocked(authenticateManagementUser).mockReset();
    for (const headers of [{ authorization: "Bearer eyJ.session.jwt" }, { authorization: "Bearer rhk_test_secret" }, {}]) {
      const res = await handler(makeEvent(`/api/v1/${name}`, {}, headers));
      expect(res.statusCode).toBe(410);
      const body = JSON.parse(res.body);
      expect(body.error.code).toBe("route_removed");
      expect(body.error.details).toEqual({ use: `/api/v1/semantic-scholar/${name}` });
    }
    expect(authenticateApiKey).not.toHaveBeenCalled();
    expect(authenticateManagementUser).not.toHaveBeenCalled();
  });

  it("leaves GET /api/v1/search to the search across all papers (refhub-io/.netlify#102)", async () => {
    vi.mocked(authenticateApiKey).mockResolvedValue({ supabase: makeMockSupabase(), principal: makeApiKeyPrincipal({ scopes: ["vaults:read"] }) });
    const res = await handler({ ...makeEvent("/api/v1/search", undefined), httpMethod: "GET", body: null });
    expect(JSON.parse(res.body).error?.code).not.toBe("route_removed");
    expect(authenticateApiKey).toHaveBeenCalled();
  });

  it("still serves the same names under /semantic-scholar/", async () => {
    vi.mocked(authenticateManagementUser).mockResolvedValue({ supabase: makeMockSupabase(), principal: makeManagementPrincipal() });
    const res = await handler(makeEvent("/api/v1/semantic-scholar/lookup", { doi: "10.1/x" }, { authorization: "Bearer eyJ.session.jwt" }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).data.paper_id).toBe("DOI:10.1/x");
  });
});
