// bibbi's proposals (refhub-io/refhub.io#447): changes bibbi suggests, which run only when the user
// approves them. A propose tool checks the change and stores it here (planProposal, createProposal);
// approving claims it once, checks access again, runs the API's own write routes as the user
// (runProposal) and records the outcome. The proposal's tool message is then rewritten with that
// outcome, so the model sees what happened on its next turn.
import { RELATION_TYPES } from "../routes/relations.js";
import { MAX_STATE_ITEMS, READING_STATES } from "../routes/items-state.js";
import { callRoute, succeeded } from "./callRoute.js";
import { getReadableVault } from "./conversations.js";
import { appendResearchNote } from "./researchNotes.js";

/** @typedef {import('../types.js').Supabase} Supabase */
/** @typedef {"tags" | "relation" | "inbox" | "note" | "paper_state"} ProposalKind */
/** @typedef {{ id: string; user_id: string; conversation_id: string; tool_call_id: string; kind: ProposalKind; vault_id: string | null; payload: any; summary: string; status: string; result: unknown; error: string | null; created_at: string; decided_at: string | null }} ProposalRow */
/** @typedef {{ ok: true; vaultId: string | null; payload: Record<string, unknown>; summary: string } | { ok: false; result: { error: string; message?: string; details?: string[] } }} Plan */

const TABLE = "bibbi_proposals";
export const MAX_NOTE_CHARS = 2000;
export const MAX_TAGS_PER_SIDE = 10;
const TAG_NAME_CHARS = 50;

const cut = (/** @type {unknown} */ text, /** @type {number} */ n) => {
  const s = typeof text === "string" ? text : "";
  return s.length > n ? `${s.slice(0, n)}…` : s;
};
const invalid = (/** @type {string[]} */ details) => /** @type {Plan} */ ({ ok: false, result: { error: "invalid_arguments", details } });
const refuse = (/** @type {string} */ error, /** @type {string} */ message) => /** @type {Plan} */ ({ ok: false, result: { error, message } });

/** What the browser and the export get: everything but the owner's id. @param {ProposalRow} row */
export function publicProposal(row) {
  return {
    id: row.id, tool_call_id: row.tool_call_id, kind: row.kind, vault_id: row.vault_id, summary: row.summary,
    payload: row.payload, status: row.status, result: row.result ?? null, error: row.error ?? null,
    created_at: row.created_at, decided_at: row.decided_at ?? null,
  };
}

/**
 * A vault bibbi may change for this user: one it may read (owned, or shared and allowed) that they can
 * edit. Viewers can chat about a vault but bibbi can't propose changes to it.
 * @param {Supabase} supabase @param {string} userId @param {string} vaultId
 * @returns {Promise<{ ok: true; vault: { id: string; name: string } } | { ok: false; error: string; message: string }>}
 */
export async function getEditableVault(supabase, userId, vaultId) {
  const readable = await getReadableVault(supabase, userId, vaultId);
  if (!readable) return { ok: false, error: "vault_not_available", message: "bibbi can't read this vault: it isn't yours, or its owner hasn't allowed bibbi" };
  if (readable.owned) return { ok: true, vault: readable };
  const { data: share, error } = await supabase.from("vault_shares").select("role").eq("vault_id", vaultId).eq("shared_with_user_id", userId).maybeSingle();
  if (error) throw error;
  if (share?.role !== "editor") return { ok: false, error: "read_only_vault", message: "the user can only view this vault, so bibbi can't propose changes to it" };
  return { ok: true, vault: readable };
}

/** Titles of these papers in the vault, by id; a missing id is missing from the vault. @param {Supabase} supabase @param {string} vaultId @param {string[]} ids */
async function papersIn(supabase, vaultId, ids) {
  const { data, error } = await supabase.from("vault_publications").select("id, title").eq("vault_id", vaultId).in("id", ids);
  if (error) throw error;
  return new Map((data ?? []).map((p) => [String(p.id), String(p.title ?? "untitled")]));
}

/** @param {unknown} value @returns {string[] | null} trimmed names, or null if not a list of 1–50 character strings */
function tagNames(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const names = value.map((v) => (typeof v === "string" ? v.trim() : ""));
  if (names.some((n) => !n || n.length > TAG_NAME_CHARS)) return null;
  return [...new Set(names)];
}

/**
 * Checks a proposed change and works out what approving it will run, without changing anything.
 * @param {ProposalKind} kind @param {Record<string, any>} args
 * @param {{ admin: Supabase; userId: string }} ctx
 * @returns {Promise<Plan>}
 */
