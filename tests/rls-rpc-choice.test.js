import { describe, expect, it, vi } from "vitest";
import { createVaultPublicationAs, updateVaultPublicationAs } from "../src/routes/utils.js";

// A client that records its RPC calls. `actsAsUser` marks a user-scoped client, as getUserSupabase does.
function client({ actsAsUser = false, data = { publication: { id: "vp1", title: "T" } } } = {}) {
  const rpc = vi.fn().mockResolvedValue({ data, error: null });
  const supabase = { rpc };
  if (actsAsUser) Object.defineProperty(supabase, "actsAsUser", { value: true });
  return { supabase, rpc };
}

describe("paper RPCs follow the client (#49)", () => {
  it("a user-scoped client creates papers with create_vault_publication, which takes the user from the session", async () => {
    const { supabase, rpc } = client({ actsAsUser: true });
    const row = await createVaultPublicationAs(supabase, "v1", { title: "T" }, "user-1");
    expect(rpc).toHaveBeenCalledWith("create_vault_publication", { p_vault_id: "v1", p_data: { title: "T" }, p_tag_ids: [] });
    expect(row.id).toBe("vp1");
  });

  it("the service role names the user with create_vault_publication_as", async () => {
    const { supabase, rpc } = client();
    await createVaultPublicationAs(supabase, "v1", { title: "T" }, "user-1");
    expect(rpc).toHaveBeenCalledWith("create_vault_publication_as", { p_vault_id: "v1", p_data: { title: "T" }, p_tag_ids: [], p_actor_user_id: "user-1" });
  });

  it("updates go through update_vault_publication for a user-scoped client, and the rollup RPC otherwise", async () => {
    const user = client({ actsAsUser: true, data: null });
    await updateVaultPublicationAs(user.supabase, { itemId: "vp1", vaultId: "v1", patch: { title: "N" }, actorUserId: "user-1" });
    expect(user.rpc).toHaveBeenCalledWith("update_vault_publication", { p_vault_publication_id: "vp1", p_patch: { title: "N" } });

    const service = client({ data: null });
    await updateVaultPublicationAs(service.supabase, { itemId: "vp1", vaultId: "v1", patch: { title: "N" }, actorUserId: "user-1" });
    expect(service.rpc).toHaveBeenCalledWith("update_vault_publication_with_rollup", { p_vault_publication_id: "vp1", p_vault_id: "v1", p_patch: { title: "N" }, p_actor_user_id: "user-1" });
  });
});
