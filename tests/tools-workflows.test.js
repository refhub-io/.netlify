// The server-side workflows (refhub-io/.netlify#102): enrich_papers fills only what's missing, from DOIs;
// suggest_relations adds only missing "cites" links among the vault's papers; both batch-capped, with
// dry_run writing nothing.
import { describe, expect, it } from "vitest";

const { executeTool } = await import("../src/tools/execute.js");
const V = "00000001-0000-4000-8000-000000000001";

/** A fake API: papers, relations, metadata and references by DOI; records writes. */
function api({ papers, relations = [], meta = {}, refs = {} }) {
  const writes = [];
  const call = async (method, path, req = {}) => {
    const answer = (data, extra = {}) => ({ status: 200, data, meta: null, error: null, text: "", headers: {}, ...extra });
    if (method === "GET" && path === "/vaults/:vaultId/items") return answer(Number(req.query.page) === 1 ? papers : []);
    if (method === "GET" && path === "/vaults/:vaultId/relations") return answer(relations);
    if (path === "/semantic-scholar/doi-metadata") return answer(meta[req.body.doi] ?? null);
    if (path === "/semantic-scholar/references") return answer(refs[req.body.paper_id] ?? []);
    writes.push({ method, path, params: req.params, body: req.body });
    return answer({ id: "new" });
  };
  return { call, writes };
}

describe("enrich_papers", () => {
  const papers = [
    { id: "p1", doi: "10.1/a", title: "Kept title", authors: [], year: null, abstract: "has one" },
    { id: "p2", doi: "10.1/b", title: "B", authors: ["X"], year: 2020, abstract: "done" },
    { id: "p3", doi: null, title: "", authors: [] },
    { id: "p4", doi: "10.1/c", title: "C", authors: [], year: 2021, abstract: "a" },
    { id: "p5", doi: "10.1/d", title: "", authors: ["Z"], year: 2000, abstract: "a" },
  ];
  const meta = { "10.1/a": { title: "Their title", authors: ["Ada"], year: 2019, abstract: "theirs" }, "10.1/c": { title: "C", authors: ["Cy"] }, "10.1/d": { title: "Dee" } };

  it("fills only missing fields, never overwriting, and skips papers without a DOI or with nothing missing", async () => {
    const { call, writes } = api({ papers, meta });
    const out = await executeTool({ name: "enrich_papers", args: { vault_id: V }, call });
    expect(out.ok).toBe(true);
    expect(writes).toEqual([
      { method: "PATCH", path: "/vaults/:vaultId/items/:itemId", params: { vaultId: V, itemId: "p1" }, body: { authors: ["Ada"], year: 2019 } },
      { method: "PATCH", path: "/vaults/:vaultId/items/:itemId", params: { vaultId: V, itemId: "p4" }, body: { authors: ["Cy"] } },
      { method: "PATCH", path: "/vaults/:vaultId/items/:itemId", params: { vaultId: V, itemId: "p5" }, body: { title: "Dee" } },
    ]);
    expect(out.result.done.map((d) => d.id)).toEqual(["p1", "p4", "p5"]);
  });

  it("dry_run writes nothing; limit caps a call and remaining says what's left", async () => {
    const { call, writes } = api({ papers, meta });
    const out = await executeTool({ name: "enrich_papers", args: { vault_id: V, dry_run: true, limit: 1 }, call });
    expect(writes).toEqual([]);
    expect(out.result).toMatchObject({ dry_run: true, remaining: 3, next_offset: 1 }); // papers with a DOI still to go through
    expect(out.result.done).toHaveLength(1);
  });
});

describe("suggest_relations", () => {
  const papers = [{ id: "p1", doi: "10.1/A", title: "A" }, { id: "p2", doi: "10.1/b", title: "B" }, { id: "p3", doi: "10.1/c", title: "C" }];
  const refs = { "DOI:10.1/a": [{ external_ids: { DOI: "10.1/B" } }, { external_ids: { DOI: "10.1/c" } }, { external_ids: { DOI: "10.9/outside" } }] };

  it("adds only cites links to papers in the vault, skipping links that exist (any DOI case)", async () => {
    const { call, writes } = api({ papers, refs, relations: [{ publication_id: "p1", related_publication_id: "p3" }] });
    const out = await executeTool({ name: "suggest_relations", args: { vault_id: V }, call });
    expect(writes).toEqual([{ method: "POST", path: "/vaults/:vaultId/relations", params: { vaultId: V }, body: { publication_id: "p1", related_publication_id: "p2", relation_type: "cites" } }]);
    expect(out.result.done).toEqual([{ from_id: "p1", to_id: "p2", from: "A", to: "B" }]);
  });

  it("dry_run lists the links and writes nothing", async () => {
    const { call, writes } = api({ papers, refs });
    const out = await executeTool({ name: "suggest_relations", args: { vault_id: V, dry_run: true }, call });
    expect(writes).toEqual([]);
    expect(out.result.done).toHaveLength(2);
  });
});

describe("batches move on (review: call again while remaining > 0 must reach every paper)", () => {
  const many = Array.from({ length: 25 }, (_, i) => ({ id: `p${i}`, doi: `10.1/${i}`, title: "", authors: ["X"], year: 2000, abstract: "a" }));

  it("enrich_papers: next_offset walks the list, even past papers it couldn't fill", async () => {
    const meta = Object.fromEntries(many.filter((_, i) => i % 2 === 0).map((p) => [p.doi, { title: `T${p.id}` }]));
    const { call, writes } = api({ papers: many, meta });
    const seen = new Set();
    let offset = 0;
    for (let round = 0; round < 5 && offset !== null; round += 1) {
      const out = await executeTool({ name: "enrich_papers", args: { vault_id: V, limit: 10, ...(offset ? { offset } : {}) }, call });
      for (const d of out.result.done) seen.add(d.id);
      for (const d of out.result.skipped) seen.add(d.id);
      offset = out.result.next_offset;
    }
    expect(offset).toBeNull();
    expect(seen.size).toBe(25);
    expect(writes).toHaveLength(13);
  });

  it("suggest_relations: next_offset reaches every paper's references", async () => {
    const looked = [];
    const { call } = api({ papers: many });
    const spy = async (method, path, req) => { if (path === "/semantic-scholar/references") looked.push(req.body.paper_id); return call(method, path, req); };
    let offset = 0;
    for (let round = 0; round < 5 && offset !== null; round += 1) {
      const out = await executeTool({ name: "suggest_relations", args: { vault_id: V, limit: 10, ...(offset ? { offset } : {}) }, call: spy });
      offset = out.result.next_offset;
    }
    expect(new Set(looked).size).toBe(25);
  });
});
