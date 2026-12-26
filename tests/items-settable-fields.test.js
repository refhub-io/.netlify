// Adding and upserting papers take every property a paper can have (refhub-io/.netlify#101): the
// curation fields (section_id, section_position, featured, featured_note) with the same vault-owner
// check an update has, and upsert applies tag_ids, which it used to drop.
import { describe, expect, it } from "vitest";
import { handleAddItems, handleBulkUpsertItems } from "../src/routes/items.js";
import { makeApiKeyPrincipal, makeCapturingSupabaseMulti, makeContext, makeEvent, makeMockVault, parseBody, withRecordedRpc } from "./helpers.js";

const CTX = makeContext();
const owner = makeMockVault();
const ownedBySomeoneElse = makeMockVault({ user_id: "someone-else" });
const curated = { title: "T", featured: true, featured_note: "start here", section_id: "11111111-1111-4111-8111-111111111111", section_position: 2 };

describe("adding papers", () => {
  it("saves the curation fields for the vault's owner", async () => {
    const { supabase, captured } = makeCapturingSupabaseMulti({
      vaults: [{ data: owner, error: null }, { data: owner, error: null }],
      vault_sections: [{ data: [{ id: curated.section_id }], error: null }],
      publications: [{ data: { id: "pub1" }, error: null }],
      vault_publications: [{ data: { id: "vp1", title: "T" }, error: null }],
    }, ["vault_publications"]);
    const res = await handleAddItems(supabase, makeApiKeyPrincipal(), CTX, owner.id, makeEvent({ body: JSON.stringify({ items: [curated] }) }));
    expect(res.statusCode).toBe(201);
    expect(captured.vault_publications.inserts[0]).toMatchObject({ featured: true, featured_note: "start here", section_id: curated.section_id, section_position: 2 });
  });

  it("refuses the curation fields from someone who isn't the owner", async () => {
    const { supabase } = makeCapturingSupabaseMulti({
      vaults: [{ data: ownedBySomeoneElse, error: null }, { data: ownedBySomeoneElse, error: null }],
      vault_shares: [{ data: { role: "editor" }, error: null }, { data: { role: "editor" }, error: null }],
    }, []);
    const res = await handleAddItems(supabase, makeApiKeyPrincipal(), CTX, ownedBySomeoneElse.id, makeEvent({ body: JSON.stringify({ items: [curated] }) }));
    expect(res.statusCode).toBe(403);
    expect(parseBody(res).error.code).toBe("insufficient_vault_access");
  });

  it("refuses a section from another vault", async () => {
    const { supabase } = makeCapturingSupabaseMulti({
      vaults: [{ data: owner, error: null }, { data: owner, error: null }],
      vault_sections: [{ data: [], error: null }],
    }, []);
    const res = await handleAddItems(supabase, makeApiKeyPrincipal(), CTX, owner.id, makeEvent({ body: JSON.stringify({ items: [curated] }) }));
    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_body");
  });
});

describe("upserting papers", () => {
  it("creates a new paper with its tags and curation fields, in the one database call", async () => {
    const { supabase: base } = makeCapturingSupabaseMulti({
      vaults: [{ data: owner, error: null }, { data: owner, error: null }],
      vault_sections: [{ data: [{ id: curated.section_id }], error: null }],
      tags: [{ data: [{ id: "22222222-2222-4222-8222-222222222222" }], error: null }],
    }, []);
    const row = { id: "vp1", title: "T", vault_id: owner.id, version: 1 };
    const { supabase, rpcCalls } = withRecordedRpc(base, { create_vault_publication_as: { data: { publication: row, publication_tags: [] }, error: null } });
    const res = await handleBulkUpsertItems(supabase, makeApiKeyPrincipal(), CTX, owner.id, makeEvent({ body: JSON.stringify({ items: [{ ...curated, tag_ids: ["22222222-2222-4222-8222-222222222222"] }] }) }));
    expect(res.statusCode).toBe(200);
    expect(parseBody(res).data.errors).toEqual([]);
    const call = rpcCalls.find((c) => c.fn === "create_vault_publication_as");
    expect(call.args.p_tag_ids).toEqual(["22222222-2222-4222-8222-222222222222"]);
    expect(call.args.p_data).toMatchObject({ featured: true, section_id: curated.section_id });
  });

  it("refuses the curation fields from someone who isn't the owner", async () => {
    const { supabase } = makeCapturingSupabaseMulti({
      vaults: [{ data: ownedBySomeoneElse, error: null }, { data: ownedBySomeoneElse, error: null }],
      vault_shares: [{ data: { role: "editor" }, error: null }, { data: { role: "editor" }, error: null }],
    }, []);
    const res = await handleBulkUpsertItems(supabase, makeApiKeyPrincipal(), CTX, ownedBySomeoneElse.id, makeEvent({ body: JSON.stringify({ items: [curated] }) }));
    expect(res.statusCode).toBe(403);
  });
});

describe("a malformed section id", () => {
  it("is refused before it reaches the database", async () => {
    const { supabase } = makeCapturingSupabaseMulti({ vaults: [{ data: owner, error: null }, { data: owner, error: null }] }, []);
    const res = await handleAddItems(supabase, makeApiKeyPrincipal(), CTX, owner.id, makeEvent({ body: JSON.stringify({ items: [{ title: "T", section_id: 42 }] }) }));
    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_body");
  });
});
