// The last gaps from "every response carries every property" (refhub-io/.netlify#101): the changes
// feed pages instead of stopping silently at PostgREST's 1,000 rows, inbox accept answers with the
// filed paper, and the other inbox actions answer with the whole inbox item.
import { describe, expect, it } from "vitest";
import { handleGetVaultChanges } from "../src/routes/search.js";
import { handleAcceptInboxItem, handleMergeInboxItem, handlePostponeInboxItem, handleRejectInboxItem, INBOX_ITEM_SELECT } from "../src/routes/inbox.js";
import { makeApiKeyPrincipal, makeContext, makeEvent, makeMockVault, parseBody } from "./helpers.js";
import { expectRouteOutput } from "./helpers/output.js";

const CTX = makeContext();

/** A Supabase stand-in: each table answers from its queue in turn, and every call is recorded. */
function recorder(queues, rpcs = {}) {
  const calls = [];
  const cursors = {};
  const chain = (table, result) => {
    const proxy = new Proxy({}, {
      get(_, prop) {
        if (prop === "then") return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
        if (prop === "maybeSingle" || prop === "single") return () => { calls.push({ table, method: prop, args: [] }); return Promise.resolve(result); };
        return (...args) => { calls.push({ table, method: prop, args }); return proxy; };
      },
    });
    return proxy;
  };
  return {
    calls,
    supabase: {
      from(table) {
        const i = cursors[table] ?? 0;
        cursors[table] = i + 1;
        return chain(table, (queues[table] ?? [])[i] ?? { data: null, error: null });
      },
      rpc: (fn) => Promise.resolve(rpcs[fn] ?? { data: [{ allowed: true, retry_after_seconds: 0 }], error: null }),
    },
  };
}
const owned = () => { const vault = makeMockVault(); return { vault, access: { vaults: [{ data: vault, error: null }], vault_shares: [{ data: null, error: null }] } }; };

describe("GET /vaults/:vaultId/changes pages", () => {
  const changes = async (query, total = 3) => {
    const { vault, access } = owned();
    const { supabase, calls } = recorder({ ...access, readable_vault_publications: [{ data: [{ id: "p1" }, { id: "p2" }], error: null, count: total }] });
    const res = await handleGetVaultChanges(supabase, makeApiKeyPrincipal(), CTX, vault.id, makeEvent({ query: { since: "2026-01-01", ...query } }));
    return { res, calls };
  };

  it("reads the page asked for and says how many there are", async () => {
    const { res, calls } = await changes({ page: "2", per_page: "2" });
    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleGetVaultChanges", res);
    expect(calls.find((c) => c.table === "readable_vault_publications" && c.method === "range").args).toEqual([2, 3]);
    expect(calls.find((c) => c.table === "readable_vault_publications" && c.method === "select").args[1]).toEqual({ count: "exact" });
    expect(parseBody(res).meta).toMatchObject({ total: 3, page: 2, per_page: 2 });
  });

  it("gives everything up to 1,000 by default, as before, and caps a larger page there", async () => {
    expect((await changes({})).calls.find((c) => c.table === "readable_vault_publications" && c.method === "range").args).toEqual([0, 999]);
    const big = await changes({ per_page: "5000" });
    expect(big.calls.find((c) => c.table === "readable_vault_publications" && c.method === "range").args).toEqual([0, 999]);
    expect(parseBody(big.res).meta.per_page).toBe(1000);
  });
});

describe("inbox actions answer with the whole object", () => {
  it("accept answers with the filed paper, complete, next to its ids", async () => {
    const { vault, access } = owned();
    const { supabase } = recorder({
      ...access,
      readable_vault_publications: [{ data: { id: "vp-1", vault_id: vault.id, original_publication_id: "pub-1", title: "Filed" }, error: null }],
      publication_tags: [{ data: [{ vault_publication_id: "vp-1", tag_id: "t1" }], error: null }],
    }, { accept_inbox_item: { data: [{ vault_publication_id: "vp-1", publication_id: "pub-1" }], error: null } });
    const res = await handleAcceptInboxItem(supabase, makeApiKeyPrincipal(), CTX, "item-1", makeEvent({ method: "POST", body: JSON.stringify({ vault_id: vault.id, tag_ids: ["t1"] }) }));
    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleAcceptInboxItem", res);
    expect(parseBody(res).data).toMatchObject({ vault_publication_id: "vp-1", publication_id: "pub-1", item: { id: "vp-1", title: "Filed", tag_ids: ["t1"], drive_pdf_url: null } });
  });

  const updatedWith = (calls) => calls.filter((c) => c.table === "inbox_items" && c.method === "select").at(-1).args[0];

  it("merge, reject and postpone answer with every column of the inbox item", async () => {
    const pending = { data: { id: "item-1", status: "pending", duplicate_of_publication_id: "pub-1", sort_order: 1 }, error: null };
    const after = { data: { id: "item-1", status: "done" }, error: null };
    for (const [name, run, queue] of [
      ["merge", handleMergeInboxItem, [pending, after]],
      ["reject", handleRejectInboxItem, [pending, after]],
      ["postpone", handlePostponeInboxItem, [pending, { data: [{ sort_order: 4 }], error: null }, after]],
    ]) {
      const { supabase, calls } = recorder({ inbox_items: queue });
      const res = await run(supabase, makeApiKeyPrincipal(), CTX, "item-1");
      expect(res.statusCode, name).toBe(200);
      expect(updatedWith(calls), name).toBe(INBOX_ITEM_SELECT);
    }
  });
});
