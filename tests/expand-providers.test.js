// The embeddings call shares Semantic Scholar's one-request-a-second key with the other sources of
// the same round, which the web app runs in parallel: a 429 there is retried once, after about a
// second, while the request still has time (functions stop at 10 s).
import { describe, expect, it, vi } from "vitest";
import { retryOnceWhenRateLimited } from "../src/expand/providers.js";

const rateLimited = () => Object.assign(new Error("slow down"), { status: 429, code: "semantic_scholar_rate_limited" });

describe("retryOnceWhenRateLimited", () => {
  it("retries a 429 once, after about a second", async () => {
    const run = vi.fn().mockRejectedValueOnce(rateLimited()).mockResolvedValueOnce("ok");
    const sleep = vi.fn(async () => {});
    await expect(retryOnceWhenRateLimited(run, { startedAt: 0, now: () => 1000, sleep, random: () => 0.5 })).resolves.toBe("ok");
    expect(run).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1500);
  });

  it("only once: a second 429 is the answer", async () => {
    const run = vi.fn().mockRejectedValue(rateLimited());
    await expect(retryOnceWhenRateLimited(run, { startedAt: 0, now: () => 1000, sleep: async () => {}, random: () => 0 })).rejects.toMatchObject({ status: 429 });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("no retry once the request has run 6 s", async () => {
    const run = vi.fn().mockRejectedValue(rateLimited());
    await expect(retryOnceWhenRateLimited(run, { startedAt: 0, now: () => 6000, sleep: async () => {}, random: () => 0 })).rejects.toMatchObject({ status: 429 });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("other errors aren't retried", async () => {
    const run = vi.fn().mockRejectedValue(Object.assign(new Error("down"), { status: 502 }));
    await expect(retryOnceWhenRateLimited(run, { startedAt: 0, now: () => 0, sleep: async () => {}, random: () => 0 })).rejects.toMatchObject({ status: 502 });
    expect(run).toHaveBeenCalledTimes(1);
  });
});
