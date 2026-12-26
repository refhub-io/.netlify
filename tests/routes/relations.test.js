import { describe, it, expect } from "vitest";
import {
  handleListRelations,
  handleCreateRelation,
  handleUpdateRelation,
  handleDeleteRelation,
} from "../../src/routes/relations.js";
import {
  makeMockSupabase,
  makeMockSupabaseMulti,
  makeApiKeyPrincipal,
  makeContext,
  makeEvent,
  makeMockVault,
  parseBody,
  makeCapturingSupabaseMulti,
} from "../helpers.js";
import { expectRouteOutput } from "../helpers/output.js";

const CTX = makeContext();

// ─── handleListRelations ─────────────────────────────────────────────────────

describe("handleListRelations", () => {
  it("returns empty array when vault has no items", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      readable_vault_publications: [{ data: [], error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleListRelations(supabase, principal, CTX, vault.id, makeEvent());

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListRelations", res);
    expect(parseBody(res).data).toEqual([]);
  });

  it("returns 200 with relations", async () => {
    const vault = makeMockVault();
    const relations = [{ id: "r1", publication_id: "p1", related_publication_id: "p2", relation_type: "cites" }];
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      readable_vault_publications: [{ data: [{ id: "p1" }], error: null }],
      publication_relations: [{ data: relations, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleListRelations(supabase, principal, CTX, vault.id, makeEvent());

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleListRelations", res);
    expect(parseBody(res).data).toHaveLength(1);
  });
});

// ─── handleCreateRelation ────────────────────────────────────────────────────

describe("handleCreateRelation", () => {
  it("returns 400 invalid_relation_type for a type outside the shared list", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabase({ vaults: { data: vault, error: null }, vault_shares: { data: null, error: null } });
    const event = makeEvent({ body: JSON.stringify({ publication_id: "p1", related_publication_id: "p2", relation_type: "cites_typo" }) });

    const res = await handleCreateRelation(supabase, makeApiKeyPrincipal(), CTX, vault.id, event);

    expect(res.statusCode).toBe(400);
    const body = parseBody(res);
    expect(body.error.code).toBe("invalid_relation_type");
    expect(body.error.details.allowed).toEqual(["cites", "extends", "builds_on", "contradicts", "reviews", "related"]);
  });

  it("returns 400 when self-reference", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabase({ vaults: { data: vault, error: null }, vault_shares: { data: null, error: null } });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ publication_id: "p1", related_publication_id: "p1" }) });

    const res = await handleCreateRelation(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(400);
  });

  it("returns 404 when source item not in vault", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      vault_publications: [{ data: [{ id: "p2" }], error: null }], // only p2 found
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ publication_id: "p1", related_publication_id: "p2" }) });

    const res = await handleCreateRelation(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(404);
  });

  it("returns 201 on success", async () => {
    const vault = makeMockVault();
    const relation = { id: "r1", publication_id: "p1", related_publication_id: "p2", relation_type: "related" };
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      vault_publications: [{ data: [{ id: "p1" }, { id: "p2" }], error: null }],
      publication_relations: [{ data: relation, error: null }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({
      body: JSON.stringify({ publication_id: "p1", related_publication_id: "p2" }),
    });

    const res = await handleCreateRelation(supabase, principal, CTX, vault.id, event);

    expect(res.statusCode).toBe(201);
    expectRouteOutput("handleCreateRelation", res);
    expect(parseBody(res).data.id).toBe("r1");
  });

  it("returns 409 relation_exists with the existing relation when the pair already has one", async () => {
    const vault = makeMockVault();
    const existing = { id: "r1", publication_id: "p1", related_publication_id: "p2", relation_type: "cites" };
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      vault_publications: [{ data: [{ id: "p1" }, { id: "p2" }], error: null }],
      publication_relations: [
        { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "unique_relation"' } },
        { data: existing, error: null },
      ],
    });
    const event = makeEvent({ body: JSON.stringify({ publication_id: "p1", related_publication_id: "p2", relation_type: "extends" }) });

    const res = await handleCreateRelation(supabase, makeApiKeyPrincipal(), CTX, vault.id, event);

    expect(res.statusCode).toBe(409);
    const body = parseBody(res);
    expect(body.error.code).toBe("relation_exists");
    expect(body.error.details).toEqual({ relation_id: "r1", relation_type: "cites" });
    // The constraint's name stays in the server's logs.
    expect(res.body).not.toContain("unique_relation");
  });

  it("still throws any other database error", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      vault_publications: [{ data: [{ id: "p1" }, { id: "p2" }], error: null }],
      publication_relations: [{ data: null, error: { code: "42501", message: "denied" } }],
    });
    const event = makeEvent({ body: JSON.stringify({ publication_id: "p1", related_publication_id: "p2" }) });

    await expect(handleCreateRelation(supabase, makeApiKeyPrincipal(), CTX, vault.id, event)).rejects.toMatchObject({ code: "42501" });
  });
});

