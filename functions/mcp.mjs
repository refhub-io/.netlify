// refhub's MCP server (refhub-io/.netlify#102): POST /mcp, the Streamable HTTP transport, stateless (no
// sessions: each request stands alone, so GET and DELETE aren't served). Auth is a refhub API key as
// Bearer; the key's scopes decide the tools, and ?tools=read serves only read tools.
import { getConfig } from "../src/config.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticateApiKey } from "../src/auth.js";
import { createMcpServer } from "../src/mcp/server.js";

const json = (/** @type {number} */ status, /** @type {unknown} */ body, /** @type {Record<string, string>} */ headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/**
 * @param {Request} req
 * @param {{ ip?: string }} [context]
 * @returns {Promise<Response>}
 */
export default async function mcp(req, context) {
  if (req.method !== "POST") {
    return json(405, { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed: this server is stateless, use POST" }, id: null }, { allow: "POST" });
  }
  const authorization = req.headers.get("authorization") ?? "";
  const auth = await authenticateApiKey(/** @type {any} */ ({ headers: { authorization } }));
  if (auth.error || !auth.principal) {
    // Where to sign in (RFC 9728): a chat app follows this to refhub's OAuth server.
    const origin = getConfig().apiBaseUrl ?? new URL(req.url).origin;
    return json(401, { jsonrpc: "2.0", error: { code: -32001, message: "Sign in to refhub (OAuth), or send a refhub API key: Authorization: Bearer rhk_…" }, id: null },
      { "www-authenticate": `Bearer realm="refhub", resource_metadata="${origin}/.well-known/oauth-protected-resource"` });
  }
  const url = new URL(req.url);
  const server = createMcpServer({
    principal: auth.principal,
    readOnly: url.searchParams.get("tools") === "read",
    authorization,
    client: (req.headers.get("user-agent") ?? "unknown").slice(0, 120),
    ip: req.headers.get("x-nf-client-connection-ip") ?? context?.ip ?? null,
  });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    await server.close().catch(() => {});
  }
}

export const config = { path: "/mcp" };
