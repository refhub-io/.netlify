// Running agent tools (refhub-io/.netlify#102). A tool's routes run through the API's own handler with the
// caller's key (makeCall), so a tool call gets every check a request does: the key, its scopes and vault
// limits, input checks, RLS, the rate limit, and an audit entry saying it came through MCP. Outcomes come
// back as results, never throws: { ok: true, result } or { ok: false, result: { error, message } }.
import { REGISTRY } from "./registry.js";
import { ToolError } from "./agent.js";
import { API_KEY_ROUTES } from "../router.js";
import { bodyAjv } from "../schemas/ajv.js";

/** At most this many characters of JSON per result. */
export const MAX_RESULT_CHARS = 50_000;

/**
 * A Call that sends each request to the API's handler as the caller.
 * @param {{ handler: (event: any, options?: any) => Promise<any>; authorization: string; auditMetadata?: Record<string, unknown>; ip?: string | null; userAgent?: string | null }} options
 *   ip and userAgent: the original client's, so the audit log names who called, not the server
 * @returns {import("./agent.js").Call}
 */
export function makeCall({ handler, authorization, auditMetadata = {}, ip = null, userAgent = null }) {
  return async (method, path, req = {}) => {
    const params = req.params ?? {};
    const fullPath = `/api/v1${path.replace(/:(\w+)/g, (_m, name) => encodeURIComponent(params[name] ?? ""))}`;
    const queryEntries = Object.entries(req.query ?? {}).filter(([, v]) => v !== undefined && v !== null);
    const event = {
      httpMethod: method,
      path: fullPath,
      headers: {
        authorization,
        "content-type": "application/json",
        ...(ip ? { "x-nf-client-connection-ip": ip } : {}),
        ...(userAgent ? { "user-agent": userAgent } : {}),
      },
      queryStringParameters: queryEntries.length ? Object.fromEntries(queryEntries.map(([k, v]) => [k, String(v)])) : null,
      body: req.body === undefined ? null : JSON.stringify(req.body),
      isBase64Encoded: false,
    };
    const response = await handler(event, { auditMetadata });
    const text = typeof response?.body === "string" ? response.body : "";
    let payload = null;
    try { payload = JSON.parse(text); } catch { payload = null; }
    /** @type {Record<string, string>} */
    const headers = Object.fromEntries(Object.entries(response?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    return {
      status: Number(response?.statusCode ?? 0),
      data: payload && typeof payload === "object" && "data" in payload ? payload.data : null,
      meta: payload?.meta ?? null,
      error: payload?.error ?? null,
      text,
      headers,
    };
  };
}

/**
 * A result cut to fit: the longest list in it is shortened until it does, and it says so.
 * @param {any} result
 * @param {number} [max]
 */
export function capResult(result, max = MAX_RESULT_CHARS) {
  const size = (/** @type {unknown} */ v) => JSON.stringify(v ?? null).length;
  if (size(result) <= max) return result;
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const lists = Object.entries(result).filter(([, v]) => Array.isArray(v)).sort((a, b) => size(b[1]) - size(a[1]));
    if (lists.length) {
      const [key, list] = /** @type {[string, unknown[]]} */ (lists[0]);
      let lo = 0, hi = list.length;
      const shaped = (/** @type {number} */ n) => ({ ...result, [key]: list.slice(0, n), truncated: true, omitted: list.length - n, note: "cut to fit: ask for the next page, or narrow the search" });
      while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (size(shaped(mid)) <= max) lo = mid; else hi = mid - 1; }
      if (size(shaped(lo)) <= max) return shaped(lo);
    }
  }
  // No list to shorten: a preview of the JSON, cut until the whole answer fits (serialising the preview
  // escapes its quotes again, so its length alone isn't the measure).
  const text = JSON.stringify(result);
  const withPreview = (/** @type {number} */ n) => ({ truncated: true, note: "too large to return whole: ask for less", preview: text.slice(0, n) });
  let lo = 0, hi = Math.min(text.length, max);
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (size(withPreview(mid)) <= max) lo = mid; else hi = mid - 1; }
  return withPreview(lo);
}

/** Each tool's input, compiled once: checked as sent (no type coercion), unknown fields refused. */
const validators = new Map();
/** @param {import("./registry.js").Tool} tool */
const validatorFor = (tool) => {
  if (!validators.has(tool.name)) validators.set(tool.name, bodyAjv.compile(tool.input));
  return validators.get(tool.name);
};

/**
 * Runs one agent tool.
 * @param {{ name: string; args: Record<string, any>; call: import("./agent.js").Call; tools?: import("./registry.js").Tool[] }} options
 * @returns {Promise<{ ok: boolean; result: any }>}
 */
export async function executeTool({ name, args, call, tools = REGISTRY }) {
  const tool = tools.find((t) => t.name === name);
  if (!tool || !tool.run) return { ok: false, result: { error: "unknown_tool", message: `no tool named ${name}` } };
  const input = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  // Arguments must match the tool's input before anything else (the confirm gate reads them): an
  // unknown field or a wrong type never reaches a gate or a route.
  const validate = validatorFor(tool);
  if (!validate(input)) {
    const problems = (validate.errors ?? []).slice(0, 5).map((/** @type {any} */ e) => `${e.instancePath || "arguments"} ${e.message}${e.params?.additionalProperty ? `: ${e.params.additionalProperty}` : ""}`);
    return { ok: false, result: { error: "invalid_arguments", message: problems.join("; ") || "the arguments don't match this tool's input" } };
  }
  const permanent = tool.confirmFor?.(input);
  if (permanent && input.confirm !== true) {
    return { ok: false, result: { error: "confirm_required", message: `${permanent} is permanent: ask the user, then call again with confirm: true` } };
  }
  // confirm is for this check only: no route takes it.
  const { confirm: _confirm, ...runArgs } = input;
  try {
    return { ok: true, result: capResult(await tool.run(runArgs, call)) };
  } catch (caught) {
    if (caught instanceof ToolError) {
      return { ok: false, result: { error: caught.code, message: caught.message, ...(caught.details ? { details: caught.details } : {}) } };
    }
    const error = /** @type {{ code?: string; message?: string }} */ (caught);
    console.error("tool failed", { tool: name, code: error?.code, message: error?.message });
    return { ok: false, result: { error: "tool_failed", message: "the tool failed; try again or ask the user" } };
  }
}

/**
 * The tools a principal may use: those whose every route its scopes allow (readOnly keeps reads).
 * @param {import("../types.js").Principal} principal
 * @param {{ readOnly?: boolean; tools?: import("./registry.js").Tool[] }} [options]
 */
export function toolsForPrincipal(principal, { readOnly = false, tools = REGISTRY } = {}) {
  const scopes = /** @type {Set<string> | undefined} */ (/** @type {any} */ (principal).scopes);
  const allowed = (/** @type {{ method: string; path: string }} */ r) => {
    const route = API_KEY_ROUTES.find((x) => x.method === r.method && x.path === r.path);
    return !route?.scope || Boolean(scopes?.has(route.scope));
  };
  return tools.filter((t) => t.routes.every(allowed) && (!readOnly || t.kind === "read"));
}
