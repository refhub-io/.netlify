// bibbi's chat relay (refhub-io/refhub.io#447): POST /bibbi/turn with { conversation_id, message? }.
// A separate function in Netlify's current format because it streams: the model's answer arrives
// as NDJSON lines (start, text, reasoning, tool_calls, done or error) while the provider writes it.
// The user's LLM key is decrypted here and never leaves; the browser runs the tool calls through
// the API and calls this again to continue.
//
// Session only: a signed-in user's token, never a refhub API key. Requests that can't run get a
// plain JSON error before any streaming starts.
import { authenticateManagementUser } from "../src/auth.js";
import { getConfig } from "../src/config.js";
import { createCorsHeaders, createRequestContext, errorResponse, parseJsonBody, withCors } from "../src/http.js";
import { toEvent, toResponse } from "../src/netlify-adapter.js";
import { checkRateLimit } from "../src/rateLimit.js";
import { isRefHubApiKeyValue } from "../src/semantic-scholar.js";
import { prepareTurn, streamTurn } from "../src/bibbi/turn.js";

/**
 * @param {Request} req
 * @param {{ ip?: string }} [context]
 * @returns {Promise<Response>}
 */
export default async function bibbiTurn(req, context) {
  const event = await toEvent(req, context);
  const cors = createCorsHeaders(event, getConfig().allowedOrigins);
  const requestContext = createRequestContext(event);
  const reply = (/** @type {import('../src/types.js').NetlifyResponse} */ res) => toResponse(withCors(res, cors));

  if (event.httpMethod === "OPTIONS") return reply({ statusCode: 204, headers: { allow: "POST,OPTIONS" }, body: "" });
  if (event.httpMethod !== "POST") return reply(errorResponse(405, "method_not_allowed", "Use POST", requestContext.requestId));

  const headers = event.headers ?? {};
  const authorization = String(headers.authorization ?? "");
  const bearer = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (isRefHubApiKeyValue(bearer) || headers["x-api-key"]) {
    return reply(errorResponse(401, "refhub_api_key_not_supported", "bibbi needs a signed-in session, not an API key", requestContext.requestId));
  }
  const auth = await authenticateManagementUser(event);
  if (auth.error || !auth.supabase || !auth.principal) {
    return reply(errorResponse(401, auth.error ?? "invalid_bearer_token", "Sign in to chat with bibbi", requestContext.requestId));
  }
  const limited = await checkRateLimit(auth.principal, "POST", ["bibbi", "turn"], requestContext.requestId);
  if (limited) return reply(limited);

  const parsed = parseJsonBody(event);
  if (!parsed.ok) return reply(errorResponse(400, "invalid_json", "Request body must be valid JSON", requestContext.requestId));

  let prepared;
  try {
    prepared = await prepareTurn({ admin: auth.supabase, principal: auth.principal, body: parsed.value });
  } catch (caught) {
    const error = /** @type {import('../src/types.js').CodedError} */ (caught);
    console.error("bibbi turn: preparing failed", { requestId: requestContext.requestId, code: error?.code, message: error?.message });
    return reply(errorResponse(500, "internal_error", "Something went wrong", requestContext.requestId));
  }
  if (!prepared.ok) {
    return reply(errorResponse(prepared.status, prepared.code, prepared.message, requestContext.requestId, prepared.details));
  }

  const ready = prepared;
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    async start(controller) {
      const send = (/** @type {unknown} */ line) => controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      try {
        for await (const turnEvent of streamTurn(ready, { signal: req.signal })) send(turnEvent);
      } catch (caught) {
        const error = /** @type {import('../src/types.js').CodedError} */ (caught);
        console.error("bibbi turn failed", { requestId: requestContext.requestId, code: error?.code, message: error?.message });
        if (!req.signal?.aborted) send({ type: "error", code: "internal_error", message: "Something went wrong. Try again." });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...cors,
    },
  });
}

export const config = { path: "/bibbi/turn" };
