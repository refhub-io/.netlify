// Checks a request against its route's input schemas (refhub-io/.netlify#101): path parameters,
// query and JSON body, in that order. A mismatch answers 400 with the failing field's own error code
// (`x-error-code` in the schema, so existing codes such as invalid_limit stay), `unknown_field` for
// a body field the route doesn't take (which leads when there is one), or `invalid_request`;
// `details.fields` lists every problem. `details` is an object, as on the API's other errors
// (clients such as the CLI keep only an object there).
import { bodyAjv, paramAjv } from "./ajv.js";

/** @typedef {{ field: string; problem: string }} SchemaProblemDetail */
/** @typedef {{ status: 400; code: string; message: string; details: { fields: SchemaProblemDetail[] } }} SchemaProblem */
/** @typedef {{ params?: Record<string, unknown>; query?: Record<string, unknown>; body?: Record<string, unknown> }} RouteInput */

/** @type {WeakMap<object, import('ajv').ValidateFunction>} */
const compiled = new WeakMap();

/** @param {import('ajv').default} ajv @param {object} schema */
function validatorFor(ajv, schema) {
  let validate = compiled.get(schema);
  if (!validate) {
    validate = ajv.compile(schema);
    compiled.set(schema, validate);
  }
  return validate;
}

/**
 * "/items/0/title" under "body" → "body.items.0.title".
 * @param {string} part @param {string} pointer @param {string} [child]
 */
function fieldName(part, pointer, child) {
  return [part, ...pointer.split("/").filter(Boolean).map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~")), ...(child ? [child] : [])].join(".");
}

/**
 * The deepest x-error-code on the way from the route's schema down to a failing check, for a check
 * whose own schema has none (an item of a list, a field of a nested object): a bad id in tag_ids
 * answers with tag_ids' code, never the generic invalid_request.
 * @param {Record<string, any>} root @param {string} schemaPath "#/properties/tag_ids/items/format"
 * @returns {string | undefined}
 */
function enclosingCode(root, schemaPath) {
  let node = root;
  let code = root?.["x-error-code"];
  for (const segment of schemaPath.replace(/^#\/?/, "").split("/").slice(0, -1)) {
    node = node?.[segment.replace(/~1/g, "/").replace(/~0/g, "~")];
    if (node && typeof node === "object" && typeof node["x-error-code"] === "string") code = node["x-error-code"];
  }
  return code;
}

/**
 * One validation error as a detail and the code it answers with.
 * @param {string} part
 * @param {import('ajv').ErrorObject} error
 * @param {Record<string, any>} root the schema the error came from
 * @returns {{ code: string; detail: SchemaProblemDetail }}
 */
function describe(part, error, root) {
  const parent = /** @type {Record<string, any> | undefined} */ (error.parentSchema);
  if (error.keyword === "additionalProperties") {
    const name = /** @type {{ additionalProperty: string }} */ (error.params).additionalProperty;
    return { code: "unknown_field", detail: { field: fieldName(part, error.instancePath, name), problem: "is not a field this route takes" } };
  }
  if (error.keyword === "required") {
    const name = /** @type {{ missingProperty: string }} */ (error.params).missingProperty;
    const code = parent?.properties?.[name]?.["x-error-code"] ?? parent?.["x-error-code"] ?? enclosingCode(root, error.schemaPath) ?? "invalid_request";
    return { code, detail: { field: fieldName(part, error.instancePath, name), problem: "is required" } };
  }
  return { code: parent?.["x-error-code"] ?? enclosingCode(root, error.schemaPath) ?? "invalid_request", detail: { field: fieldName(part, error.instancePath), problem: error.message ?? "is not valid" } };
}

/**
 * The route's input problems, or null when the request matches (or the route declares no input).
 * @param {{ input?: { params?: object; query?: object; body?: object } }} route
 * @param {{ params: Record<string, string>; event: import('../types.js').NetlifyEvent }} request
 * @returns {SchemaProblem | null}
 */
export function validateRequest(route, { params, event }) {
  const input = route.input;
  if (!input) return null;
  /** @type {{ code: string; detail: SchemaProblemDetail }[]} */
  const found = [];
  const check = (/** @type {string} */ part, /** @type {import('ajv').default} */ ajv, /** @type {object | undefined} */ schema, /** @type {unknown} */ data) => {
    if (!schema) return;
    const validate = validatorFor(ajv, schema);
    if (!validate(data)) for (const error of validate.errors ?? []) found.push(describe(part, error, /** @type {Record<string, any>} */ (schema)));
  };

  check("params", paramAjv, input.params, { ...params });
  check("query", paramAjv, input.query, { ...(event.queryStringParameters ?? {}) });
  if (input.body && !event.isBase64Encoded) {
    let body = {};
    if (event.body) {
      try {
        body = JSON.parse(event.body);
      } catch {
        return { status: 400, code: "invalid_json", message: "Request body must be valid JSON", details: { fields: [] } };
      }
    }
    check("body", bodyAjv, input.body, body);
  }
  if (!found.length) return null;
  // An unknown field is often why a required one is missing (a typo: titel for title), so it leads;
  // otherwise a field's own code beats the generic one (a missing branch of anyOf has none itself).
  const { code, detail } = found.find((f) => f.code === "unknown_field") ?? found.find((f) => f.code !== "invalid_request") ?? found[0];
  return { status: 400, code, message: `${detail.field} ${detail.problem}`, details: { fields: found.map((f) => f.detail) } };
}
