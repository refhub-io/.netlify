import { describe, expect, it } from "vitest";
import { handleGetItem, handleImportPreview } from "../src/routes/items.js";
import { handleSearchItems, handleGetVaultStats, handleGetVaultChanges } from "../src/routes/search.js";
import { handleListRelations } from "../src/routes/relations.js";
import { handleReadVault } from "../src/routes/vaults.js";
import { handleExportVault } from "../src/routes/export.js";
import { handleGetItemPdfContent } from "../src/routes/pdf.js";
import { makeApiKeyPrincipal, makeContext, makeEvent, makeMockVault } from "./helpers.js";

// A paper's notes, reading state and star are for its vault's members (#463). The routes a viewer
// can call read papers through readable_vault_publications, which blanks those fields for anyone
// outside the vault (a public vault's visitors); the table itself becomes members-only.

const PAPER = { id: "paper-1", vault_id: "vault-test", title: "A paper", notes: null, reading_state: "unread", important: false, doi: "10.1/x" };

// Records every table a handler reads. The vault is public and someone else's; the caller has no share.
function recordingSupabase() {
  const tables = [];
  const resultFor = (table) => {
    if (table === "vaults") return { data: makeMockVault({ user_id: "someone-else", visibility: "public" }), error: null };
    if (table === "vault_shares") return { data: null, error: null };
    if (table === "readable_vault_publications" || table === "vault_publications") return { data: [PAPER], error: null, count: 1 };
    return { data: [], error: null, count: 0 };
  };
  const chain = (result) => new Proxy({}, {
    get(_, prop) {
      if (prop === "then") return (fn, rej) => Promise.resolve(result).then(fn, rej);
      if (prop === "maybeSingle" || prop === "single") {
        return () => Promise.resolve({ ...result, data: Array.isArray(result.data) ? (result.data[0] ?? null) : result.data });
      }
      return () => chain(result);
    },
  });
  return {
    tables,
    from: (table) => { tables.push(table); return chain(resultFor(table)); },
    rpc: () => Promise.resolve({ data: [{ allowed: true, retry_after_seconds: 0 }], error: null }),
    auth: { getUser: () => Promise.resolve({ data: { user: null }, error: null }) },
  };
}

const CTX = makeContext();
const principal = () => makeApiKeyPrincipal({ userId: "stranger" });

const viewerReads = {
  "GET an item": (s) => handleGetItem(s, principal(), CTX, "vault-test", "paper-1"),
  "search items": (s) => handleSearchItems(s, principal(), CTX, "vault-test", makeEvent()),
  "vault stats": (s) => handleGetVaultStats(s, principal(), CTX, "vault-test"),
  "vault changes": (s) => handleGetVaultChanges(s, principal(), CTX, "vault-test", makeEvent({ query: { since: "2026-01-01T00:00:00Z" } })),
  "list relations": (s) => handleListRelations(s, principal(), CTX, "vault-test", makeEvent()),
  "read the vault": (s) => handleReadVault(s, principal(), CTX, "vault-test"),
  "export the vault": (s) => handleExportVault(s, principal(), CTX, "vault-test", makeEvent({ query: { format: "json" } })),
  "import preview": (s) => handleImportPreview(s, principal(), CTX, "vault-test", makeEvent({ body: JSON.stringify({ items: [{ doi: "10.1/x" }, { bibtex_key: "k1" }] }) })),
  "a paper's PDF": (s) => handleGetItemPdfContent(s, principal(), CTX, "vault-test", "paper-1"),
};

describe("routes a public vault's visitor can call read papers through readable_vault_publications", () => {
  for (const [name, call] of Object.entries(viewerReads)) {
    it(name, async () => {
      const supabase = recordingSupabase();
      await call(supabase);
      expect(supabase.tables).toContain("readable_vault_publications");
      expect(supabase.tables).not.toContain("vault_publications");
    });
  }
});
