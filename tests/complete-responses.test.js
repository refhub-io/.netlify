// Every response carries every property its object has (refhub-io/.netlify#101): each select below is
// checked against the generated database schema, so a column added later can't go missing from the
// API. Columns kept out on purpose are listed, with why. Papers also carry tag_ids and drive_pdf_url.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { VAULT_SELECT, VAULT_PUBLICATION_SELECT, completePapers } from "../src/routes/utils.js";
import { TAG_SELECT } from "../src/routes/tags.js";
import { SECTION_SELECT } from "../src/routes/sections.js";
import { RELATION_SELECT } from "../src/routes/relations.js";
import { SHARE_SELECT } from "../src/routes/vaults.js";
import { INBOX_ITEM_SELECT } from "../src/routes/inbox.js";
import { API_KEY_SELECT, serializeApiKeyRecord } from "../src/routes/keys.js";
import { makeCapturingSupabaseMulti } from "./helpers.js";

const generated = readFileSync(new URL("../src/generated/database.ts", import.meta.url), "utf8");
/** A table's columns, from the generated schema. @param {string} table */
function columns(table) {
  const at = generated.indexOf(`"${table}": {`);
  expect(at, `${table} in the generated schema`).toBeGreaterThan(-1);
  const row = generated.slice(at).match(/Row: \{\s*([^}]*)\}/);
  return [...row[1].matchAll(/"([a-z_]+)"\??:/g)].map((m) => m[1]);
}
/** The plain columns a select names (embedded tables like api_key_vaults(vault_id) left out). @param {string} select */
const named = (select) => select.split(",").map((part) => part.trim()).filter((part) => /^[a-z_]+$/.test(part));

/** What stays out of responses on purpose. */
const HIDDEN = {
  api_keys: { key_hash: "the key's secret hash never leaves the server" },
};

const SELECTS = [
  ["vaults", VAULT_SELECT],
  ["vault_publications", VAULT_PUBLICATION_SELECT],
  ["tags", TAG_SELECT],
  ["vault_sections", SECTION_SELECT],
  ["publication_relations", RELATION_SELECT],
  ["vault_shares", SHARE_SELECT],
  ["inbox_items", INBOX_ITEM_SELECT],
  ["api_keys", API_KEY_SELECT],
];

describe("responses carry every column", () => {
  for (const [table, select] of SELECTS) {
    it(table, () => {
      const hidden = Object.keys(HIDDEN[table] ?? {});
      const missing = columns(table).filter((column) => !hidden.includes(column) && !named(select).includes(column));
      expect(missing).toEqual([]);
      for (const column of hidden) expect(named(select)).not.toContain(column);
    });
  }

  it("an API key's serializer keeps every column it selects, and its vault limits", () => {
    const record = Object.fromEntries(named(API_KEY_SELECT).map((column) => [column, `v-${column}`]));
    const out = serializeApiKeyRecord({ ...record, scopes: ["vaults:read"], api_key_vaults: [{ vault_id: "v1" }] });
    for (const column of named(API_KEY_SELECT)) expect(out, column).toHaveProperty(column);
    expect(out.vault_ids).toEqual(["v1"]);
    expect(out).not.toHaveProperty("key_hash");
  });
});

describe("completePapers", () => {
  it("gives every paper its tag ids and Drive link, empty when it has none", async () => {
    const { supabase } = makeCapturingSupabaseMulti({
      publication_tags: [{ data: [{ vault_publication_id: "p1", tag_id: "t2" }, { vault_publication_id: "p1", tag_id: "t1" }], error: null }],
      publication_pdf_assets: [{ data: [{ id: "a1", vault_publication_id: "p1", stored_pdf_url: "https://drive/p1" }], error: null }, { data: [], error: null }],
    }, []);
    const [one, two] = await completePapers(supabase, [{ id: "p1", original_publication_id: "o1" }, { id: "p2", original_publication_id: "o2" }], "user-1");
    expect(one).toMatchObject({ id: "p1", tag_ids: ["t1", "t2"], drive_pdf_url: "https://drive/p1" });
    expect(two).toMatchObject({ id: "p2", tag_ids: [], drive_pdf_url: null });
  });

  it("returns nothing for no papers, without a query", async () => {
    let queries = 0;
    const supabase = { from: () => { queries += 1; throw new Error("queried"); } };
    expect(await completePapers(supabase, [], "user-1")).toEqual([]);
    expect(queries).toBe(0);
  });
});

import * as tagSchemas from "../src/schemas/tags.js";
import * as sectionSchemas from "../src/schemas/sections.js";
import * as relationSchemas from "../src/schemas/relations.js";
import * as vaultSchemas from "../src/schemas/vaults.js";
import * as paperSchemas from "../src/schemas/papers.js";
import * as inboxSchemas from "../src/schemas/inbox.js";
import * as accountSchemas from "../src/schemas/account.js";

/** [table, the object's output schema, the fields responses add, its update route's schema] */
const OBJECTS = [
  ["vaults", vaultSchemas.vault, [], vaultSchemas.updateVault],
  ["vault_publications", paperSchemas.paper, ["tag_ids", "drive_pdf_url"], paperSchemas.updateItem],
  ["tags", tagSchemas.tag, [], tagSchemas.updateTag],
  ["vault_sections", sectionSchemas.section, [], sectionSchemas.updateSection],
  ["publication_relations", relationSchemas.relation, [], relationSchemas.updateRelation],
  ["vault_shares", vaultSchemas.share, [], vaultSchemas.updateShare],
  ["inbox_items", inboxSchemas.inboxItem, [], null],
  ["api_keys", accountSchemas.apiKey, ["vault_ids"], accountSchemas.updateApiKey],
];

describe("the route schemas describe every property", () => {
  for (const [table, schema, added] of OBJECTS) {
    it(`${table}: its output schema lists every column`, () => {
      const hidden = Object.keys(HIDDEN[table] ?? {});
      const expected = [...columns(table).filter((column) => !hidden.includes(column)), ...added];
      expect(expected.filter((name) => !(name in schema.properties))).toEqual([]);
    });
  }
  for (const [table, schema, , update] of OBJECTS.filter((entry) => entry[3])) {
    it(`${table}: its update route takes every field a read returns, so a fetched object can be sent back`, () => {
      const takes = update.input.body.properties;
      expect(Object.keys(schema.properties).filter((name) => !(name in takes))).toEqual([]);
    });
  }
});