// ─── handleUpdateRelation ────────────────────────────────────────────────────

describe("handleUpdateRelation", () => {
  it("returns 404 when relation not found", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      publication_relations: [{ data: null, error: null }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ relation_type: "cites" }) });

    const res = await handleUpdateRelation(supabase, principal, CTX, vault.id, "missing", event);

    expect(res.statusCode).toBe(404);
  });

  it("returns 400 invalid_relation_type for a type outside the shared list", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabase({ vaults: { data: vault, error: null }, vault_shares: { data: null, error: null } });
    const event = makeEvent({ body: JSON.stringify({ relation_type: "contradict" }) });

    const res = await handleUpdateRelation(supabase, makeApiKeyPrincipal(), CTX, vault.id, "r1", event);

    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_relation_type");
  });

  it("returns 400 when relation_type missing", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabase({ vaults: { data: vault, error: null }, vault_shares: { data: null, error: null } });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({}) });

    const res = await handleUpdateRelation(supabase, principal, CTX, vault.id, "r1", event);

    expect(res.statusCode).toBe(400);
  });

  it("returns 200 on success", async () => {
    const vault = makeMockVault();
    const relation = { id: "r1", publication_id: "p1", related_publication_id: "p2", relation_type: "cites" };
    const updated = { ...relation, relation_type: "extends" };
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      publication_relations: [{ data: relation, error: null }, { data: updated, error: null }],
      vault_publications: [{ data: { id: "p1" }, error: null }],
    });
    const principal = makeApiKeyPrincipal();
    const event = makeEvent({ body: JSON.stringify({ relation_type: "extends" }) });

    const res = await handleUpdateRelation(supabase, principal, CTX, vault.id, "r1", event);

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleUpdateRelation", res);
    expect(parseBody(res).data.relation_type).toBe("extends");
  });

  it("returns 403 when the database updates nothing (RLS refused it)", async () => {
    const vault = makeMockVault();
    const relation = { id: "r1", publication_id: "p1", related_publication_id: "p2", relation_type: "cites" };
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      publication_relations: [{ data: relation, error: null }, { data: null, error: null }],
      vault_publications: [{ data: { id: "p1" }, error: null }],
    });
    const event = makeEvent({ body: JSON.stringify({ relation_type: "extends" }) });

    const res = await handleUpdateRelation(supabase, makeApiKeyPrincipal(), CTX, vault.id, "r1", event);

    expect(res.statusCode).toBe(403);
    expect(parseBody(res).error.code).toBe("insufficient_vault_access");
  });
});

// ─── handleDeleteRelation ────────────────────────────────────────────────────

