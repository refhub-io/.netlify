// Schemas for the consent page's routes on refhub's OAuth server (refhub-io/.netlify#102): a signed-in
// user sees a chat app's sign-in request and approves or denies it.
import { body, envelope, params, uuid } from "./common.js";
import { API_SCOPES } from "../auth.js";

const requestParams = params({ requestId: "invalid_request_id" });
const redirect = envelope({ type: "object", properties: { redirect_url: { type: "string", description: "send the browser here: back to the app" } }, required: ["redirect_url"] });

/** GET /oauth/requests/:requestId */
export const getOAuthRequest = {
  summary: "A chat app's sign-in request, as the consent page shows it",
  input: { params: requestParams },
  output: {
    200: envelope({
      type: "object",
      properties: {
        id: uuid,
        client_name: { type: "string", description: "the name the app registered with: not verified" },
        redirect_host: { type: "string", description: "where the browser goes back to: the app's real identity" },
        verified: { type: "boolean", description: "the return host is a known chat app's (claude.ai, chatgpt.com); never decided by the name" },
        status: { type: "string", enum: ["pending", "approved", "denied", "exchanged", "expired"] },
        expires_at: { type: "string" },
      },
      required: ["id", "client_name", "redirect_host", "verified", "status"],
    }),
  },
};

/** POST /oauth/requests/:requestId/approve */
export const approveOAuthRequest = {
  summary: "Approve a chat app: it gets an API key with these scopes and vaults",
  input: {
    params: requestParams,
    body: body({
      scopes: { type: "array", minItems: 1, items: { type: "string", enum: Object.values(API_SCOPES) }, description: "must include vaults:read" },
      vault_ids: { type: "array", items: uuid, description: "the vaults it's limited to; empty or left out for every vault" },
    }, ["scopes"]),
  },
  output: { 200: redirect },
};

/** POST /oauth/requests/:requestId/deny */
export const denyOAuthRequest = {
  summary: "Turn a chat app's sign-in request down",
  input: { params: requestParams },
  noBody: "takes no body",
  output: { 200: redirect },
};
