// The shared Semantic Scholar key: calls take a paced slot (waiting briefly, or refused with the
// wait), fall back to the per-minute limiter until the database has take_semantic_scholar_slot, and
// always run on the service role (a user-scoped client can't read the limiter's tables).
import { beforeEach, describe, expect, it, vi } from "vitest";

const ADMIN = { admin: true };
vi.mock("../src/auth.js", async (importOriginal) => ({ ...(await importOriginal()), getSupabaseAdmin: vi.fn(() => ADMIN) }));
vi.mock("../src/semantic-scholar.js", async (importOriginal) => ({ ...(await importOriginal()), takeSemanticScholarSlot: vi.fn(), takeSemanticScholarRateLimit: vi.fn() }));
const s2 = await import("../src/semantic-scholar.js");
const { semanticScholarFetcher } = await import("../src/routes/semantic-scholar.js");

const config = { semanticScholarApiKey: "shared", semanticScholarMinIntervalMs: 1100, semanticScholarMaxSlotWaitMs: 2000, semanticScholarRateLimitMaxRequests: 60, semanticScholarRateLimitWindowMs: 60000 };
const keys = { semantic_scholar: null, openalex: null };
const ROUTE = { route: true };

beforeEach(() => {
  vi.useRealTimers();
  vi.mocked(s2.takeSemanticScholarSlot).mockReset();
  vi.mocked(s2.takeSemanticScholarRateLimit).mockReset();
});

describe("semanticScholarFetcher on the shared key", () => {
  it("waits for its slot, then calls", async () => {
    vi.mocked(s2.takeSemanticScholarSlot).mockResolvedValue({ allowed: true, waitMs: 300 });
    const run = vi.fn().mockResolvedValue("answer");
    const started = Date.now();
    expect(await semanticScholarFetcher({ supabase: ROUTE, userId: "u", config, keys }, run)()).toBe("answer");
    expect(Date.now() - started).toBeGreaterThanOrEqual(280);
    expect(run).toHaveBeenCalledWith("shared");
    expect(s2.takeSemanticScholarRateLimit).not.toHaveBeenCalled();
  });

  it("a queue too long is refused at once, saying how long to wait, without calling", async () => {
    vi.mocked(s2.takeSemanticScholarSlot).mockResolvedValue({ allowed: false, waitMs: 3400 });
    const run = vi.fn();
    await expect(semanticScholarFetcher({ supabase: ROUTE, userId: "u", config, keys }, run)()).rejects.toMatchObject({ code: "local_paper_rate_limited", retryAfterSeconds: 4 });
    expect(run).not.toHaveBeenCalled();
  });

  it("uses the per-minute limiter until the database has the slot function", async () => {
    vi.mocked(s2.takeSemanticScholarSlot).mockResolvedValue(null);
    vi.mocked(s2.takeSemanticScholarRateLimit).mockResolvedValue({ allowed: true, retryAfterSeconds: null });
    const run = vi.fn().mockResolvedValue("answer");
    expect(await semanticScholarFetcher({ supabase: ROUTE, userId: "u", config, keys }, run)()).toBe("answer");
    expect(s2.takeSemanticScholarRateLimit).toHaveBeenCalled();
  });

  it("a user-scoped client is swapped for the service role (the limiter's tables are the service role's)", async () => {
    vi.mocked(s2.takeSemanticScholarSlot).mockResolvedValue({ allowed: true, waitMs: 0 });
    const userScoped = Object.defineProperty({}, "actsAsUser", { value: true });
    await semanticScholarFetcher({ supabase: userScoped, userId: "u", config, keys }, vi.fn().mockResolvedValue("x"))();
    expect(vi.mocked(s2.takeSemanticScholarSlot).mock.calls[0][0]).toBe(ADMIN);
    await semanticScholarFetcher({ supabase: ROUTE, userId: "u", config, keys }, vi.fn().mockResolvedValue("x"))();
    expect(vi.mocked(s2.takeSemanticScholarSlot).mock.calls[1][0]).toBe(ROUTE);
  });
});