export async function planProposal(kind, args, { admin, userId }) {
  if (kind === "inbox") {
    const given = ["doi", "bibtex", "title"].filter((k) => typeof args[k] === "string" && args[k].trim());
    if (given.length !== 1) return invalid(["give exactly one of doi, bibtex or title"]);
    const value = String(args[given[0]]).trim();
    if (given[0] === "doi") return { ok: true, vaultId: null, payload: { source_type: "doi", source_ref: value }, summary: `inbox: ${cut(value, 200)}` };
    if (given[0] === "bibtex") {
      const key = /@\w+\s*\{\s*([^,\s]+)/.exec(value)?.[1];
      return { ok: true, vaultId: null, payload: { source_type: "bibtex", source_ref: value }, summary: `inbox: ${cut(key ?? value, 60)}` };
    }
    return { ok: true, vaultId: null, payload: { source_type: "manual", parsed_fields: { title: value } }, summary: `inbox: ${cut(value, 200)}` };
  }

  const vaultId = String(args.vault_id);
  // Arguments first, so a bad call is refused for what it is, whatever the vault.
  /** @type {() => Promise<Plan>} */
  let plan;
  if (kind === "tags") {
    const add = tagNames(args.add);
    const remove = tagNames(args.remove);
    if (!add || !remove) return invalid([`add and remove are lists of tag names of 1–${TAG_NAME_CHARS} characters`]);
    if (!add.length && !remove.length) return invalid(["give tags to add, to remove, or both"]);
    if (add.length > MAX_TAGS_PER_SIDE || remove.length > MAX_TAGS_PER_SIDE) return invalid([`at most ${MAX_TAGS_PER_SIDE} tags to add and ${MAX_TAGS_PER_SIDE} to remove`]);
    plan = async () => {
      const papers = await papersIn(admin, vaultId, [String(args.item_id)]);
      const title = papers.get(String(args.item_id));
      if (!title) return refuse("paper_not_found", "that paper isn't in this vault");
      const summary = `tags: ${[...add.map((n) => `+${n}`), ...remove.map((n) => `−${n}`)].join(" ")} on ${cut(title, 80)}`;
      return { ok: true, vaultId, payload: { item_id: String(args.item_id), add, remove }, summary };
    };
  } else if (kind === "relation") {
    const from = String(args.publication_id);
    const to = String(args.related_publication_id);
    if (from === to) return invalid(["a paper can't be related to itself"]);
    if (!RELATION_TYPES.includes(args.relation_type)) return invalid([`relation_type must be one of ${RELATION_TYPES.join(", ")}`]);
    plan = async () => {
      const papers = await papersIn(admin, vaultId, [from, to]);
      if (!papers.has(from) || !papers.has(to)) return refuse("paper_not_found", "both papers must be in this vault");
      return {
        ok: true, vaultId,
        payload: { publication_id: from, related_publication_id: to, relation_type: args.relation_type },
        summary: `relation: ${cut(papers.get(from), 60)} ${args.relation_type} ${cut(papers.get(to), 60)}`,
      };
    };
  } else if (kind === "note") {
    const text = typeof args.text === "string" ? args.text.trim() : "";
    if (!text || text.length > MAX_NOTE_CHARS) return invalid([`text must be 1–${MAX_NOTE_CHARS} characters`]);
    plan = async () => {
      const papers = await papersIn(admin, vaultId, [String(args.item_id)]);
      const title = papers.get(String(args.item_id));
      if (!title) return refuse("paper_not_found", "that paper isn't in this vault");
      return { ok: true, vaultId, payload: { item_id: String(args.item_id), text }, summary: `note on ${cut(title, 80)}` };
    };
  } else if (kind === "paper_state") {
    const all = args.all === true;
    const hasIds = Array.isArray(args.item_ids);
    if (all === hasIds) return invalid(["give either item_ids or all: true"]);
    const ids = hasIds ? [...new Set(/** @type {string[]} */ (args.item_ids))] : null;
    if (ids && (ids.length === 0 || ids.length > MAX_STATE_ITEMS)) return invalid([`item_ids must be 1 to ${MAX_STATE_ITEMS} papers`]);
    if (args.reading_state !== undefined && !READING_STATES.includes(args.reading_state)) return invalid([`reading_state must be one of ${READING_STATES.join(", ")}`]);
    if (args.reading_state === undefined && args.important === undefined) return invalid(["give reading_state, important, or both"]);
    plan = async () => {
      let count;
      /** @type {string | null} */
      let single = null;
      if (ids) {
        const papers = await papersIn(admin, vaultId, ids);
        if (papers.size !== ids.length) return refuse("paper_not_found", "some of these papers aren't in this vault");
        count = ids.length;
        if (count === 1) single = papers.get(ids[0]) ?? null;
      } else {
        const { data, error } = await admin.from("vault_publications").select("id").eq("vault_id", vaultId);
        if (error) throw error;
        count = (data ?? []).length;
      }
      const vaultName = (await getReadableVault(admin, userId, vaultId))?.name ?? "this vault";
      const target = single ? cut(single, 80) : `${count} ${count === 1 ? "paper" : "papers"} in ${cut(vaultName, 60)}`;
      const star = args.important === undefined ? null : args.important ? "star" : "unstar";
      const mark = args.reading_state === undefined ? null : `mark as ${args.reading_state}`;
      const summary = star && mark ? `${star} and ${mark} ${target}` : star ? `${star} ${target}` : `mark ${target} as ${args.reading_state}`;
      /** @type {Record<string, unknown>} */
      const payload = { ...(ids ? { item_ids: ids } : { all: true }), count };
      if (args.reading_state !== undefined) payload.reading_state = args.reading_state;
      if (args.important !== undefined) payload.important = args.important;
      return { ok: true, vaultId, payload, summary };
    };
  } else {
    return invalid([`unknown kind ${kind}`]);
  }

  const editable = await getEditableVault(admin, userId, vaultId);
  if (!editable.ok) return refuse(editable.error, editable.message);
  return plan();
}

/**
 * Stores a pending proposal: one per tool call, so a retried call gets the one it made.
 * @param {Supabase} supabase
 * @param {{ userId: string; conversationId: string; toolCallId: string; kind: ProposalKind; vaultId: string | null; payload: Record<string, unknown>; summary: string }} p
 * @returns {Promise<ProposalRow>}
 */
export async function createProposal(supabase, p) {
  const { data: existing, error: findError } = await supabase.from(TABLE).select("*").eq("conversation_id", p.conversationId).eq("tool_call_id", p.toolCallId).maybeSingle();
  if (findError) throw findError;
  if (existing) return /** @type {ProposalRow} */ (existing);
  const { data, error } = await supabase.from(TABLE).insert({
    user_id: p.userId, conversation_id: p.conversationId, tool_call_id: p.toolCallId, kind: p.kind,
    vault_id: p.vaultId, payload: /** @type {NonNullable<import('../generated/database.ts').Json>} */ (p.payload), summary: p.summary.slice(0, 300), status: "pending",
    created_at: new Date().toISOString(),
  }).select("*").single();
  if (error) throw error;
  return /** @type {ProposalRow} */ (data);
}

/** The chat's proposals, oldest first. @param {Supabase} supabase @param {string} userId @param {string} conversationId */
export async function listProposals(supabase, userId, conversationId) {
  const { data, error } = await supabase.from(TABLE).select("*").eq("conversation_id", conversationId).eq("user_id", userId).order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []).map((row) => publicProposal(/** @type {ProposalRow} */ (row)));
}

