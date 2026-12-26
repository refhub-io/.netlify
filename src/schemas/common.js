// Pieces shared by route schemas (refhub-io/.netlify#101).

/** A uuid in a path parameter or request body: checked. */
export const uuid = { type: "string", format: "uuid" };

/** An id in a response: described, not checked (route tests use short made-up ids). */
export const id = { type: "string", description: "a uuid" };

/** A path's vault id, failing with the code vault routes already use. */
export const vaultIdParams = {
  type: "object",
  properties: { vaultId: { ...uuid, "x-error-code": "invalid_vault_id" } },
  required: ["vaultId"],
};

/** The `meta` every response carries; routes add their own fields to it. */
export const meta = { type: "object", properties: { request_id: { type: "string" } }, required: ["request_id"] };

/** A successful response's envelope: `data` and `meta`. */
export const envelope = (/** @type {object} */ data) => ({ type: "object", properties: { data, meta }, required: ["data", "meta"] });
