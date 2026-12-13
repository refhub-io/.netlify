// The API's Netlify function, in Netlify's current function format (refhub-io/.netlify#68): a web
// Request in, a Response out, at the paths in `config`. Netlify refuses deploys with functions in
// the older Lambda compatibility mode from 1 July 2027.
//
// The API itself (src/handler.js) still takes the Lambda-style event and returns { statusCode,
// headers, body }, which its routes and tests are written against; this file only converts at the
// boundary (src/netlify-adapter.js), as Lambda compatibility mode did. It exports only what Netlify
// reads: the handler and its config.
import { handler } from "../src/handler.js";
import { toEvent, toResponse } from "../src/netlify-adapter.js";

/**
 * @param {Request} req
 * @param {{ ip?: string }} [context] Netlify's Context; only `ip` is read.
 */
export default async function apiV1(req, context) {
  return toResponse(await handler(await toEvent(req, context)));
}

// Every client calls /api/v1/...; "/api/v1/*" doesn't match the bare /api/v1, so both are listed.
// With a path set, the function isn't served at /.netlify/functions/api-v1, so netlify.toml no
// longer redirects there.
export const config = { path: ["/api/v1", "/api/v1/*"] };
