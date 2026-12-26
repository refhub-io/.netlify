// Runs one of the API's own routes on bibbi's behalf (refhub-io/refhub.io#447): read tools
// (runTool.js) and approved proposals (proposals.js) both go through here. An RLS route runs as the
// user, so the database decides what they may read or change; an external lookup runs with the
// service role. A failure comes back as a status and error, never a throw.
import { createRequestContext } from "../http.js";
import { getUserSupabase } from "../userJwt.js";
import { refuseInvalidInput } from "../router.js";

/**
 * @typedef {{ status: number; data: any; meta: any; error: { code?: string; message?: string } | null }} RouteAnswer
 * @param {{
 *   routes: import('../router.js').Route[];
 *   method: string; path: string;
 *   params?: Record<string, string>; query?: Record<string, string> | null; body?: unknown;
 *   principal: import('../types.js').Principal;
 *   admin: import('../types.js').Supabase;
 *   userSupabase?: (principal: import('../types.js').Principal) => import('../types.js').Supabase | null;
 * }} options
 * @returns {Promise<RouteAnswer>} status 0 when the route couldn't run at all
 */
export async function callRoute({ routes, method, path, params = {}, query = null, body, principal, admin, userSupabase }) {
  const route = routes.find((r) => r.method === method && r.path === path);
  if (!route) return { status: 0, data: null, meta: null, error: { code: "tool_unavailable" } };
  const supabase = route.rls ? (userSupabase ?? getUserSupabase)(principal) : admin;
  if (!supabase) return { status: 0, data: null, meta: null, error: { code: "not_configured" } };

  const fullPath = `/api/v1${path.replace(/:(\w+)/g, (_m, name) => encodeURIComponent(params[name] ?? ""))}`;
  /** @type {import('../types.js').NetlifyEvent} */
  const event = /** @type {any} */ ({
    httpMethod: method,
    path: fullPath,
    headers: {},
    queryStringParameters: query,
    body: body === undefined ? null : JSON.stringify(body),
    isBase64Encoded: false,
  });
  const context = createRequestContext(event);
  let response;
  try {
    // Checked like any request to the route (#101): an enforced route refuses input its schema doesn't take.
    response = refuseInvalidInput(route, params, event, context.requestId) ?? await route.run({ supabase, principal, context, event, params });
  } catch (caught) {
    const error = /** @type {import('../types.js').CodedError} */ (caught);
    console.error("bibbi route failed", { route: `${method} ${path}`, code: error?.code, message: error?.message });
    return { status: 0, data: null, meta: null, error: { code: error?.code || "tool_failed" } };
  }
  let payload;
  try { payload = JSON.parse(String(response.body ?? "null")); } catch { payload = null; }
  return { status: response.statusCode, data: payload?.data ?? null, meta: payload?.meta ?? null, error: payload?.error ?? null };
}

/** @param {RouteAnswer} answer */
export const succeeded = (answer) => answer.status >= 200 && answer.status < 300;
