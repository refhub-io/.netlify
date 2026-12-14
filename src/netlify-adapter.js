// Converts between Netlify's current function format (a web Request in, a Response out) and the
// Lambda-style event and result src/handler.js works with (refhub-io/.netlify#68).

/** Bodies Lambda compatibility mode passed as text; anything else arrived base64-encoded. */
const TEXT_BODY = /^(text\/|application\/(json|[\w.+-]+\+json|x-www-form-urlencoded|xml|[\w.+-]+\+xml|javascript))/i;

/**
 * The Lambda-style event the handler reads: method, path, headers, query, and the body as text,
 * or base64 for a binary one.
 * @param {Request} req
 * @param {{ ip?: string }} [context]
 * @returns {Promise<import('./types.js').NetlifyEvent>}
 */
export async function toEvent(req, context) {
  const url = new URL(req.url);
  /** @type {Record<string, string>} */
  const headers = Object.fromEntries(req.headers);
  // Netlify still sets this header; context.ip is its documented equivalent, for when it doesn't.
  if (context?.ip && !headers["x-nf-client-connection-ip"]) headers["x-nf-client-connection-ip"] = context.ip;
  const bytes = Buffer.from(await req.arrayBuffer());
  const binary = bytes.length > 0 && !TEXT_BODY.test(headers["content-type"] || "");
  return {
    httpMethod: req.method,
    path: url.pathname,
    headers,
    queryStringParameters: Object.fromEntries(url.searchParams),
    body: bytes.length === 0 ? null : binary ? bytes.toString("base64") : bytes.toString("utf8"),
    isBase64Encoded: binary,
  };
}

/**
 * The handler's { statusCode, headers, body } as a Response.
 * @param {import('./types.js').NetlifyResponse} res
 */
export function toResponse(res) {
  const noBody = res.statusCode === 204 || res.statusCode === 304 || res.body === undefined || res.body === null;
  const body = noBody ? null : res.isBase64Encoded ? Buffer.from(/** @type {string} */ (res.body), "base64") : res.body;
  return new Response(body, { status: res.statusCode, headers: res.headers });
}