/** Tells the model what became of a proposal, through its stored tool message. @param {Supabase} supabase @param {ProposalRow} row */
async function rewriteToolMessage(supabase, row) {
  const content = JSON.stringify({ proposal_id: row.id, status: row.status, summary: row.summary, ...(row.error ? { error: row.error } : {}) });
  const { error } = await supabase.from("bibbi_messages").update({ content }).eq("conversation_id", row.conversation_id).eq("tool_call_id", row.tool_call_id);
  if (error) throw error;
}

/**
 * Runs an approved proposal's change as the user, checking access again first.
 * @param {ProposalRow} row
 * @param {{ admin: Supabase; principal: import('../types.js').Principal; deps: ProposalDeps }} ctx
 * @returns {Promise<{ ok: true; result: unknown } | { ok: false; error: string }>}
 */
async function runProposal(row, { admin, principal, deps }) {
  if (row.vault_id) {
    const editable = await getEditableVault(admin, principal.userId, row.vault_id);
    if (!editable.ok) return { ok: false, error: "you can no longer change this vault" };
  }
  const routes = deps.routes ?? (await import("../router.js")).API_KEY_ROUTES;
  const vaultId = String(row.vault_id ?? "");
  const run = (/** @type {string} */ method, /** @type {string} */ path, /** @type {Record<string, string>} */ params, /** @type {unknown} */ body) =>
    callRoute({ routes, method, path, params, body, principal, admin, userSupabase: deps.userSupabase });
  const failure = (/** @type {import('./callRoute.js').RouteAnswer} */ a) => ({ ok: /** @type {false} */ (false), error: a.error?.message ?? a.error?.code ?? `http_${a.status}` });
  const p = row.payload;

  if (row.kind === "tags") {
    const list = await run("GET", "/vaults/:vaultId/tags", { vaultId }, undefined);
    if (!succeeded(list)) return failure(list);
    const byName = new Map((Array.isArray(list.data) ? list.data : []).map((/** @type {any} */ t) => [String(t.name).toLowerCase(), String(t.id)]));
    /** @type {string[]} */
    const attach = [];
    /** @type {string[]} */
    const created = [];
    for (const name of p.add ?? []) {
      let id = byName.get(name.toLowerCase());
      if (!id) {
        const made = await run("POST", "/vaults/:vaultId/tags", { vaultId }, { name });
        if (!succeeded(made)) return failure(made);
        id = String(made.data?.id);
        byName.set(name.toLowerCase(), id);
        created.push(name);
      }
      if (!attach.includes(id)) attach.push(id);
    }
    if (attach.length) {
      const attached = await run("POST", "/vaults/:vaultId/tags/attach", { vaultId }, { item_id: p.item_id, tag_ids: attach });
      if (!succeeded(attached)) return failure(attached);
    }
    const detach = (p.remove ?? []).map((/** @type {string} */ n) => byName.get(n.toLowerCase())).filter(Boolean);
    if (detach.length) {
      const detached = await run("POST", "/vaults/:vaultId/tags/detach", { vaultId }, { item_id: p.item_id, tag_ids: detach });
      if (!succeeded(detached)) return failure(detached);
    }
    return { ok: true, result: { attached: attach.length, detached: detach.length, created } };
  }
  if (row.kind === "relation") {
    const made = await run("POST", "/vaults/:vaultId/relations", { vaultId }, { publication_id: p.publication_id, related_publication_id: p.related_publication_id, relation_type: p.relation_type });
    return succeeded(made) ? { ok: true, result: { relation_id: made.data?.id ?? null } } : failure(made);
  }
  if (row.kind === "inbox") {
    const made = await run("POST", "/inbox", {}, p);
    return succeeded(made) ? { ok: true, result: { inbox_item_id: made.data?.id ?? null } } : failure(made);
  }
  if (row.kind === "note") {
    const item = await run("GET", "/vaults/:vaultId/items/:itemId", { vaultId, itemId: p.item_id }, undefined);
    if (!succeeded(item)) return failure(item);
    const today = deps.today?.() ?? new Date().toISOString().slice(0, 10);
    const saved = await run("PATCH", "/vaults/:vaultId/items/:itemId", { vaultId, itemId: p.item_id }, { notes: appendResearchNote(item.data?.notes ?? null, p.text, today) });
    return succeeded(saved) ? { ok: true, result: { item_id: p.item_id } } : failure(saved);
  }
  if (row.kind === "paper_state") {
    /** @type {Record<string, unknown>} */
    const body = p.all ? { all: true } : { item_ids: p.item_ids };
    if (p.reading_state !== undefined) body.reading_state = p.reading_state;
    if (p.important !== undefined) body.important = p.important;
    const done = await run("PATCH", "/vaults/:vaultId/items/state", { vaultId }, body);
    return succeeded(done) ? { ok: true, result: done.data } : failure(done);
  }
  return { ok: false, error: "unknown proposal" };
}

