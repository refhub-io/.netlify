// Tag and section writes go through refhub.io's database functions (refhub-io/.netlify#102):
// tag_papers (attach, detach, apply), arrange_sections (arrange). Each is one transaction, so a
// failure part-way changes nothing; their errors map to the API's codes.
import { describe, expect, it, vi } from "vitest";
import { handleApplyTags, handleAttachTags, handleDetachTags } from "../../src/routes/tags.js";
import { handleArrangeSections } from "../../src/routes/sections.js";
import { handleBulkUpsertItems } from "../../src/routes/items.js";
import { makeApiKeyPrincipal, makeContext, makeEvent, makeMockSupabaseMulti, makeMockVault, parseBody } from "../helpers.js";
import { expectRouteOutput } from "../helpers/output.js";

const CTX = makeContext();
const V = "00000001-0000-4000-8000-000000000001";
const I1 = "00000006-0000-4000-8000-000000000006";
const I2 = "00000007-0000-4000-8000-000000000007";
const T1 = "000000a0-0000-4000-8000-0000000000a0";
const S1 = "0000000b-0000-4000-8000-00000000000b";

/** A vault the principal owns (or, with role, is shared with), and a spy for rpc. */
function db({ role = null, rpcResult = { data: {}, error: null }, actsAsUser = true } = {}) {
  const vault = makeMockVault({ id: V, user_id: role ? "someone-else" : "user-test" });
  const supabase = makeMockSupabaseMulti({
    vaults: [{ data: vault, error: null }, { data: null, error: null }],
    vault_shares: [{ data: role ? { role } : null, error: null }],
  });
  const rpc = vi.fn().mockResolvedValue(rpcResult);
  supabase.rpc = rpc;
  if (actsAsUser) supabase.actsAsUser = true;
  return { supabase, rpc };
}
const post = (body) => makeEvent({ body: JSON.stringify(body) });
const fnError = (code, message) => ({ data: null, error: { code, message } });

describe("attach and detach: tag_papers for one paper", () => {
  it("attach adds the tags with tag_papers and answers as before", async () => {
    const { supabase, rpc } = db();
    const res = await handleAttachTags(supabase, makeApiKeyPrincipal(), CTX, V, post({ item_id: I1, tag_ids: [T1] }));
    expect(rpc).toHaveBeenCalledWith("tag_papers", { p_vault_id: V, p_item_ids: [I1], p_add: [T1] });
    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleAttachTags", res);
    expect(parseBody(res).data).toEqual({ item_id: I1, tag_ids: [T1] });
  });

  it("attach: a paper not in the vault is 404 item_not_found; a tag not the vault's is 400 invalid_tag_ids", async () => {
    let { supabase } = db({ rpcResult: fnError("P0002", "item_not_found: a paper isn't in this vault") });
    let res = await handleAttachTags(supabase, makeApiKeyPrincipal(), CTX, V, post({ item_id: I1, tag_ids: [T1] }));
    expect([res.statusCode, parseBody(res).error.code]).toEqual([404, "item_not_found"]);
    ({ supabase } = db({ rpcResult: fnError("22023", "invalid_tags: a tag isn't this vault's") }));
    res = await handleAttachTags(supabase, makeApiKeyPrincipal(), CTX, V, post({ item_id: I1, tag_ids: [T1] }));
    expect([res.statusCode, parseBody(res).error.code]).toEqual([400, "invalid_tag_ids"]);
  });

  it("detach removes the tags with tag_papers", async () => {
    const { supabase, rpc } = db();
    const res = await handleDetachTags(supabase, makeApiKeyPrincipal(), CTX, V, post({ item_id: I1, tag_ids: [T1] }));
    expect(rpc).toHaveBeenCalledWith("tag_papers", { p_vault_id: V, p_item_ids: [I1], p_remove: [T1] });
    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleDetachTags", res);
  });
});

