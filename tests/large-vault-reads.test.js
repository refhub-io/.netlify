import { describe, expect, it } from "vitest";
import { ID_BATCH, PAGE_ROWS, fetchAllRows, fetchRelationsTouching, fetchRowsForIds } from "../src/routes/utils.js";

// A query builder over an in-memory table that behaves like PostgREST: .in() lists, .range()
// pages, and a 1000-row cap. It records each request's id-list size.
function fakeTable(rows) {
  const requests = [];
  const build = (filters = []) => {
    const q = {
      select: () => q,
      in: (col, ids) => build([...filters, (r) => ids.includes(r[col])]).withIds(ids.length),
      eq: (col, v) => build([...filters, (r) => r[col] === v]),
      order: () => q,
      range: async (from, to) => {
        requests.push(q.ids ?? 0);
        const matched = rows.filter((r) => filters.every((f) => f(r)));
        return { data: matched.slice(from, Math.min(to + 1, from + PAGE_ROWS)), error: null };
      },
      withIds: (n) => Object.assign(q, { ids: n }),
    };
    return q;
  };
  return { from: () => build(), requests };
}

describe("reading large vaults (900 papers, 11,000 tag links)", () => {
  it("fetchAllRows reads past the 1000-row cap, a page at a time", async () => {
    const table = fakeTable(Array.from({ length: 2500 }, (_, i) => ({ id: i })));
    const rows = await fetchAllRows(() => table.from().select("*").order("id"));
    expect(rows).toHaveLength(2500);
    expect(table.requests).toHaveLength(3);
  });

  it("fetchRowsForIds never puts more than ID_BATCH ids in one request", async () => {
    const links = Array.from({ length: 900 * 12 }, (_, i) => ({ id: i, paper: Math.floor(i / 12) }));
    const table = fakeTable(links);
    const ids = Array.from({ length: 900 }, (_, i) => i);
    const rows = await fetchRowsForIds(ids, (batch) => table.from().select("*").in("paper", batch).order("id"));
    expect(rows).toHaveLength(10800);
    expect(Math.max(...table.requests)).toBeLessThanOrEqual(ID_BATCH);
  });

  it("fetchRelationsTouching finds relations on either side, each once, oldest first", async () => {
    const relations = [
      { id: "r1", publication_id: 1, related_publication_id: 2, created_at: "2026-01-02" },
      { id: "r2", publication_id: 3, related_publication_id: 1, created_at: "2026-01-01" },
      { id: "r3", publication_id: 7, related_publication_id: 8, created_at: "2026-01-03" },
    ];
    const table = fakeTable(relations);
    const found = await fetchRelationsTouching(table, [1, 2, 3], "*");
    expect(found.map((r) => r.id)).toEqual(["r2", "r1"]);
  });
});