/** @typedef {{ routes?: import('../router.js').Route[]; userSupabase?: import('./runTool.js').ToolDeps["userSupabase"]; today?: () => string }} ProposalDeps */

/**
 * Approves or rejects a pending proposal, once. Approving runs it; a change that can't be made any
 * more ends `failed` with a reason.
 * @param {{ admin: Supabase; principal: import('../types.js').Principal; id: string; decision: "approve" | "reject"; deps?: ProposalDeps }} options
 * @returns {Promise<{ status: 200 | 404 | 409; proposal: ReturnType<typeof publicProposal> | null }>}
 */
export async function decideProposal({ admin, principal, id, decision, deps = {} }) {
  const decidedAt = new Date().toISOString();
  const { data: claimed, error } = await admin.from(TABLE)
    .update({ status: decision === "approve" ? "approved" : "rejected", decided_at: decidedAt })
    .eq("id", id).eq("user_id", principal.userId).eq("status", "pending")
    .select("*").maybeSingle();
  if (error) throw error;
  if (!claimed) {
    const { data: row, error: findError } = await admin.from(TABLE).select("*").eq("id", id).eq("user_id", principal.userId).maybeSingle();
    if (findError) throw findError;
    return row ? { status: 409, proposal: publicProposal(/** @type {ProposalRow} */ (row)) } : { status: 404, proposal: null };
  }
  /** @type {ProposalRow} */
  let row = /** @type {ProposalRow} */ (claimed);
  if (decision === "approve") {
    const outcome = await runProposal(row, { admin, principal, deps });
    /** @type {any} */
    const patch = outcome.ok ? { result: outcome.result } : { status: "failed", error: outcome.error };
    const { data: done, error: doneError } = await admin.from(TABLE).update(patch).eq("id", row.id).select("*").single();
    if (doneError) throw doneError;
    row = /** @type {ProposalRow} */ (done);
  }
  await rewriteToolMessage(admin, row);
  return { status: 200, proposal: publicProposal(row) };
}