describe("POST /vaults/:vaultId/tags/apply", () => {
  const result = { item_ids: [I1, I2], added_tag_ids: [T1], removed_tag_ids: [], created: [{ id: T1, name: "maps" }], links_added: 2, links_removed: 0 };

  it("adds (by id or name) and removes across papers in one tag_papers call, and answers with what it did", async () => {
    const { supabase, rpc } = db({ rpcResult: { data: result, error: null } });
    const res = await handleApplyTags(supabase, makeApiKeyPrincipal(), CTX, V, post({ item_ids: [I1, I2], add_names: ["maps"], remove: [] }));
    expect(rpc).toHaveBeenCalledWith("tag_papers", { p_vault_id: V, p_item_ids: [I1, I2], p_add: [], p_add_names: ["maps"], p_remove: [] });
    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleApplyTags", res);
    expect(parseBody(res).data).toEqual(result);
  });

  it("needs something to add or remove", async () => {
    const { supabase, rpc } = db();
    const res = await handleApplyTags(supabase, makeApiKeyPrincipal(), CTX, V, post({ item_ids: [I1] }));
    expect([res.statusCode, parseBody(res).error.code]).toEqual([400, "invalid_body"]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("a viewer can't; the function's refusal is 403", async () => {
    const viewer = db({ role: "viewer" });
    let res = await handleApplyTags(viewer.supabase, makeApiKeyPrincipal(), CTX, V, post({ item_ids: [I1], add: [T1] }));
    expect(res.statusCode).toBe(403);
    expect(viewer.rpc).not.toHaveBeenCalled();
    const { supabase } = db({ rpcResult: fnError("42501", "insufficient_access: the vault is archived") });
    res = await handleApplyTags(supabase, makeApiKeyPrincipal(), CTX, V, post({ item_ids: [I1], add: [T1] }));
    expect([res.statusCode, parseBody(res).error.code]).toEqual([403, "insufficient_vault_access"]);
  });
});

describe("POST /vaults/:vaultId/sections/arrange", () => {
  const result = { section_ids: [S1], placed: 1, emptied: 0, removed: 0 };
  const body = { sections: [{ section_id: S1, name: "agents", item_ids: [I1] }], remove_section_ids: [] };

  it("arranges in one arrange_sections call and answers with what it did", async () => {
    const { supabase, rpc } = db({ rpcResult: { data: result, error: null } });
    const res = await handleArrangeSections(supabase, makeApiKeyPrincipal(), CTX, V, post(body));
    expect(rpc).toHaveBeenCalledWith("arrange_sections", { p_vault_id: V, p_sections: body.sections, p_remove_section_ids: [] });
    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleArrangeSections", res);
    expect(parseBody(res).data).toEqual(result);
  });

  it("is the owner's: an editor gets 403 before anything runs", async () => {
    const { supabase, rpc } = db({ role: "editor" });
    const res = await handleArrangeSections(supabase, makeApiKeyPrincipal(), CTX, V, post(body));
    expect(res.statusCode).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("maps the function's errors: a missing section or paper is 404, bad input 400", async () => {
    const cases = [
      [fnError("P0002", "section_not_found: a section isn't in this vault"), 404, "section_not_found"],
      [fnError("P0002", "item_not_found: a paper isn't in this vault"), 404, "item_not_found"],
      [fnError("22023", "invalid_items: a paper is given twice"), 400, "invalid_body"],
      [fnError("22P02", "invalid input syntax for type uuid"), 400, "invalid_body"],
    ];
    for (const [rpcResult, status, code] of cases) {
      const { supabase } = db({ rpcResult });
      const res = await handleArrangeSections(supabase, makeApiKeyPrincipal(), CTX, V, post(body));
      expect([res.statusCode, parseBody(res).error.code], rpcResult.error.message).toEqual([status, code]);
      expect(parseBody(res).error.message).not.toMatch(/^[a-z_]+: /);
    }
  });
});

describe("review fixes", () => {
  it("attach and detach take any number of tags, in batches of 10 (each all or nothing), as before", async () => {
    const tags = Array.from({ length: 23 }, (_, i) => `000000a${String(i).padStart(1, "0")}-0000-4000-8000-0000000000a0`);
    const { supabase, rpc } = db();
    const res = await handleAttachTags(supabase, makeApiKeyPrincipal(), CTX, V, post({ item_id: I1, tag_ids: tags }));
    expect(res.statusCode).toBe(200);
    expect(rpc.mock.calls.map(([, args]) => args.p_add.length)).toEqual([10, 10, 3]);
    expect(parseBody(res).data.tag_ids).toEqual(tags);
    const d = db();
    await handleDetachTags(d.supabase, makeApiKeyPrincipal(), CTX, V, post({ item_id: I1, tag_ids: tags }));
    expect(d.rpc.mock.calls.map(([, args]) => args.p_remove.length)).toEqual([10, 10, 3]);
  });

  it("without the server acting as the user, the writes answer 503 before calling anything", async () => {
    for (const [handler, body] of [
      [handleAttachTags, { item_id: I1, tag_ids: [T1] }],
      [handleApplyTags, { item_ids: [I1], add: [T1] }],
      [handleArrangeSections, { sections: [{ name: "x" }] }],
    ]) {
      const { supabase, rpc } = db({ actsAsUser: false });
      const res = await handler(supabase, makeApiKeyPrincipal(), CTX, V, post(body));
      expect([res.statusCode, parseBody(res).error.code]).toEqual([503, "writes_unavailable"]);
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("bulk upsert without the server acting as the user: an existing paper's tag_ids is that item's error, before any write; new papers still go in", async () => {
    const vault = makeMockVault({ id: V });
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }, { data: null, error: null }],
      vault_shares: [{ data: null, error: null }],
      vault_publications: [{ data: [{ id: I1, doi: "10.1/x", bibtex_key: null, version: 1 }], error: null }],
    });
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    supabase.rpc = rpc;
    const res = await handleBulkUpsertItems(supabase, makeApiKeyPrincipal(), CTX, V, post({ items: [{ title: "Existing", doi: "10.1/x", tag_ids: [T1] }] }));
    expect(res.statusCode).toBe(200);
    expect(parseBody(res).data.errors).toEqual([{ title: "Existing", error: "This change needs the server to act as you, and it can't right now" }]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("bulk upsert: a refused tag write says it was the tags, not 'You can't add papers'", async () => {
    const vault = makeMockVault({ id: V });
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }, { data: null, error: null }],
      vault_shares: [{ data: null, error: null }],
      vault_publications: [{ data: [{ id: I1, doi: "10.1/x", bibtex_key: null, version: 1 }], error: null }],
      tags: [{ data: [{ id: T1 }], error: null }],
    });
    supabase.actsAsUser = true;
    supabase.rpc = vi.fn((fn) => Promise.resolve(fn === "set_paper_tags"
      ? { data: null, error: { code: "42501", message: "insufficient_access: not every tag could be set" } }
      : { data: { id: I1 }, error: null }));
    const res = await handleBulkUpsertItems(supabase, makeApiKeyPrincipal(), CTX, V, post({ items: [{ title: "Existing", doi: "10.1/x", tag_ids: [T1] }] }));
    expect(parseBody(res).data.errors).toEqual([{ title: "Existing", error: "You can't change this paper's tags" }]);
  });

  it("a database error without one of the functions' own codes never passes its text on", async () => {
    const { supabase } = db({ rpcResult: fnError("42501", 'new row violates row-level security policy for table "publication_tags"') });
    const res = await handleApplyTags(supabase, makeApiKeyPrincipal(), CTX, V, post({ item_ids: [I1], add: [T1] }));
    expect(res.statusCode).toBe(403);
    expect(parseBody(res).error.message).not.toMatch(/publication_tags|row-level/);
    const p = db({ rpcResult: fnError("P0002", "query returned no rows") });
    const res2 = await handleArrangeSections(p.supabase, makeApiKeyPrincipal(), CTX, V, post({ sections: [{ name: "x" }] }));
    expect(parseBody(res2).error.message).not.toMatch(/query returned/);
  });

  it("the functions' messages read as sentences", async () => {
    const { supabase } = db({ rpcResult: fnError("P0002", "item_not_found: a paper isn't in this vault") });
    const res = await handleAttachTags(supabase, makeApiKeyPrincipal(), CTX, V, post({ item_id: I1, tag_ids: [T1] }));
    expect(parseBody(res).error.message).toBe("A paper isn't in this vault");
  });

  it("arrange takes removals alone, without a sections list", async () => {
    const { supabase, rpc } = db({ rpcResult: { data: { section_ids: [], placed: 0, emptied: 0, removed: 1 }, error: null } });
    const res = await handleArrangeSections(supabase, makeApiKeyPrincipal(), CTX, V, post({ remove_section_ids: [S1] }));
    expect(res.statusCode).toBe(200);
    expect(rpc).toHaveBeenCalledWith("arrange_sections", { p_vault_id: V, p_sections: [], p_remove_section_ids: [S1] });
  });
});
