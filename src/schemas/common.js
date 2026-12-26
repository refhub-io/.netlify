// Pieces shared by route schemas (refhub-io/.netlify#101).

/** A uuid in a path parameter or request body: checked. */
export const uuid = { type: "string", format: "uuid" };

/** An id in a response: described, not checked (route tests use short made-up ids). */
export const id = { type: "string", description: "a uuid" };

/** A nullable string. */
export const stringOrNull = { type: ["string", "null"] };

/**
 * Path parameters, each a uuid failing with its own code: params({ vaultId: "invalid_vault_id" }).
 * A malformed id used to reach the database and fail there with a 5xx.
 * @param {Record<string, string>} codes parameter name → error code
 */
export function params(codes) {
  return {
    type: "object",
    properties: Object.fromEntries(Object.entries(codes).map(([name, code]) => [name, { ...uuid, "x-error-code": code }])),
    required: Object.keys(codes),
  };
}

/** A path's vault id, failing with invalid_vault_id. */
export const vaultIdParams = params({ vaultId: "invalid_vault_id" });

/** The `meta` every response carries; routes add their own fields to it. */
export const meta = { type: "object", properties: { request_id: { type: "string" } }, required: ["request_id"] };

/** A successful response's envelope: `data` and `meta`. */
export const envelope = (/** @type {object} */ data) => ({ type: "object", properties: { data, meta }, required: ["data", "meta"] });

/** `data: { id }`, as delete routes answer. */
export const deleted = envelope({ type: "object", properties: { id }, required: ["id"] });

/**
 * An object's own fields that an update may send back, as they came in a response: accepted, never
 * applied (refhub-io/.netlify#101). The server sets updated_at itself when something changes.
 * @param {string[]} names
 */
export function readOnly(names) {
  return Object.fromEntries(names.map((name) => [name, { readOnly: true, description: "read-only: accepted, never applied" }]));
}

/** A request body: these properties, the required ones, and nothing else (unknown fields: unknown_field). */
export function body(/** @type {Record<string, object>} */ properties, /** @type {string[]} */ required = []) {
  return { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false };
}
