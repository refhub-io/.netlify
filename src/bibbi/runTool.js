// Runs one of bibbi's tool calls (refhub-io/refhub.io#447): checks the model's arguments, keeps it
// to vaults bibbi may read for the user (their own, or shared with them and allowed by the owner), runs the mapped API route's handler as the user (RLS) or, for an
// external lookup, with the service role, and shapes the answer. Every failure is a short result
// the model can read, never a throw that ends the chat.
import { callRoute } from "./callRoute.js";
import { getReadableVault } from "./conversations.js";
import { createProposal, planProposal, publicProposal } from "./proposals.js";
import { TOOLS } from "./tools.js";

/**
 * @typedef {{ ok: boolean; name: string; result: unknown; summary: string; proposal?: ReturnType<typeof publicProposal> }} ToolOutcome
 * @typedef {{ routes?: import('../router.js').Route[]; userSupabase?: (principal: import('../types.js').Principal) => import('../types.js').Supabase | null }} ToolDeps
 */

/** @param {import('./tools.js').Schema} schema @param {Record<string, unknown>} args */
function invalidArguments(schema, args) {
  const problems = [];
  for (const name of schema.required ?? []) {
    if (args[name] === undefined || args[name] === null || args[name] === "") problems.push(`${name} is required`);
  }
  for (const [name, value] of Object.entries(args)) {
    const spec = schema.properties[name];
    if (!spec) { problems.push(`${name} isn't a parameter`); continue; }
    if (value === null || value === undefined) continue;
    if (spec.type === "string" && typeof value !== "string") problems.push(`${name} must be a string`);
    if (spec.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) problems.push(`${name} must be a number`);
    if (spec.type === "boolean" && typeof value !== "boolean") problems.push(`${name} must be true or false`);
    if (spec.type === "array" && spec.items?.type === "object" && (!Array.isArray(value) || !value.every((v) => v && typeof v === "object" && !Array.isArray(v)))) problems.push(`${name} must be a list of objects`);
    if (spec.type === "array" && spec.items?.type !== "object" && (!Array.isArray(value) || !value.every((v) => typeof v === "string"))) problems.push(`${name} must be a list of strings`);
    if (spec.enum && typeof value === "string" && !spec.enum.includes(value)) problems.push(`${name} must be one of ${spec.enum.join(", ")}`);
  }
  return problems;
}

/**
 * @param {{
 *   admin: import('../types.js').Supabase;
 *   principal: import('../types.js').Principal;
 *   call: { id: string; name: string; arguments: string };
 *   conversationId?: string;
 *   deps?: ToolDeps;
 * }} options
 * @returns {Promise<ToolOutcome>}
 */
export async function runTool({ admin, principal, call, conversationId, deps = {} }) {
  const tool = TOOLS.find((t) => t.name === call.name);
  const fail = (/** @type {Record<string, unknown>} */ result, summary = `${call.name}: failed`) => ({ ok: false, name: call.name, result, summary });
  if (!tool) return fail({ error: "unknown_tool", message: `there's no tool named ${call.name}` });

  /** @type {Record<string, unknown>} */
  let args;
  try {
    const parsed = JSON.parse(call.arguments || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    args = parsed;
  } catch {
    return fail({ error: "invalid_arguments", details: ["arguments must be a JSON object"] });
  }
  const problems = invalidArguments(tool.parameters, args);
  if (problems.length) return fail({ error: "invalid_arguments", details: problems });

  // A propose tool never writes: it checks the change and stores it for the user to approve.
  if (tool.kind === "propose") {
    if (!conversationId) return fail({ error: "tool_unavailable" });
    const planned = await planProposal(tool.proposalKind, args, { admin, userId: principal.userId });
    if (!planned.ok) return fail(planned.result);
    const row = await createProposal(admin, {
      userId: principal.userId, conversationId, toolCallId: call.id, kind: tool.proposalKind,
      vaultId: planned.vaultId, payload: planned.payload, summary: planned.summary,
    });
    const proposal = publicProposal(row);
    return {
      ok: true,
      name: call.name,
      result: { proposal_id: proposal.id, status: proposal.status, summary: proposal.summary, message: "waiting for the user to approve" },
      summary: `proposing: ${proposal.summary.slice(0, 80)}`,
      proposal,
    };
  }

  /** @type {string | null} */
  let vaultName = null;
  if (typeof args.vault_id === "string") {
    const vault = await getReadableVault(admin, principal.userId, args.vault_id);
    if (!vault) return fail({ error: "vault_not_available", message: "bibbi can't read this vault: it isn't yours, or its owner hasn't allowed bibbi" });
    vaultName = vault.name;
  }

  const routes = deps.routes ?? (await import("../router.js")).API_KEY_ROUTES;
  const request = tool.toRequest(args);
  const answer = await callRoute({
    routes, method: tool.route.method, path: tool.route.path, params: request.params, query: request.query ?? null, body: request.body,
    principal, admin, userSupabase: deps.userSupabase,
  });
  if (answer.status === 0) {
    if (answer.error?.code === "not_configured") return fail({ error: "not_configured", message: "this server can't read vaults on your behalf" });
    return fail({ error: answer.error?.code ?? "tool_failed" });
  }
  if (answer.status < 200 || answer.status >= 300) {
    return fail({ error: answer.error?.code ?? `http_${answer.status}`, message: answer.error?.message ?? null });
  }
  return { ok: true, name: call.name, result: tool.shape(answer.data, answer.meta), summary: tool.summary(args, { vaultName }) };
}
