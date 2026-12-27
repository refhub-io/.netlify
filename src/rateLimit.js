// Per-key and per-user rate limits (#70). Each request counts against one bucket: its API key (or,
// on the session routes, its user) and its cost class. The counters are in the database
// (refhub.io's take_api_rate_limit), since the function runs as many independent instances.
//
// REFHUB_API_RATE_LIMIT_MODE: "log" (the default) counts and logs what would have been refused, to
// tune the limits against real traffic before turning them on; "enforce" refuses with 429; "off"
// skips the check. A failing check (the database function missing, say) lets the request through.
import { getSupabaseAdmin } from "./auth.js";
import { getConfig } from "./config.js";
import { errorResponse } from "./http.js";

/** @typedef {"read" | "write" | "heavy"} CostClass */

/**
 * A request's cost class: imports, exports, bulk upserts and PDF transfers are heavy; other GETs
 * read; anything else writes.
 * @param {string | undefined} method
 * @param {string[]} route The path's segments after /api/v1.
 * @returns {CostClass}
 */
export function costClass(method, route) {
  const heavy = route[0] === "pdf-metadata"
    || route.includes("pdf")
    || (route[0] === "vaults" && (route[2] === "import" || route[2] === "export" || (route[2] === "items" && route[3] === "upsert")));
  if (heavy) return "heavy";
  return method === "GET" || method === "HEAD" ? "read" : "write";
}

/**
 * The 429 for a request over its limit, or null to go ahead: within the limit, mode "log" or
 * "off", or the check failed.
 * @param {import('./types.js').Principal} principal
 * @param {string | undefined} method
 * @param {string[]} route
 * @param {string} requestId
 * @returns {Promise<import('./types.js').NetlifyResponse | null>}
 */
export async function checkRateLimit(principal, method, route, requestId) {
  const { apiRateLimitMode: mode, apiRateLimits: limits, apiRateLimitWindowMs: windowMs } = getConfig();
  if (mode === "off") return null;

  const cls = costClass(method, route);
  const bucket = principal.keyId ? `key:${principal.keyId}:${cls}` : `user:${principal.userId}:${cls}`;
  /** @type {{ allowed: boolean; retry_after_seconds: number; request_count: number } | undefined} */
  let row;
  try {
    const { data, error } = await getSupabaseAdmin().rpc("take_api_rate_limit", {
      p_bucket_key: bucket,
      p_max_requests: limits[cls],
      p_window_ms: windowMs,
    });
    if (error) throw error;
    row = Array.isArray(data) ? data[0] : data;
    if (!row) throw new Error("take_api_rate_limit returned no row");
  } catch (caught) {
    const error = /** @type {import('./types.js').CodedError} */ (caught);
    console.error("API rate limit check failed; letting the request through", { requestId, code: error?.code, message: error?.message });
    return null;
  }
  if (row.allowed) return null;

  if (mode === "log") {
    console.warn("API rate limit would refuse this request", { requestId, bucket, count: row.request_count, limit: limits[cls], windowMs });
    return null;
  }
  const response = errorResponse(
    429,
    "rate_limit_exceeded",
    `Too many ${cls} requests; retry in ${row.retry_after_seconds} s`,
    requestId,
    { retry_after_seconds: row.retry_after_seconds, limit: limits[cls], window_seconds: windowMs / 1000, cost_class: cls },
  );
  response.headers = { ...response.headers, "retry-after": String(row.retry_after_seconds) };
  return response;
}

/**
 * The 429 for an address over a fixed limit on an unauthenticated endpoint (the OAuth server's
 * registration and token exchange), or null to go ahead. Follows the same mode as the API's limits.
 * @param {string} ip
 * @param {string} name which endpoint
 * @param {number} max requests per window
 * @param {number} [windowMs]
 * @returns {Promise<import('./types.js').NetlifyResponse | null>}
 */
export async function checkIpRateLimit(ip, name, max, windowMs = 60_000) {
  const { apiRateLimitMode: mode } = getConfig();
  if (mode === "off" || !ip) return null;
  /** @type {{ allowed: boolean; retry_after_seconds: number; request_count: number } | undefined} */
  let row;
  try {
    const { data, error } = await getSupabaseAdmin().rpc("take_api_rate_limit", { p_bucket_key: `ip:${ip}:${name}`, p_max_requests: max, p_window_ms: windowMs });
    if (error) throw error;
    row = Array.isArray(data) ? data[0] : data;
  } catch (caught) {
    const error = /** @type {import('./types.js').CodedError} */ (caught);
    console.error("IP rate limit check failed; letting the request through", { name, code: error?.code, message: error?.message });
    return null;
  }
  if (!row || row.allowed) return null;
  if (mode === "log") {
    console.warn("IP rate limit would refuse this request", { name, count: row.request_count, limit: max });
    return null;
  }
  return {
    statusCode: 429,
    headers: { "content-type": "application/json", "retry-after": String(row.retry_after_seconds), "access-control-allow-origin": "*" },
    body: JSON.stringify({ error: "slow_down", error_description: `Too many requests; retry in ${row.retry_after_seconds} s` }),
  };
}
