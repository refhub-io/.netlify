// refhub's OAuth server for chat apps (refhub-io/.netlify#102): the discovery documents, dynamic
// client registration, authorize and the token exchange (src/oauth/server.js). The consent page's
// routes are signed-in API routes (/api/v1/oauth/requests/…). Public and cross-origin: CORS for all.
import { getSupabaseAdmin } from "../src/auth.js";
import { getConfig } from "../src/config.js";
import { checkIpRateLimit } from "../src/rateLimit.js";
import { authServerMetadata, exchangeCode, protectedResourceMetadata, registerClient, startAuthorization } from "../src/oauth/server.js";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type, authorization, mcp-protocol-version" };
const json = (/** @type {number} */ status, /** @type {unknown} */ body, /** @type {Record<string, string>} */ headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...CORS, ...headers } });
const escape = (/** @type {string} */ s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
const page = (/** @type {number} */ status, /** @type {string} */ message) => new Response(
  `<!doctype html><meta charset="utf-8"><title>refhub sign-in</title><body style="font-family:system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.2rem">refhub can't continue this sign-in</h1><p>${escape(message)}</p><p>Go back to the app and try connecting again.</p></body>`,
  { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
);
const MAX_BODY_BYTES = 16 * 1024;
class TooLarge extends Error {}
/** A form or JSON body, as an object; over 16 KB throws TooLarge. @param {Request} req */
async function bodyOf(req) {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) throw new TooLarge();
  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) throw new TooLarge();
  if ((req.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(text));
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}
/** A NetlifyResponse-shaped 429 as a Response. @param {{ statusCode: number; headers?: Record<string, string>; body?: string }} r */
const toResponse = (r) => new Response(r.body ?? null, { status: r.statusCode, headers: r.headers });

/**
 * @param {Request} req
 * @param {{ ip?: string }} [context]
 * @returns {Promise<Response>}
 */
export default async function oauth(req, context) {
  const url = new URL(req.url);
  const origin = getConfig().apiBaseUrl ?? url.origin;
  const path = url.pathname.replace(/\/+$/, "");
  const ip = req.headers.get("x-nf-client-connection-ip") ?? context?.ip ?? "";
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  try {
    if (req.method === "GET" && (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp")) {
      return json(200, protectedResourceMetadata(origin), { "cache-control": "public, max-age=300" });
    }
    // OpenAI's domain verification for the ChatGPT plugin: the token it gives, from the environment
    // (REFHUB_OPENAI_APPS_CHALLENGE), never committed.
    if (req.method === "GET" && path === "/.well-known/openai-apps-challenge") {
      const token = process.env.REFHUB_OPENAI_APPS_CHALLENGE?.trim();
      if (!token) return json(404, { error: "not_found" });
      return new Response(token, { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...CORS } });
    }
    if (req.method === "GET" && path === "/.well-known/oauth-authorization-server") {
      return json(200, authServerMetadata(origin), { "cache-control": "public, max-age=300" });
    }
    if (req.method === "POST" && path === "/oauth/register") {
      const limited = await checkIpRateLimit(ip, "oauth_register", 10);
      if (limited) return toResponse(limited);
      const out = await registerClient(getSupabaseAdmin(), await bodyOf(req));
      return json(out.status, out.body, { "cache-control": "no-store" });
    }
    if (req.method === "POST" && path === "/oauth/token") {
      const limited = await checkIpRateLimit(ip, "oauth_token", 30);
      if (limited) return toResponse(limited);
      const out = await exchangeCode(getSupabaseAdmin(), (await bodyOf(req)) ?? {});
      return json(out.status, out.body, { "cache-control": "no-store", pragma: "no-cache" });
    }
    if (req.method === "GET" && path === "/oauth/authorize") {
      const limited = await checkIpRateLimit(ip, "oauth_authorize", 30);
      if (limited) return toResponse(limited);
      const config = getConfig();
      const appBaseUrl = config.appBaseUrl || config.allowedOrigins[0] || "https://refhub.io";
      const out = await startAuthorization(getSupabaseAdmin(), Object.fromEntries(url.searchParams), { appBaseUrl });
      if (out.type === "error") return page(out.status, out.message);
      return new Response(null, { status: 302, headers: { location: out.location, "cache-control": "no-store" } });
    }
    return json(404, { error: "not_found" });
  } catch (caught) {
    if (caught instanceof TooLarge) return json(413, { error: "invalid_request", error_description: "the body is over 16 KB" });
    const error = /** @type {{ code?: string; message?: string }} */ (caught);
    console.error("oauth endpoint failed", { path, code: error?.code, message: error?.message });
    return path === "/oauth/authorize" ? page(500, "Something went wrong on refhub's side.") : json(500, { error: "server_error" });
  }
}

export const config = {
  path: ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server", "/.well-known/openai-apps-challenge", "/oauth/register", "/oauth/authorize", "/oauth/token"],
};