describe("handleDeleteRelation", () => {
  it("returns 404 when relation not found", async () => {
    const vault = makeMockVault();
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      publication_relations: [{ data: null, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleDeleteRelation(supabase, principal, CTX, vault.id, "missing");

    expect(res.statusCode).toBe(404);
  });

  it("returns 200 on success", async () => {
    const vault = makeMockVault();
    const relation = { id: "r1", publication_id: "p1" };
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      publication_relations: [{ data: relation, error: null }, { data: [{ id: "r1" }], error: null }],
      vault_publications: [{ data: { id: "p1" }, error: null }],
    });
    const principal = makeApiKeyPrincipal();

    const res = await handleDeleteRelation(supabase, principal, CTX, vault.id, "r1");

    expect(res.statusCode).toBe(200);
    expectRouteOutput("handleDeleteRelation", res);
    expect(parseBody(res).data.id).toBe("r1");
  });

  it("returns 403 when the database deletes nothing (RLS refused it)", async () => {
    const vault = makeMockVault();
    const relation = { id: "r1", publication_id: "p1" };
    const supabase = makeMockSupabaseMulti({
      vaults: [{ data: vault, error: null }],
      vault_shares: [{ data: null, error: null }],
      publication_relations: [{ data: relation, error: null }, { data: [], error: null }],
      vault_publications: [{ data: { id: "p1" }, error: null }],
    });

    const res = await handleDeleteRelation(supabase, makeApiKeyPrincipal(), CTX, vault.id, "r1");

    expect(res.statusCode).toBe(403);
    expect(parseBody(res).error.code).toBe("insufficient_vault_access");
  });
});

describe("handleUpdateRelation: either paper can change too (refhub-io/.netlify#101)", () => {
  const relation = { id: "r1", publication_id: "p1", related_publication_id: "p2", relation_type: "cites", created_at: "2026-01-01", created_by: "u" };
  const setup = (inVault, updated = { ...relation, related_publication_id: "p3" }) => makeCapturingSupabaseMulti({
    vaults: [{ data: makeMockVault(), error: null }],
    vault_shares: [{ data: null, error: null }],
    publication_relations: [{ data: relation, error: null }, { data: updated, error: null }],
    vault_publications: [{ data: { id: "p1" }, error: null }, { data: inVault.map((id) => ({ id })), error: null }],
  }, ["publication_relations"]);

  it("points the relation at another paper in the vault", async () => {
    const { supabase, captured } = setup(["p1", "p3"]);
    const res = await handleUpdateRelation(supabase, makeApiKeyPrincipal(), CTX, makeMockVault().id, "r1", makeEvent({ body: JSON.stringify({ related_publication_id: "p3" }) }));
    expect(res.statusCode).toBe(200);
    expect(captured.publication_relations.updates[0]).toEqual({ related_publication_id: "p3" });
  });

  it("refuses a paper outside the vault", async () => {
    const { supabase } = setup(["p1"]);
    const res = await handleUpdateRelation(supabase, makeApiKeyPrincipal(), CTX, makeMockVault().id, "r1", makeEvent({ body: JSON.stringify({ related_publication_id: "p9" }) }));
    expect(res.statusCode).toBe(404);
    expect(parseBody(res).error.code).toBe("item_not_found");
  });

  it("refuses relating a paper to itself", async () => {
    const { supabase } = setup(["p1"]);
    const res = await handleUpdateRelation(supabase, makeApiKeyPrincipal(), CTX, makeMockVault().id, "r1", makeEvent({ body: JSON.stringify({ related_publication_id: "p1" }) }));
    expect(res.statusCode).toBe(400);
    expect(parseBody(res).error.code).toBe("invalid_body");
  });

  it("changes type and paper together", async () => {
    const { supabase, captured } = setup(["p1", "p3"]);
    await handleUpdateRelation(supabase, makeApiKeyPrincipal(), CTX, makeMockVault().id, "r1", makeEvent({ body: JSON.stringify({ relation_type: "extends", related_publication_id: "p3" }) }));
    expect(captured.publication_relations.updates[0]).toEqual({ relation_type: "extends", related_publication_id: "p3" });
  });
});
