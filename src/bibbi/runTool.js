// Runs one of bibbi's tool calls (refhub-io/refhub.io#447): checks the model's arguments, keeps it
// to vaults bibbi may read for the user (their own, or shared with them and allowed by the owner), runs the mapped API route's handler as the user (RLS) or, for an
// external lookup, with the service role, and shapes the answer. Every failure is a short result
// the model can read, never a throw that ends the chat.
import { createRequestContext } from "../http.js";
import { getUserSupabase } from "../userJwt.js";
import { getReadableVault } from "./conversations.js";
import { TOOLS } from "./tools.js";

/**
 * @typedef {{ ok: boolean; name: string; result: unknown; summary: string }} ToolOutcome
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
  }
  return problems;
}

/**
 * @param {{
 *   admin: import('../types.js').Supabase;
 *   principal: import('../types.js').Principal;
 *   call: { id: string; name: string; arguments: string };
 *   deps?: ToolDeps;
 * }} options
 * @returns {Promise<ToolOutcome>}
 */
export async function runTool({ admin, principal, call, deps = {} }) {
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

  /** @type {string | null} */
  let vaultName = null;
  if (typeof args.vault_id === "string") {
    const vault = await getReadableVault(admin, principal.userId, args.vault_id);
    if (!vault) return fail({ error: "vault_not_available", message: "bibbi can't read this vault: it isn't yours, or its owner hasn't allowed bibbi" });
    vaultName = vault.name;
  }

  const routes = deps.routes ?? (await import("../router.js")).API_KEY_ROUTES;
  const route = routes.find((r) => r.method === tool.route.method && r.path === tool.route.path);
  if (!route) return fail({ error: "tool_unavailable" });
  const supabase = route.rls ? (deps.userSupabase ?? getUserSupabase)(principal) : admin;
  if (!supabase) return fail({ error: "not_configured", message: "this server can't read vaults on your behalf" });

  const request = tool.toRequest(args);
  const path = `/api/v1${tool.route.path.replace(/:(\w+)/g, (_m, name) => encodeURIComponent(request.params[name] ?? ""))}`;
  /** @type {import('../types.js').NetlifyEvent} */
  const event = /** @type {any} */ ({
    httpMethod: tool.route.method,
    path,
    headers: {},
    queryStringParameters: request.query ?? null,
    body: request.body === undefined ? null : JSON.stringify(request.body),
    isBase64Encoded: false,
  });
  const context = createRequestContext(event);
  let response;
  try {
    response = await route.run({ supabase, principal, context, event, params: request.params });
  } catch (caught) {
    const error = /** @type {import('../types.js').CodedError} */ (caught);
    console.error("bibbi tool failed", { tool: call.name, code: error?.code, message: error?.message });
    return fail({ error: error?.code || "tool_failed" });
  }
  let payload;
  try { payload = JSON.parse(String(response.body ?? "null")); } catch { payload = null; }
  if (response.statusCode < 200 || response.statusCode >= 300) {
    return fail({ error: payload?.error?.code ?? `http_${response.statusCode}`, message: payload?.error?.message ?? null });
  }
  return { ok: true, name: call.name, result: tool.shape(payload?.data, payload?.meta), summary: tool.summary(args, { vaultName }) };
}
